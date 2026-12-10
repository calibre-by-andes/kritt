import WebSocket from "ws";
import type { AppConfig } from "./config.ts";
import { fixtureIdForFilename, loadFixture, type FixtureLine } from "./fixtures.ts";
import { AudioTooLongError, AzureLive, transcribeAzure, type AzureBatchDeps, type AzureSdk } from "./stt-azure.ts";
import { LANGUAGES, boardLangs, isAuto, isLegacyMixed, langFromEleven, resolveLang } from "./i18n.ts";
import { detectLanguage } from "./langdetect.ts";

export type TranscriptLine = {
  speaker: string;
  channel: "mic" | "tab" | "mixed";
  start_ms: number;
  end_ms: number;
  text: string;
  lang: string;
  stt_confidence: number;
};

export type BatchResult = {
  adapter: "mock" | "scribe" | "azure";
  fixture: string | null;
  segments: TranscriptLine[];
};

type Word = {
  text: string;
  type?: string;
  start?: number | null;
  end?: number | null;
  speaker_id?: string | null;
  logprob?: number;
};

/** Which speech service runs: Azure when switched on and configured, else ElevenLabs Scribe, else the mock. */
export function sttProvider(config: AppConfig): "azure" | "scribe" | "mock" {
  if (config.sttProvider === "azure" && config.azureSpeechKey && (config.azureSpeechRegion || config.azureSpeechEndpoint)) return "azure";
  return config.elevenKey ? "scribe" : "mock";
}

export function createBatchStt(config: AppConfig, deps: AzureBatchDeps = {}) {
  const scribe = createScribeBatch(config);
  const provider = sttProvider(config);
  return {
    name: provider,
    async transcribe(input: { bytes: Buffer; filename: string; language: string; language2?: string | null }): Promise<BatchResult> {
      if (provider !== "azure") return scribe.transcribe(input);
      try {
        return { adapter: "azure", fixture: null, segments: await transcribeAzure(config, input, deps) };
      } catch (error) {
        // ElevenLabs stays the fallback while it is configured. A file past the length limit is refused outright.
        if (error instanceof AudioTooLongError || !config.elevenKey) throw error;
        console.warn(`Azure Speech failed, using ElevenLabs: ${error instanceof Error ? error.message : error}`);
        return scribe.transcribe(input);
      }
    },
  };
}

function createScribeBatch(config: AppConfig) {
  return {
    async transcribe(input: { bytes: Buffer; filename: string; language: string; language2?: string | null }): Promise<BatchResult> {
      if (!config.elevenKey) {
        const fixture = loadFixture(fixtureIdForFilename(input.filename));
        return {
          adapter: "mock",
          fixture: fixture.id,
          segments: fixture.lines.map((line) => lineToSegment(line, "mixed", fixture.lang)),
        };
      }
      const form = new FormData();
      form.append("model_id", config.scribeModel);
      form.append("diarize", "true");
      form.append("timestamps_granularity", "word");
      form.append("file", new Blob([new Uint8Array(input.bytes)]), input.filename || "audio.wav");
      const language = scribeLanguage(input.language, input.language2);
      if (language) form.append("language_code", language);
      const terms = (process.env.ELEVENLABS_KEYTERMS || "")
        .split(",")
        .map((term) => term.trim())
        .filter(Boolean);
      for (const term of terms) form.append("keyterms", term);
      const response = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
        method: "POST",
        headers: { "xi-api-key": config.elevenKey },
        body: form,
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        throw new Error(`Scribe ${response.status}: ${detail}`);
      }
      const payload = (await response.json()) as { language_code?: string; words?: Word[]; text?: string };
      // Scribe names one language for the whole file. With a fixed board language it is that language; otherwise what Scribe heard.
      const lang = langFromEleven(payload.language_code) ?? (isAuto(input.language) ? "" : resolveLang(input.language));
      return { adapter: "scribe", fixture: null, segments: wordsToLines(payload.words ?? [], lang, "mixed") };
    },
  };
}

export type LiveStt = {
  pushAudio: (chunk: Buffer, sampleRate: number) => void;
  close: () => void;
};

export function openLiveStt(input: {
  config: AppConfig;
  language: string;
  language2?: string | null;
  channel: "mic" | "tab" | "mixed";
  fixtureId: string | null;
  onPartial: (text: string) => void;
  onSegment: (line: TranscriptLine) => void;
  onError: (message: string) => void;
  /** Tests pass a stand-in Speech SDK. */
  azureSdk?: AzureSdk;
}): LiveStt {
  const provider = sttProvider(input.config);
  if (provider === "mock") return new MockLive(input);
  if (provider === "scribe") return new ScribeLive(input);
  return new FallbackLive(input);
}

/** Azure first; on an Azure error, switch the rest of the session to ElevenLabs when it is configured. */
class FallbackLive implements LiveStt {
  private active: LiveStt;
  private switched = false;
  /** Audio pushed so far, so ElevenLabs lines after a switch continue the session clock instead of restarting at 0. */
  private audioMs = 0;
  constructor(private input: Parameters<typeof openLiveStt>[0]) {
    this.active = new AzureLive({ ...input, onError: (message) => this.fail(message) }, input.azureSdk);
  }
  private fail(message: string) {
    if (this.switched || !this.input.config.elevenKey) {
      this.input.onError(message);
      return;
    }
    this.switched = true;
    const failed = this.active;
    const offset = Math.round(this.audioMs);
    this.active = new ScribeLive({
      ...this.input,
      onSegment: (line) => this.input.onSegment({ ...line, start_ms: line.start_ms + offset, end_ms: line.end_ms + offset }),
    });
    this.input.onError(`${message}. Switched to ElevenLabs for the rest of this session.`);
    if (failed instanceof AzureLive) failed.abandon();
    else failed.close();
  }
  pushAudio(chunk: Buffer, sampleRate: number) {
    this.audioMs += (chunk.length / (Math.max(1, sampleRate) * 2)) * 1000;
    this.active.pushAudio(chunk, sampleRate);
  }
  close() {
    this.active.close();
  }
}

class MockLive implements LiveStt {
  private bytes = 0;
  private cursor = 0;
  private lines: FixtureLine[] = [];
  private lang = "nb";
  constructor(private input: Parameters<typeof openLiveStt>[0]) {
    if (input.fixtureId) {
      const fixture = loadFixture(input.fixtureId);
      this.lines = fixture.lines;
      this.lang = fixture.lang;
    }
  }
  pushAudio(chunk: Buffer, sampleRate: number) {
    if (!this.lines.length) return;
    this.bytes += chunk.length;
    const seconds = this.bytes / (Math.max(1, sampleRate) * 2);
    while (this.cursor < this.lines.length && this.lines[this.cursor].start_ms / 1000 <= seconds) {
      const line = this.lines[this.cursor++];
      this.input.onSegment(lineToSegment(line, this.input.channel, this.lang));
    }
  }
  close() {}
}

class ScribeLive implements LiveStt {
  private socket: WebSocket | null = null;
  private clockMs = 0;
  private opened = false;
  private queue: { chunk: Buffer; sampleRate: number }[] = [];
  /** Audio clock at the last commit, and whether speech was heard since (cap segment length). */
  private committedAtMs = 0;
  private heardSinceCommit = false;
  constructor(private input: Parameters<typeof openLiveStt>[0]) {
    const url = new URL("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
    // Diarization (who spoke) is only offered on scribe_v3_live, so one-recorder audio and the call audio use that model.
    const diarize = input.channel !== "mic" && input.config.sttDiarizeModel !== "";
    url.searchParams.set("model_id", diarize ? input.config.sttDiarizeModel : input.config.scribeRealtimeModel);
    url.searchParams.set("commit_strategy", "vad");
    url.searchParams.set("include_timestamps", "true");
    url.searchParams.set("audio_format", "pcm_16000");
    if (input.config.sttVadSilenceSecs) url.searchParams.set("vad_silence_threshold_secs", input.config.sttVadSilenceSecs);
    // One recorder for both sides (replay or a room mic): ask Scribe who spoke each word (talk share).
    if (diarize) url.searchParams.set("diarize", "true");
    const language = scribeLanguage(input.language, input.language2);
    if (language) url.searchParams.set("language_code", language);
    const socket = new WebSocket(url, { headers: { "xi-api-key": input.config.elevenKey } });
    this.socket = socket;
    socket.on("open", () => {
      this.opened = true;
      for (const item of this.queue) this.send(item.chunk, item.sampleRate);
      this.queue = [];
    });
    socket.on("message", (data) => this.onMessage(String(data)));
    socket.on("error", (error) => this.input.onError(error.message));
    socket.on("close", () => {
      this.opened = false;
    });
  }
  pushAudio(chunk: Buffer, sampleRate: number) {
    this.clockMs += Math.round((chunk.length / 2 / Math.max(1, sampleRate)) * 1000);
    if (!this.opened) {
      this.queue.push({ chunk, sampleRate });
      return;
    }
    this.send(chunk, sampleRate);
  }
  close() {
    if (this.pendingPlain) clearTimeout(this.pendingPlain);
    for (const timer of this.awaitingDiarized.values()) clearTimeout(timer);
    this.socket?.close();
  }
  private send(chunk: Buffer, sampleRate: number) {
    const max = this.input.config.sttMaxSegmentMs;
    const commit = max > 0 && this.heardSinceCommit && this.clockMs - this.committedAtMs >= max;
    if (commit) {
      this.committedAtMs = this.clockMs;
      this.heardSinceCommit = false;
    }
    this.socket?.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: chunk.toString("base64"),
        commit,
        sample_rate: sampleRate,
      }),
    );
  }
  private onMessage(raw: string) {
    let message: {
      message_type?: string;
      text?: string;
      error?: string;
      words?: Word[];
    };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    if (message.message_type === "partial_transcript" && message.text) {
      this.heardSinceCommit = true;
      this.input.onPartial(message.text);
      return;
    }
    if (message.message_type === "error" || message.message_type?.endsWith("error") || message.error) {
      this.input.onError(message.error || message.message_type || "scribe error");
      return;
    }
    // Diarized sessions: Scribe sends committed_transcript, committed_transcript_with_timestamps and then (or
    // sometimes before) diarized_transcript for the same segment_index. Use the diarized one; if it does not come
    // within 1.5 s, fall back to the timestamped one so speech is never lost.
    if (this.diarize) {
      const index = (message as { segment_index?: number }).segment_index;
      if (message.message_type === "diarized_transcript") {
        const waiting = index != null ? this.awaitingDiarized.get(index) : undefined;
        if (waiting) clearTimeout(waiting);
        if (index != null) this.awaitingDiarized.delete(index);
        if (index != null) this.diarizedDone.add(index);
        this.commit(message);
        return;
      }
      if (message.message_type === "committed_transcript_with_timestamps" && index != null && !this.diarizedDone.has(index)) {
        const fallback = message;
        this.awaitingDiarized.set(index, setTimeout(() => {
          this.awaitingDiarized.delete(index);
          this.commit(fallback);
        }, 1500));
        return;
      }
      if (message.message_type === "committed_transcript" || message.message_type === "committed_transcript_with_timestamps") return;
    }
    // With include_timestamps Scribe sends every commit twice: committed_transcript, then
    // committed_transcript_with_timestamps. Keep one (every line was stored twice before).
    if (message.message_type === "committed_transcript") {
      if (this.pendingPlain) clearTimeout(this.pendingPlain);
      const plain = message;
      this.pendingPlain = setTimeout(() => {
        this.pendingPlain = null;
        this.commit(plain);
      }, 400);
      return;
    }
    if (message.message_type === "committed_transcript_with_timestamps") {
      if (this.pendingPlain) clearTimeout(this.pendingPlain);
      this.pendingPlain = null;
      this.commit(message);
    }
  }
  private pendingPlain: NodeJS.Timeout | null = null;
  private awaitingDiarized = new Map<number, NodeJS.Timeout>();
  private diarizedDone = new Set<number>();
  private get diarize() {
    return this.input.channel !== "mic" && this.input.config.sttDiarizeModel !== "";
  }
  private lastCommit = { text: "", at: 0 };
  private commit(message: { text?: string; words?: Word[] }) {
    {
      this.committedAtMs = this.clockMs;
      this.heardSinceCommit = false;
      const text = (message.text || "").trim();
      if (!text) return;
      if (text === this.lastCommit.text && Date.now() - this.lastCommit.at < 3000) return; // same commit, other message type
      this.lastCommit = { text, at: Date.now() };
      const words = message.words ?? [];
      if (this.input.channel !== "mic" && words.some((word) => word.speaker_id)) {
        // Split a diarized commit into one line per speaker turn; speaker ids stay anonymous (spk_0, spk_1, ...).
        for (const line of diarizedLines(words, this.input.channel, this.input.language, this.input.language2)) this.input.onSegment(line);
        return;
      }
      const start = words.find((word) => word.start != null)?.start;
      const end = [...words].reverse().find((word) => word.end != null)?.end;
      const speaker = this.input.channel === "mic" ? "seller" : this.input.channel === "tab" ? "client-1" : "speaker";
      this.input.onSegment({
        speaker,
        channel: this.input.channel,
        start_ms: start != null ? Math.round(start * 1000) : Math.max(0, this.clockMs - 2000),
        end_ms: end != null ? Math.round(end * 1000) : this.clockMs,
        text,
        lang: lineLang(this.input.language, text, this.input.language2),
        stt_confidence: confidenceFrom(words),
      });
    }
  }
}

function diarizedLines(words: Word[], channel: TranscriptLine["channel"], language: string, language2?: string | null): TranscriptLine[] {
  const spoken = words.filter((word) => word.type !== "audio_event");
  const groups: Word[][] = [];
  for (const word of spoken) {
    const last = groups[groups.length - 1];
    const lastSpeaker = last?.find((w) => w.speaker_id)?.speaker_id;
    if (!last || (word.speaker_id && lastSpeaker && word.speaker_id !== lastSpeaker)) groups.push([word]);
    else last.push(word);
  }
  return groups
    .map((group) => {
      const text = group.map((word) => word.text).join("").replace(/\s+/g, " ").trim();
      const start = group.find((word) => word.start != null)?.start ?? 0;
      const end = [...group].reverse().find((word) => word.end != null)?.end ?? start;
      const id = group.find((word) => word.speaker_id)?.speaker_id || "speaker_0";
      return {
        speaker: `spk_${(id.match(/(\d+)/)?.[1] ?? "0")}`,
        channel,
        start_ms: Math.round(start * 1000),
        end_ms: Math.round((end || start) * 1000),
        text,
        lang: lineLang(language, text, language2),
        stt_confidence: confidenceFrom(group),
      };
    })
    .filter((line) => line.text.replace(/[^\p{L}\p{N}]/gu, "").length > 0);
}

function lineToSegment(line: FixtureLine, channel: TranscriptLine["channel"], lang: string): TranscriptLine {
  return {
    speaker: line.speaker,
    channel,
    start_ms: line.start_ms,
    end_ms: line.end_ms,
    text: line.text,
    lang,
    stt_confidence: line.stt_confidence,
  };
}

/**
 * Scribe's language_code: ISO 639-1 as before (en, nb), now for every board language. null lets Scribe detect:
 * Auto, a second language, and the old "mixed" boards.
 */
function scribeLanguage(language: string, language2?: string | null): string | null {
  if (isAuto(language) || isLegacyMixed(language)) return null;
  const { main, second } = boardLangs(language, language2);
  return second ? null : LANGUAGES[main].scribe;
}

/** Language of one live line from Scribe, which does not say. A fixed board language is it; on Auto the text decides. */
function lineLang(language: string, text: string, language2?: string | null): string {
  if (isAuto(language) || isLegacyMixed(language) || boardLangs(language, language2).second) return detectLanguage(text)?.lang ?? "";
  return resolveLang(language);
}

function wordsToLines(words: Word[], lang: string, channel: TranscriptLine["channel"]): TranscriptLine[] {
  const spoken = words.filter((word) => word.type !== "audio_event");
  const groups: Word[][] = [];
  let current: Word[] = [];
  let speaker = "";
  for (const word of spoken) {
    const nextSpeaker = word.speaker_id || speaker || "speaker_0";
    const previousEnd = current.length ? current[current.length - 1].end : null;
    const pause = previousEnd != null && word.start != null && word.start - previousEnd > 1.1;
    if (current.length && (nextSpeaker !== speaker || pause)) {
      groups.push(current);
      current = [];
    }
    speaker = nextSpeaker;
    current.push(word);
  }
  if (current.length) groups.push(current);
  return groups
    .map((group) => {
      const text = group
        .map((word) => word.text)
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      const start = group.find((word) => word.start != null)?.start ?? 0;
      const end = [...group].reverse().find((word) => word.end != null)?.end ?? start;
      return {
        speaker: mapSpeaker(group.find((word) => word.speaker_id)?.speaker_id || "speaker_0"),
        channel,
        start_ms: Math.round(start * 1000),
        end_ms: Math.round((end || start) * 1000),
        text,
        lang,
        stt_confidence: confidenceFrom(group),
      };
    })
    .filter((line) => line.text.length > 1);
}

function mapSpeaker(id: string): string {
  if (id === "agent" || id === "speaker_0") return "seller";
  const match = id.match(/(\d+)/);
  if (match) {
    const n = Number(match[1]);
    return n === 0 ? "seller" : `client-${n}`;
  }
  return id;
}

function confidenceFrom(words: Word[]): number {
  const scores = words.map((word) => word.logprob).filter((value): value is number => typeof value === "number");
  if (!scores.length) return 0.8;
  const avg = scores.reduce((sum, value) => sum + value, 0) / scores.length;
  return Math.max(0.05, Math.min(0.99, Math.exp(avg)));
}
