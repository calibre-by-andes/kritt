import { heartbeat } from "./heartbeat.ts";
import { spawn } from "node:child_process";
import * as speechSdk from "microsoft-cognitiveservices-speech-sdk";
import type { AppConfig } from "./config.ts";
import type { LiveStt, TranscriptLine } from "./stt.ts";
import { AUTO_CANDIDATES, LANGUAGES, boardLangs, isAuto, langFromLocale, resolveLang, type Lang } from "./i18n.ts";

/** Azure AI Speech. Whole-file: the fast transcription REST API. Live: the Speech SDK over a push stream. */

export type AzureSdk = typeof speechSdk;

/**
 * Map Kritt's board language to Azure locales: the main language, then the second one if the board has one.
 * Auto offers every candidate in AUTO_CANDIDATES (continuous language identification takes up to 10, at-start up to 4).
 * English uses the configured locale (KRITT_AZURE_EN_LOCALE).
 */
export function azureLocales(language: string, enLocale: string, language2?: string | null): string[] {
  const locale = (l: Lang) => (l === "en" ? enLocale : LANGUAGES[l].azure);
  if (isAuto(language)) return AUTO_CANDIDATES.map(locale);
  const { main, second } = boardLangs(language, language2);
  return second ? [locale(main), locale(second)] : [locale(main)];
}

export function azureEndpoint(config: AppConfig): string {
  return (config.azureSpeechEndpoint || `https://${config.azureSpeechRegion}.api.cognitive.microsoft.com`).replace(/\/$/, "");
}

type FastPhrase = {
  speaker?: number;
  offsetMilliseconds?: number;
  durationMilliseconds?: number;
  text?: string;
  locale?: string;
  confidence?: number;
};

/** Longest upload audio that is decoded and transcribed. Longer files are refused with AudioTooLongError. */
export const MAX_UPLOAD_SECONDS = 3 * 3600;
/** 16 kHz, 16-bit, mono. */
const PCM_BYTES_PER_SECOND = 32_000;

export class AudioTooLongError extends Error {
  constructor(maxSeconds = MAX_UPLOAD_SECONDS) {
    super(`The audio is longer than ${Math.round(maxSeconds / 3600)} hours. Split the file and upload the parts.`);
    this.name = "AudioTooLongError";
  }
}

/** Decoded 16 kHz mono PCM: one buffer, or chunks that arrive as the decoder produces them. */
export type PcmSource = Buffer | AsyncIterable<Buffer>;

/** Most Azure transcriptions one upload may cost: the first attempt plus one fallback. */
export const MAX_AZURE_ATTEMPTS = 2;

export type AzureBatchDeps = {
  sdk?: AzureSdk;
  /** Decode the upload to 16 kHz mono 16-bit PCM, or null when it cannot be decoded here. */
  decode?: (bytes: Buffer, filename: string) => Promise<PcmSource | null>;
};

export async function transcribeAzure(
  config: AppConfig,
  input: { bytes: Buffer; filename: string; language: string; language2?: string | null },
  deps: AzureBatchDeps = {},
): Promise<TranscriptLine[]> {
  // With several locales each phrase carries the locale Azure identified for it, and each line keeps that as its lang.
  const locales = azureLocales(input.language, config.azureEnLocale, input.language2);
  // Fast transcription names ONE main language per file, so a code-switched call comes out all in one language
  // (and answers 422 NoLanguageIdentified when it cannot choose). A one-language board keeps fast transcription
  // as it was. An Auto or two-language board is fed through the continuous-language-id recognizer that live Auto
  // uses, which labels every line with its own language.
  // Every route below shares one budget: at most MAX_AZURE_ATTEMPTS transcriptions per upload.
  let attempts = 0;
  const fast = (list: string[]) => {
    attempts++;
    return fastTranscribe(config, input, list);
  };
  if (locales.length < 2) return fast(locales);

  const pcm = await (deps.decode ?? decodeToPcm16k)(input.bytes, input.filename).catch((error: unknown) => {
    if (error instanceof AudioTooLongError) throw error;
    return null;
  });
  if (pcm && (!Buffer.isBuffer(pcm) || pcm.length >= 3200)) {
    attempts++;
    try {
      const lines = await recognizeFileContinuous(config, pcm, input, deps.sdk);
      if (lines.length) return lines;
    } catch (error) {
      if (error instanceof AudioTooLongError) throw error;
      // The one fallback below.
    }
    return fast(locales);
  }
  try {
    return await fast(locales);
  } catch (error) {
    // The one fallback: a single locale, the board's main language (the first candidate and the most likely).
    if (error instanceof AzureNoLanguageError && attempts < MAX_AZURE_ATTEMPTS) return fast([locales[0]]);
    throw error;
  }
}

/** The transcript with the highest duration-weighted confidence (a wrong-language pass scores lower). */
export function pickMostConfident(candidates: TranscriptLine[][]): TranscriptLine[] | null {
  let best: TranscriptLine[] | null = null;
  let bestScore = -1;
  for (const lines of candidates) {
    const total = lines.reduce((sum, line) => sum + Math.max(1, line.end_ms - line.start_ms), 0);
    const score = total ? lines.reduce((sum, line) => sum + line.stt_confidence * Math.max(1, line.end_ms - line.start_ms), 0) / total : 0;
    if (score > bestScore) {
      best = lines;
      bestScore = score;
    }
  }
  return best;
}

export class AzureNoLanguageError extends Error {}

async function fastTranscribe(
  config: AppConfig,
  input: { bytes: Buffer; filename: string; language: string },
  locales: string[],
): Promise<TranscriptLine[]> {
  const definition: Record<string, unknown> = {
    locales,
    diarization: { enabled: true, maxSpeakers: config.azureMaxSpeakers },
  };
  if (config.sttKeyterms.length) definition.phraseList = { phrases: config.sttKeyterms };
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(input.bytes)]), input.filename || "audio.wav");
  form.append("definition", JSON.stringify(definition));
  const response = await fetch(`${azureEndpoint(config)}/speechtotext/transcriptions:transcribe?api-version=2024-11-15`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": config.azureSpeechKey },
    body: form,
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    if (response.status === 422 && /NoLanguageIdentified|No language was identified/i.test(detail)) {
      throw new AzureNoLanguageError(`Azure Speech 422: ${detail}`);
    }
    throw new Error(`Azure Speech ${response.status}: ${detail}`);
  }
  const payload = (await response.json()) as { phrases?: FastPhrase[] };
  return phrasesToLines(payload.phrases ?? [], input.language, config.sttMaxSegmentMs);
}

/**
 * One line per phrase, joined while the same speaker keeps talking without a pause over 1.1 s (as the Scribe path does).
 * a joined line stops growing at maxLineMs (the live segment cap, 20 s by default; 0 = no cap). On 29 real
 * sales calls uncapped lines had a 95th percentile of about 45 s; capped at 20 s it is about 20 s, so quotes and
 * timestamps point at a smaller span. Single Azure phrases are never split.
 */
export function phrasesToLines(phrases: FastPhrase[], language: string, maxLineMs = 0): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  // Azure numbers speakers from 0 (older responses from 1): the lowest id in the file is the first voice.
  const ids = phrases.map((p) => p.speaker).filter((n): n is number => typeof n === "number");
  const base = ids.length ? Math.min(...ids) : 0;
  for (const phrase of phrases) {
    const text = (phrase.text || "").trim();
    if (text.length < 2) continue;
    const start = phrase.offsetMilliseconds ?? 0;
    const end = start + (phrase.durationMilliseconds ?? 0);
    const speaker = batchSpeaker((phrase.speaker ?? base) - base);
    const lang = langOf(phrase.locale, language);
    const last = lines[lines.length - 1];
    const fits = !maxLineMs || !last || end - last.start_ms <= maxLineMs;
    if (last && last.speaker === speaker && last.lang === lang && start - last.end_ms <= 1100 && fits) {
      last.text = `${last.text} ${text}`;
      last.end_ms = end;
      last.stt_confidence = Math.min(last.stt_confidence, confidence(phrase.confidence));
      continue;
    }
    lines.push({ speaker, channel: "mixed", start_ms: start, end_ms: end, text, lang, stt_confidence: confidence(phrase.confidence) });
  }
  return lines;
}

/** Whole-file speakers, counted from 0: the first voice is the seller, the rest are clients (same rule as the Scribe path). */
function batchSpeaker(speaker: number): string {
  return speaker <= 0 ? "seller" : `client-${speaker}`;
}

/** Linear resample of 16-bit mono PCM to 16 kHz, the rate the push stream is opened with. */
export function to16k(chunk: Buffer, sampleRate: number): Buffer {
  if (!sampleRate || sampleRate === 16000) return chunk;
  const src = new Int16Array(chunk.buffer, chunk.byteOffset, Math.floor(chunk.byteLength / 2));
  const outLen = Math.floor((src.length * 16000) / sampleRate);
  const out = Buffer.alloc(outLen * 2);
  for (let i = 0; i < outLen; i++) {
    const pos = (i * sampleRate) / 16000;
    const j = Math.floor(pos);
    const a = src[j] ?? 0;
    const b = src[j + 1] ?? a;
    out.writeInt16LE(Math.round(a + (b - a) * (pos - j)), i * 2);
  }
  return out;
}

/** Live diarized speakers stay anonymous, as with Scribe: Guest-1 becomes spk_0. */
export function liveSpeaker(speakerId: string | undefined): string {
  const n = Number(speakerId?.match(/(\d+)/)?.[1]);
  return Number.isFinite(n) && n > 0 ? `spk_${n - 1}` : "speaker";
}

/** The Kritt language of a result's locale. Without a locale: the board language, or "" on Auto (the store fills in). */
function langOf(locale: string | undefined, language: string): string {
  return langFromLocale(locale) ?? (isAuto(language) ? "" : resolveLang(language));
}

function confidence(value: number | undefined): number {
  return typeof value === "number" ? Math.max(0.05, Math.min(0.99, value)) : 0.8;
}

type LiveInput = {
  config: AppConfig;
  language: string;
  language2?: string | null;
  channel: "mic" | "tab" | "mixed";
  onPartial: (text: string) => void;
  onSegment: (line: TranscriptLine) => void;
  onError: (message: string) => void;
  /** Whole-file use: continuous language identification on any board with several locales. */
  forceContinuous?: boolean;
  /** The recognizer reached the end of its input (every result is out). */
  onDone?: () => void;
  /** Whole-file use: audio the service may take before it throttles to real time (SDK property, in ms of audio). */
  transmitLengthMs?: number;
};

type AzureResult = { text?: string; offset?: number; duration?: number; json?: string; speakerId?: string; language?: string };

/**
 * Copy fields off an Azure SDK result by reading the getters.
 * Spreading a SpeechRecognitionResult drops text, offset and duration because they are getters over private fields.
 */
export function plainAzureResult(result: AzureResult, language?: string): AzureResult {
  return {
    text: result.text,
    offset: result.offset,
    duration: result.duration,
    json: result.json,
    speakerId: result.speakerId,
    language: language || result.language,
  };
}

/** Turn one final Azure result into a Kritt line. Azure offsets and durations are in 100 ns ticks from stream start. */
export function resultToLine(result: AzureResult, channel: LiveInput["channel"], language: string): TranscriptLine | null {
  const text = (result.text || "").trim();
  if (!text.replace(/[^\p{L}\p{N}]/gu, "")) return null;
  const start = Math.round((result.offset ?? 0) / 10_000);
  const end = start + Math.round((result.duration ?? 0) / 10_000);
  let score: number | undefined;
  try {
    score = (JSON.parse(result.json || "{}") as { NBest?: { Confidence?: number }[] }).NBest?.[0]?.Confidence;
  } catch {
    score = undefined;
  }
  // The call audio is diarized too: each distinct voice gets its own anonymous id. A tab result with no usable voice id stays "client-1".
  const voice = liveSpeaker(result.speakerId);
  const speaker = channel === "mic" ? "seller" : channel === "tab" && voice === "speaker" ? "client-1" : voice;
  return { speaker, channel, start_ms: start, end_ms: end, text, lang: langOf(result.language, language), stt_confidence: confidence(score) };
}

/** The SDK's own spelling. The service takes this much audio at full speed before it paces to real time. */
export const TRANSMIT_LENGTH_PROPERTY = "SPEECH-TransmitLengthBeforThrottleMs";

export class AzureLive implements LiveStt {
  private stream: speechSdk.PushAudioInputStream;
  private engine: speechSdk.SpeechRecognizer | speechSdk.ConversationTranscriber;
  private closed = false;
  /** Set when a fallback replaces this session: results flushed after that are dropped. A normal close keeps the last words. */
  private dropped = false;
  constructor(input: LiveInput, sdk: AzureSdk = speechSdk) {
    const { config } = input;
    // Use fromSubscription whenever a region is set. fromEndpoint with the Cognitive Services
    // REST host (https://{region}.api.cognitive.microsoft.com/) fails the live WebSocket with status 1006.
    // AZURE_SPEECH_ENDPOINT is only for whole-file REST (see azureEndpoint); it is not needed for live.
    // Only a new Auto board uses continuous language identification (the SDK needs the speech v2 endpoint, built with
    // fromEndpoint, and a region for it). Fixed and legacy "mixed" boards keep the earlier at-start identification on the
    // v1 endpoint (at most 4 locales). Auto without a region (endpoint only) falls back to at-start with the first 4.
    const all = azureLocales(input.language, config.azureEnLocale, input.language2);
    const continuous = (isAuto(input.language) || (input.forceContinuous === true && all.length > 1)) && Boolean(config.azureSpeechRegion);
    const locales = isAuto(input.language) && !continuous ? all.slice(0, 4) : all;
    const speech = continuous
      ? sdk.SpeechConfig.fromEndpoint(new URL(`wss://${config.azureSpeechRegion}.stt.speech.microsoft.com/speech/universal/v2`), config.azureSpeechKey)
      : config.azureSpeechRegion
        ? sdk.SpeechConfig.fromSubscription(config.azureSpeechKey, config.azureSpeechRegion)
        : sdk.SpeechConfig.fromEndpoint(new URL(config.azureSpeechEndpoint), config.azureSpeechKey);
    speech.outputFormat = sdk.OutputFormat.Detailed;
    // Match the Scribe voice-activity settings, so a line closes after the same pause and never runs past the cap.
    const silenceMs = Math.round(Number(config.sttVadSilenceSecs || "0.6") * 1000);
    if (silenceMs > 0) speech.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, String(silenceMs));
    if (config.sttMaxSegmentMs > 0) speech.setProperty("Speech_SegmentationMaximumTimeMs", String(Math.max(20000, config.sttMaxSegmentMs)));
    if (input.transmitLengthMs && input.transmitLengthMs > 0) speech.setProperty(TRANSMIT_LENGTH_PROPERTY, String(Math.round(input.transmitLengthMs)));
    this.stream = sdk.AudioInputStream.createPushStream(sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
    const audio = sdk.AudioConfig.fromStreamInput(this.stream);
    const auto = locales.length > 1 ? sdk.AutoDetectSourceLanguageConfig.fromLanguages(locales) : null;
    if (auto && continuous && sdk.LanguageIdMode) auto.mode = sdk.LanguageIdMode.Continuous;
    if (!auto) speech.speechRecognitionLanguage = locales[0];
    // One recorder (mixed) and the call audio (tab) are diarized; the mic is always the seller and is not.
    const diarize = input.channel !== "mic";
    const engine = diarize
      ? auto
        ? sdk.ConversationTranscriber.FromConfig(speech, auto, audio)
        : new sdk.ConversationTranscriber(speech, audio)
      : auto
        ? sdk.SpeechRecognizer.FromConfig(speech, auto, audio)
        : new sdk.SpeechRecognizer(speech, audio);
    this.engine = engine;
    if (config.sttKeyterms.length) {
      try {
        const phrases = sdk.PhraseListGrammar.fromRecognizer(engine as speechSdk.SpeechRecognizer);
        for (const term of config.sttKeyterms) phrases.addPhrase(term);
      } catch {
        // A phrase list is a hint only; carry on without it.
      }
    }
    const partial = (_: unknown, event: { result: AzureResult }) => {
      if (this.closed) return;
      const text = (event.result.text || "").trim();
      if (text) input.onPartial(text);
    };
    const final = (_: unknown, event: { result: AzureResult & { reason?: number } }) => {
      // Results flushed after a fallback switch belong to a replaced session.
      if (this.dropped || event.result.reason !== sdk.ResultReason.RecognizedSpeech) return;
      let detected: string | undefined;
      try {
        if (auto) detected = sdk.AutoDetectSourceLanguageResult.fromResult(event.result as never).language;
      } catch {
        detected = undefined;
      }
      const line = resultToLine(plainAzureResult(event.result, detected || undefined), input.channel, input.language);
      if (line) input.onSegment(line);
    };
    const canceled = (_: unknown, event: { reason?: number; errorDetails?: string }) => {
      if (event.reason === sdk.CancellationReason.Error && !this.closed) input.onError(`Azure Speech: ${event.errorDetails || "canceled"}`);
      else if (event.reason !== undefined && event.reason === sdk.CancellationReason.EndOfStream) input.onDone?.();
    };
    const stopped = () => input.onDone?.();
    if (diarize) {
      const t = engine as speechSdk.ConversationTranscriber;
      t.transcribing = partial as never;
      t.transcribed = final as never;
      t.canceled = canceled as never;
      t.sessionStopped = stopped as never;
      t.startTranscribingAsync(() => {}, (error) => !this.closed && input.onError(`Azure Speech: ${error}`));
    } else {
      const r = engine as speechSdk.SpeechRecognizer;
      r.recognizing = partial as never;
      r.recognized = final as never;
      r.canceled = canceled as never;
      r.sessionStopped = stopped as never;
      r.startContinuousRecognitionAsync(() => {}, (error) => !this.closed && input.onError(`Azure Speech: ${error}`));
    }
  }
  pushAudio(input: Buffer, sampleRate: number) {
    if (this.closed) return;
    const chunk = to16k(input, sampleRate);
    this.stream.write(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer);
  }
  /** End of input: close the push stream only, so the recognizer flushes its last results and reports the session end. */
  endInput() {
    if (!this.closed) this.stream.close();
  }
  /** Close without delivering any more results (the session is being replaced). */
  abandon() {
    this.dropped = true;
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.stream.close();
    const done = () => this.engine.close();
    if ("stopTranscribingAsync" in this.engine) this.engine.stopTranscribingAsync(done, done);
    else this.engine.stopContinuousRecognitionAsync(done, done);
  }
}

/** How far ahead of the recognizer's results the paced writer may run, in ms of audio. */
const PUSH_LEAD_MS = 120_000;
/** The writer never falls below this multiple of real time, so a long silence cannot stall it. */
const PUSH_MIN_SPEED = 4;
/** Give up when nothing is written and no result arrives for this long. */
const FILE_IDLE_MS = 180_000;
const PUSH_STEP = 64 * 1024;

async function* chunksOf(pcm: Buffer): AsyncGenerator<Buffer> {
  for (let at = 0; at < pcm.length; at += PUSH_STEP) yield pcm.subarray(at, Math.min(pcm.length, at + PUSH_STEP));
}

/**
 * Whole-file recognition through the live recognizer: the decoded audio goes into the push stream in paced chunks
 * (never far ahead of the results), with continuous language identification, so each line carries its own language.
 * Rejects on an Azure error, or when nothing happens for three minutes. Unless options.unthrottle is false, the
 * recognizer is told it may take the whole file at full speed (the service otherwise paces long files to about 2x real time).
 */
export function recognizeFileContinuous(
  config: AppConfig,
  source: PcmSource,
  input: { language: string; language2?: string | null },
  sdk: AzureSdk = speechSdk,
  options: { unthrottle?: boolean } = {},
): Promise<TranscriptLine[]> {
  return new Promise<TranscriptLine[]>((resolve, reject) => {
    const raw: TranscriptLine[] = [];
    let settled = false;
    let live: AzureLive | null = null;
    let timer: NodeJS.Timeout | undefined;
    let pushedBytes = 0;
    let lastEndMs = 0;
    const startedAt = Date.now();
    const finish = (error?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      live?.close();
      if (error) reject(new Error(error));
      else resolve(liveToFileLines(raw, config.sttMaxSegmentMs));
    };
    const touch = () => {
      heartbeat();
      if (settled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish("Azure Speech: file recognition timed out"), FILE_IDLE_MS);
    };
    touch();
    try {
      live = new AzureLive(
        {
          config,
          language: input.language,
          language2: input.language2,
          channel: "mixed",
          forceContinuous: true,
          transmitLengthMs: options.unthrottle === false ? undefined : MAX_UPLOAD_SECONDS * 1000,
          onPartial: touch,
          onSegment: (line) => {
            raw.push(line);
            lastEndMs = Math.max(lastEndMs, line.end_ms);
            touch();
          },
          onError: (message) => finish(message),
          onDone: () => finish(),
        },
        sdk,
      );
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error));
      return;
    }
    const session = live;
    const progressMs = () => Math.max(lastEndMs, (Date.now() - startedAt) * PUSH_MIN_SPEED);
    void (async () => {
      try {
        let written = 0;
        for await (const piece of Buffer.isBuffer(source) ? chunksOf(source) : source) {
          for (let at = 0; at < piece.length && !settled; at += PUSH_STEP) {
            const part = piece.subarray(at, Math.min(piece.length, at + PUSH_STEP));
            session.pushAudio(part, 16000);
            pushedBytes += part.length;
            touch();
            if (++written % 16 === 0) await new Promise((r) => setImmediate(r));
            while (!settled && pushedBytes / (PCM_BYTES_PER_SECOND / 1000) - progressMs() > PUSH_LEAD_MS) await new Promise((r) => setTimeout(r, 50));
          }
          if (settled) break;
        }
        if (!settled) session.endInput();
      } catch (error) {
        if (error instanceof AudioTooLongError) {
          settled = true;
          if (timer) clearTimeout(timer);
          live?.abandon();
          reject(error);
        } else finish(error instanceof Error ? error.message : String(error));
      }
    })();
  });
}

/**
 * Live lines to whole-file lines: voices ranked by first appearance (the first is the seller, as in the fast path),
 * then joined and capped by the same rules as phrasesToLines. Each line keeps its own language.
 */
export function liveToFileLines(lines: TranscriptLine[], maxLineMs = 0): TranscriptLine[] {
  const order = new Map<string, number>();
  let previous = 0;
  const phrases: FastPhrase[] = [];
  for (const line of [...lines].sort((a, b) => a.start_ms - b.start_ms)) {
    if (line.speaker !== "speaker" && !order.has(line.speaker)) order.set(line.speaker, order.size);
    const speaker = line.speaker === "speaker" ? previous : (order.get(line.speaker) ?? 0);
    previous = speaker;
    phrases.push({ speaker, offsetMilliseconds: line.start_ms, durationMilliseconds: line.end_ms - line.start_ms, text: line.text, locale: line.lang, confidence: line.stt_confidence });
  }
  // The locale field carries the bare language code; a line with no language stays "" on Auto for the store to fill.
  return phrasesToLines(phrases, "auto", maxLineMs);
}

/**
 * Upload bytes to 16 kHz mono 16-bit PCM. WAV is decoded here; other formats stream through ffmpeg when it is installed.
 * Null when neither can read the file (the caller then uses fast transcription).
 * Throws AudioTooLongError when the audio runs past maxSeconds.
 */
export async function decodeToPcm16k(bytes: Buffer, _filename = "", maxSeconds = MAX_UPLOAD_SECONDS): Promise<PcmSource | null> {
  const wav = decodeWav(bytes);
  if (wav) {
    if (wav.length > maxSeconds * PCM_BYTES_PER_SECOND) throw new AudioTooLongError(maxSeconds);
    return wav;
  }
  return ffmpegPcmStream(bytes, maxSeconds);
}

/** PCM (8, 16, 24, 32 bit) and 32-bit float WAV, any channel count, any rate. Null for anything else. */
export function decodeWav(bytes: Buffer): Buffer | null {
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") return null;
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let data: Buffer | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = bytes.toString("ascii", at, at + 4);
    let size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (body + size > bytes.length || (id === "data" && size === 0xffffffff)) size = bytes.length - body; // streamed files
    if (id === "fmt " && size >= 16) {
      format = bytes.readUInt16LE(body);
      channels = bytes.readUInt16LE(body + 2);
      rate = bytes.readUInt32LE(body + 4);
      bits = bytes.readUInt16LE(body + 14);
      if (format === 0xfffe && size >= 26) format = bytes.readUInt16LE(body + 24);
    } else if (id === "data") {
      data = bytes.subarray(body, body + size);
      break;
    }
    at = body + size + (size % 2);
  }
  const float = format === 3;
  if (!data || !channels || !rate || !(format === 1 || float) || ![8, 16, 24, 32].includes(bits) || (float && bits !== 32)) return null;
  const width = bits / 8;
  const frames = Math.floor(data.length / (width * channels));
  const mono = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const o = (i * channels + c) * width;
      sum += float ? data.readFloatLE(o) * 32768 : bits === 8 ? (data[o] - 128) * 256 : bits === 16 ? data.readInt16LE(o) : bits === 24 ? data.readIntLE(o, 3) / 256 : data.readInt32LE(o) / 65536;
    }
    mono.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / channels))), i * 2);
  }
  return to16k(mono, rate);
}

/**
 * Decode any media to 16 kHz mono PCM through ffmpeg, as a stream of chunks (the consumer's pace is ffmpeg's pace).
 * Video tracks are dropped, input comes from stdin only, and output is capped at maxSeconds: past it the stream throws
 * AudioTooLongError. Null when ffmpeg is missing or produces nothing.
 */
export async function ffmpegPcmStream(bytes: Buffer, maxSeconds = MAX_UPLOAD_SECONDS, command = "ffmpeg"): Promise<AsyncIterable<Buffer> | null> {
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(
      command,
      ["-v", "error", "-protocol_whitelist", "pipe", "-i", "pipe:0", "-vn", "-t", String(maxSeconds + 1), "-f", "s16le", "-ar", "16000", "-ac", "1", "pipe:1"],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
  } catch {
    return null;
  }
  const stdout = child.stdout!;
  const exit = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code));
  });
  child.stdin?.on("error", () => {});
  child.stdin?.end(bytes);
  const stop = () => {
    if (child.exitCode === null && !child.killed) child.kill();
  };
  const readIdleMs = 120_000;
  const iterator = stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const next = async () => {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        iterator.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("ffmpeg stopped producing audio")), readIdleMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  let first: IteratorResult<Buffer>;
  try {
    first = await next();
  } catch {
    stop();
    return null;
  }
  if (first.done) {
    stop();
    return null;
  }
  const cap = maxSeconds * PCM_BYTES_PER_SECOND;
  return (async function* () {
    let total = 0;
    try {
      let step: IteratorResult<Buffer> = first;
      while (!step.done) {
        total += step.value.length;
        if (total > cap) throw new AudioTooLongError(maxSeconds);
        yield step.value;
        step = await next();
      }
      if ((await exit) !== 0) throw new Error("ffmpeg could not decode the audio");
    } finally {
      stop();
    }
  })();
}
