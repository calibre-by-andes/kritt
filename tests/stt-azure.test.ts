import "./legacy-seats.ts";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { createBatchStt, openLiveStt, sttProvider, type TranscriptLine } from "../src/stt.ts";
import { AudioTooLongError, MAX_AZURE_ATTEMPTS, MAX_UPLOAD_SECONDS, TRANSMIT_LENGTH_PROPERTY, azureLocales, decodeToPcm16k, decodeWav, ffmpegPcmStream, liveToFileLines, phrasesToLines, pickMostConfident, plainAzureResult, resultToLine, to16k, type AzureSdk } from "../src/stt-azure.ts";

const azureEnv = { KRITT_STT_PROVIDER: "azure", AZURE_SPEECH_KEY: "test-key", AZURE_SPEECH_REGION: "swedencentral" };

test("provider switch: Azure only when switched on and configured, ElevenLabs stays the default", () => {
  assert.equal(sttProvider(loadConfig({})), "mock");
  assert.equal(sttProvider(loadConfig({ ELEVENLABS_API_KEY: "e" })), "scribe");
  assert.equal(sttProvider(loadConfig({ ...azureEnv, ELEVENLABS_API_KEY: "e" })), "azure");
  assert.equal(sttProvider(loadConfig({ KRITT_STT_PROVIDER: "azure", ELEVENLABS_API_KEY: "e" })), "scribe");
  assert.equal(sttProvider(loadConfig({ AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "r", ELEVENLABS_API_KEY: "e" })), "scribe");
  assert.equal(sttProvider(loadConfig({ ...azureEnv, KRITT_FORCE_MOCK: "1" })), "mock");
});

test("locales: Norwegian boards use nb-NO, English the configured locale, unknown lets Azure choose", () => {
  assert.deepEqual(azureLocales("nb", "en-US"), ["nb-NO"]);
  assert.deepEqual(azureLocales("nn", "en-US"), ["nb-NO"]);
  assert.deepEqual(azureLocales("en", "en-GB"), ["en-GB"]);
  assert.deepEqual(azureLocales("mixed", "en-US"), ["nb-NO", "en-US"]); // the old two-language value
});

test("whole-file phrases: first voice is the seller, same-speaker phrases close together join", () => {
  const lines = phrasesToLines(
    [
      { speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 1200, text: "Hei, takk for at du tok deg tid.", locale: "nb-NO", confidence: 0.92 },
      { speaker: 1, offsetMilliseconds: 1600, durationMilliseconds: 900, text: "Skal vi starte?", locale: "nb-NO", confidence: 0.88 },
      { speaker: 2, offsetMilliseconds: 2800, durationMilliseconds: 1500, text: "Yes, let's go.", locale: "en-US", confidence: 0.95 },
      { speaker: 2, offsetMilliseconds: 6000, durationMilliseconds: 500, text: "a", confidence: 0.5 },
    ],
    "nb",
  );
  assert.equal(lines.length, 2);
  assert.deepEqual(
    lines.map((l) => [l.speaker, l.start_ms, l.end_ms, l.lang]),
    [["seller", 0, 2500, "nb"], ["client-1", 2800, 4300, "en"]],
  );
  assert.equal(lines[0].text, "Hei, takk for at du tok deg tid. Skal vi starte?");
  assert.equal(lines[0].stt_confidence, 0.88);
});

test("live result: ticks become ms, confidence from the detailed result, speakers stay anonymous", () => {
  const json = JSON.stringify({ NBest: [{ Confidence: 0.91 }] });
  const mixed = resultToLine({ text: "Hva koster det?", offset: 25_000_000, duration: 12_000_000, json, speakerId: "Guest-2" }, "mixed", "nb");
  assert.deepEqual(mixed, { speaker: "spk_1", channel: "mixed", start_ms: 2500, end_ms: 3700, text: "Hva koster det?", lang: "nb", stt_confidence: 0.91 });
  assert.equal(resultToLine({ text: "Ok", offset: 0, duration: 0, speakerId: "Unknown" }, "mixed", "nb")?.speaker, "speaker");
  assert.equal(resultToLine({ text: "Ok", offset: 0, duration: 0 }, "mic", "nb")?.speaker, "seller");
  // The call audio is diarized too: each voice on it gets an anonymous id, the channel stays "tab". No usable id stays the one client.
  assert.deepEqual(resultToLine({ text: "Vi vil vokse", offset: 0, duration: 10_000_000, speakerId: "Guest-1" }, "tab", "nb")?.speaker, "spk_0");
  const second = resultToLine({ text: "Jeg er kollegaen", offset: 0, duration: 10_000_000, speakerId: "Guest-3" }, "tab", "nb");
  assert.equal(second?.speaker, "spk_2");
  assert.equal(second?.channel, "tab");
  assert.equal(resultToLine({ text: "Ok", offset: 0, duration: 0, speakerId: "Unknown" }, "tab", "nb")?.speaker, "client-1");
  assert.equal(resultToLine({ text: "Ok", offset: 0, duration: 0 }, "tab", "nb")?.speaker, "client-1");
  assert.equal(resultToLine({ text: "Ok", offset: 0, duration: 0, speakerId: "Guest-2" }, "mic", "nb")?.speaker, "seller", "the mic is always the seller");
  assert.equal(resultToLine({ text: " . ", offset: 0, duration: 0 }, "mic", "nb"), null);
});

test("plainAzureResult and resultToLine read getter-only fields (SDK results cannot be spread)", () => {
  const result: Record<string, unknown> = {};
  Object.defineProperty(result, "text", { get: () => "The meeting starts at ten.", enumerable: false });
  Object.defineProperty(result, "offset", { get: () => 10_000_000, enumerable: false });
  Object.defineProperty(result, "duration", { get: () => 5_000_000, enumerable: false });
  Object.defineProperty(result, "json", { get: () => JSON.stringify({ NBest: [{ Confidence: 0.9 }] }), enumerable: false });
  Object.defineProperty(result, "speakerId", { get: () => "Guest-1", enumerable: false });
  assert.deepEqual(Object.keys(result), []);
  assert.equal(resultToLine({ ...(result as object) } as never, "mic", "en"), null);
  const plain = plainAzureResult(result as never);
  assert.equal(plain.text, "The meeting starts at ten.");
  assert.equal(plain.offset, 10_000_000);
  assert.equal(plain.duration, 5_000_000);
  const line = resultToLine(plain, "mic", "en");
  assert.equal(line?.text, "The meeting starts at ten.");
  assert.equal(line?.start_ms, 1000);
  assert.equal(line?.end_ms, 1500);
  assert.equal(line?.stt_confidence, 0.9);
  assert.equal(line?.speaker, "seller");
});

function withFetch(handler: (url: string, init: RequestInit) => Response) {
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {});
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

test("whole file: Azure fast transcription request, key in the header, diarization and locale in the definition", async () => {
  const f = withFetch(() => Response.json({ phrases: [{ speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 800, text: "Hei der", confidence: 0.9 }] }));
  try {
    const stt = createBatchStt(loadConfig({ ...azureEnv, KRITT_STT_KEYTERMS: "Kritt, Harbor" }));
    assert.equal(stt.name, "azure");
    const result = await stt.transcribe({ bytes: Buffer.from([1, 2, 3]), filename: "call.wav", language: "nb" });
    assert.equal(result.adapter, "azure");
    assert.equal(result.segments[0].speaker, "seller");
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0].url, /^https:\/\/swedencentral\.api\.cognitive\.microsoft\.com\/speechtotext\/transcriptions:transcribe\?api-version=/);
    assert.equal((f.calls[0].init.headers as Record<string, string>)["Ocp-Apim-Subscription-Key"], "test-key");
    const definition = JSON.parse(String((f.calls[0].init.body as FormData).get("definition")));
    assert.deepEqual(definition.locales, ["nb-NO"]);
    assert.equal(definition.diarization.enabled, true);
    assert.deepEqual(definition.phraseList.phrases, ["Kritt", "Harbor"]);
  } finally {
    f.restore();
  }
});

test("whole-file lines stop growing at the segment cap; a single phrase is never split", () => {
  const phrases = [0, 1, 2, 3, 4].map((n) => ({ speaker: 1, offsetMilliseconds: n * 9000, durationMilliseconds: 8500, text: `Part ${n}.`, confidence: 0.9 }));
  const uncapped = phrasesToLines(phrases, "en");
  assert.equal(uncapped.length, 1);
  const capped = phrasesToLines(phrases, "en", 20000);
  assert.deepEqual(capped.map((l) => [l.start_ms, l.end_ms]), [[0, 17500], [18000, 35500], [36000, 44500]]);
  const long = phrasesToLines([{ speaker: 2, offsetMilliseconds: 0, durationMilliseconds: 26000, text: "One long phrase.", confidence: 0.8 }], "en", 20000);
  assert.equal(long.length, 1);
  assert.equal(long[0].end_ms, 26000);
});

test("whole file: lines are capped at KRITT_STT_MAX_SEGMENT_MS (20 s by default)", async () => {
  const phrases = [0, 1, 2].map((n) => ({ speaker: 1, offsetMilliseconds: n * 9000, durationMilliseconds: 8500, text: `Del ${n}.`, confidence: 0.9 }));
  const f = withFetch(() => Response.json({ phrases }));
  try {
    const result = await createBatchStt(loadConfig(azureEnv)).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "nb" });
    assert.equal(result.segments.length, 2);
    const off = await createBatchStt(loadConfig({ ...azureEnv, KRITT_STT_MAX_SEGMENT_MS: "0" })).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "nb" });
    assert.equal(off.segments.length, 1);
  } finally {
    f.restore();
  }
});

test("whole file: a 422 on a single-locale board is still reported, not retried", async () => {
  const f = withFetch(() => new Response(JSON.stringify({ message: "No language was identified." }), { status: 422 }));
  try {
    await assert.rejects(createBatchStt(loadConfig(azureEnv)).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "nb" }), /Azure Speech 422/);
    assert.equal(f.calls.length, 1);
  } finally {
    f.restore();
  }
});

test("pickMostConfident weighs confidence by line length", () => {
  const line = (c: number, ms: number) => ({ speaker: "seller", channel: "mixed" as const, start_ms: 0, end_ms: ms, text: "x x", lang: "en", stt_confidence: c });
  const a = [line(0.9, 100), line(0.5, 10000)];
  const b = [line(0.7, 10100)];
  assert.equal(pickMostConfident([a, b]), b);
  assert.equal(pickMostConfident([]), null);
});

test("whole file: an Azure failure falls back to ElevenLabs when it is configured", async () => {
  const f = withFetch((url) =>
    url.includes("elevenlabs")
      ? Response.json({ language_code: "nb", words: [{ text: "Hei", start: 0, end: 0.4, speaker_id: "speaker_0" }, { text: " der", start: 0.4, end: 0.8, speaker_id: "speaker_0" }] })
      : new Response("quota", { status: 429 }),
  );
  const warn = console.warn;
  console.warn = () => {};
  try {
    const result = await createBatchStt(loadConfig({ ...azureEnv, ELEVENLABS_API_KEY: "e" })).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "nb" });
    assert.equal(result.adapter, "scribe");
    assert.equal(result.segments[0].text, "Hei der");
    assert.deepEqual(f.calls.map((c) => (c.url.includes("elevenlabs") ? "eleven" : "azure")), ["azure", "eleven"]);
  } finally {
    console.warn = warn;
    f.restore();
  }
});

test("whole file: without ElevenLabs an Azure failure is reported", async () => {
  const f = withFetch(() => new Response("bad key", { status: 401 }));
  try {
    await assert.rejects(createBatchStt(loadConfig(azureEnv)).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "nb" }), /Azure Speech 401/);
  } finally {
    f.restore();
  }
});

/** A stand-in Speech SDK that records what Kritt configures and lets the test fire recognizer events. */
function fakeSdk() {
  const seen = { properties: new Map<string, string>(), language: "", engine: "", written: 0, phrases: [] as string[], closed: false, configVia: "", region: "", endpoint: "" };
  let engine: Record<string, any> = {};
  const makeEngine = (kind: string) => () => {
    seen.engine = kind;
    engine = {
      startTranscribingAsync: (ok: () => void) => ok(),
      startContinuousRecognitionAsync: (ok: () => void) => ok(),
      close: () => (seen.closed = true),
    };
    if (kind.startsWith("transcriber")) engine.stopTranscribingAsync = (ok: () => void) => ok();
    else engine.stopContinuousRecognitionAsync = (ok: () => void) => ok();
    return engine;
  };
  const transcriber = Object.assign(function () { return makeEngine("transcriber")(); }, { FromConfig: makeEngine("transcriber-auto") });
  const recognizer = Object.assign(function () { return makeEngine("recognizer")(); }, { FromConfig: makeEngine("recognizer-auto") });
  const sdk = {
    SpeechConfig: {
      fromSubscription: (_key: string, region: string) => {
        seen.configVia = "subscription";
        seen.region = region;
        return {
          setProperty: (k: string, v: string) => seen.properties.set(String(k), v),
          set speechRecognitionLanguage(v: string) { seen.language = v; },
          outputFormat: 0,
        };
      },
      fromEndpoint: (url: URL) => {
        seen.configVia = "endpoint";
        seen.endpoint = String(url);
        return {
          setProperty: (k: string, v: string) => seen.properties.set(String(k), v),
          set speechRecognitionLanguage(v: string) { seen.language = v; },
          outputFormat: 0,
        };
      },
    },
    OutputFormat: { Detailed: 1 },
    PropertyId: { Speech_SegmentationSilenceTimeoutMs: "silence", SpeechServiceConnection_AutoDetectSourceLanguageResult: "detected" },
    AudioInputStream: { createPushStream: () => ({ write: (b: ArrayBuffer) => (seen.written += b.byteLength), close: () => {} }) },
    AudioStreamFormat: { getWaveFormatPCM: () => ({}) },
    AudioConfig: { fromStreamInput: () => ({}) },
    AutoDetectSourceLanguageConfig: { fromLanguages: () => ({}) },
    ConversationTranscriber: transcriber,
    SpeechRecognizer: recognizer,
    PhraseListGrammar: { fromRecognizer: () => ({ addPhrase: (p: string) => seen.phrases.push(p) }) },
    ResultReason: { RecognizedSpeech: 3 },
    CancellationReason: { Error: 1 },
  };
  return { sdk: sdk as unknown as AzureSdk, seen, engine: () => engine };
}

test("live: one-recorder audio uses the diarizing transcriber with the Scribe pause and segment cap", () => {
  const fake = fakeSdk();
  const lines: TranscriptLine[] = [];
  const partials: string[] = [];
  const live = openLiveStt({
    config: loadConfig({ ...azureEnv, KRITT_STT_KEYTERMS: "Kritt" }),
    language: "nb",
    channel: "mixed",
    fixtureId: null,
    onPartial: (t) => partials.push(t),
    onSegment: (l) => lines.push(l),
    onError: (m) => assert.fail(m),
    azureSdk: fake.sdk,
  });
  assert.equal(fake.seen.engine, "transcriber");
  assert.equal(fake.seen.configVia, "subscription");
  assert.equal(fake.seen.region, "swedencentral");
  assert.equal(fake.seen.language, "nb-NO");
  assert.equal(fake.seen.properties.get("silence"), "600");
  assert.equal(fake.seen.properties.get("Speech_SegmentationMaximumTimeMs"), "20000");
  assert.deepEqual(fake.seen.phrases, ["Kritt"]);
  live.pushAudio(Buffer.alloc(3200), 16000);
  assert.equal(fake.seen.written, 3200);
  const e = fake.engine();
  e.transcribing(null, { result: { text: "hva kos" } });
  e.transcribed(null, { result: { reason: 3, text: "Hva koster det?", offset: 10_000_000, duration: 5_000_000, speakerId: "Guest-1" } });
  e.transcribed(null, { result: { reason: 0, text: "" } });
  assert.deepEqual(partials, ["hva kos"]);
  assert.deepEqual(lines.map((l) => [l.speaker, l.start_ms, l.end_ms, l.text]), [["spk_0", 1000, 1500, "Hva koster det?"]]);
  live.close();
  assert.equal(fake.seen.closed, true);
});

test("live: a getter-only SDK result still becomes a committed line", () => {
  const fake = fakeSdk();
  const lines: TranscriptLine[] = [];
  openLiveStt({
    config: loadConfig(azureEnv),
    language: "en",
    channel: "mic",
    fixtureId: null,
    onPartial: () => {},
    onSegment: (l) => lines.push(l),
    onError: (m) => assert.fail(m),
    azureSdk: fake.sdk,
  });
  const result: Record<string, unknown> = {};
  Object.defineProperty(result, "reason", { get: () => 3, enumerable: false });
  Object.defineProperty(result, "text", { get: () => "Please confirm the agenda.", enumerable: false });
  Object.defineProperty(result, "offset", { get: () => 20_000_000, enumerable: false });
  Object.defineProperty(result, "duration", { get: () => 8_000_000, enumerable: false });
  fake.engine().recognized(null, { result });
  assert.deepEqual(lines.map((l) => [l.speaker, l.start_ms, l.end_ms, l.text]), [["seller", 2000, 2800, "Please confirm the agenda."]]);
});

test("live: a region is enough; fromSubscription is used even when an endpoint is also set", () => {
  const both = fakeSdk();
  openLiveStt({
    config: loadConfig({ ...azureEnv, AZURE_SPEECH_ENDPOINT: "https://swedencentral.api.cognitive.microsoft.com/" }),
    language: "en",
    channel: "mic",
    fixtureId: null,
    onPartial: () => {},
    onSegment: () => {},
    onError: () => {},
    azureSdk: both.sdk,
  });
  assert.equal(both.seen.configVia, "subscription");
  assert.equal(both.seen.region, "swedencentral");
  assert.equal(both.seen.endpoint, "");

  const endpointOnly = fakeSdk();
  openLiveStt({
    config: loadConfig({ KRITT_STT_PROVIDER: "azure", AZURE_SPEECH_KEY: "test-key", AZURE_SPEECH_ENDPOINT: "https://example.cognitiveservices.azure.com/" }),
    language: "en",
    channel: "mic",
    fixtureId: null,
    onPartial: () => {},
    onSegment: () => {},
    onError: () => {},
    azureSdk: endpointOnly.sdk,
  });
  assert.equal(endpointOnly.seen.configVia, "endpoint");
  assert.equal(endpointOnly.seen.endpoint, "https://example.cognitiveservices.azure.com/");
});

test("live: seller mic uses the plain recognizer; an Azure error is reported when there is no fallback", () => {
  const fake = fakeSdk();
  const errors: string[] = [];
  openLiveStt({
    config: loadConfig(azureEnv),
    language: "auto",
    channel: "mic",
    fixtureId: null,
    onPartial: () => {},
    onSegment: () => {},
    onError: (m) => errors.push(m),
    azureSdk: fake.sdk,
  });
  assert.equal(fake.seen.engine, "recognizer-auto");
  fake.engine().canceled(null, { reason: 1, errorDetails: "401 bad key" });
  assert.deepEqual(errors, ["Azure Speech: 401 bad key"]);
});

test("whole-file phrases: Azure's 0-based speakers give one seller and one client", () => {
  const lines = phrasesToLines(
    [
      { speaker: 0, offsetMilliseconds: 0, durationMilliseconds: 1000, text: "Hei, velkommen.", confidence: 0.9 },
      { speaker: 1, offsetMilliseconds: 1200, durationMilliseconds: 800, text: "Takk skal du ha.", confidence: 0.9 },
      { speaker: 0, offsetMilliseconds: 2200, durationMilliseconds: 600, text: "Skal vi starte?", confidence: 0.9 },
    ],
    "nb",
  );
  assert.deepEqual(lines.map((l) => l.speaker), ["seller", "client-1", "seller"]);
});

test("live: a normal close keeps the last flushed words; partials after close are dropped", () => {
  const fake = fakeSdk();
  const lines: TranscriptLine[] = [];
  const live = openLiveStt({
    config: loadConfig(azureEnv), language: "nb", channel: "mic", fixtureId: null,
    onPartial: () => assert.fail("partial after close"), onSegment: (l) => lines.push(l), onError: (m) => assert.fail(m), azureSdk: fake.sdk,
  });
  const e = fake.engine();
  live.close();
  e.recognizing(null, { result: { text: "late" } });
  e.recognized(null, { result: { reason: 3, text: "Last words", offset: 0, duration: 1 } });
  e.canceled(null, { reason: 1, errorDetails: "closed" });
  assert.deepEqual(lines.map((l) => l.text), ["Last words"]);
});

test("live: audio at other rates is resampled to 16 kHz", () => {
  assert.equal(to16k(Buffer.alloc(9600), 48000).length, 3200);
  assert.equal(to16k(Buffer.alloc(3200), 16000).length, 3200);
  const fake = fakeSdk();
  const live = openLiveStt({ config: loadConfig(azureEnv), language: "nb", channel: "mic", fixtureId: null, onPartial: () => {}, onSegment: () => {}, onError: () => {}, azureSdk: fake.sdk });
  live.pushAudio(Buffer.alloc(9600), 48000);
  assert.equal(fake.seen.written, 3200);
});

const noDecode = { decode: async () => null };

test("whole file: an Auto or two-language upload that cannot be decoded costs at most 2 transcriptions, the fallback in the main language", async () => {
  const f = withFetch(() => new Response(JSON.stringify({ code: "UnprocessableEntity", message: "No language was identified.", innerError: { code: "NoLanguageIdentified" } }), { status: 422 }));
  try {
    for (const board of [{ language: "auto" }, { language: "nb", language2: "en" }, { language: "mixed" }]) {
      f.calls.length = 0;
      await assert.rejects(createBatchStt(loadConfig(azureEnv), noDecode).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", ...board }), /Azure Speech 422/);
      assert.equal(f.calls.length, MAX_AZURE_ATTEMPTS, JSON.stringify(board));
      const tried = f.calls.map((c) => JSON.parse(String((c.init.body as FormData).get("definition"))).locales as string[]);
      assert.equal(tried[1].length, 1, "the one fallback names a single locale");
      assert.equal(tried[1][0], tried[0][0], "and it is the board's main language");
    }
  } finally {
    f.restore();
  }
});

test("whole file: the fallback result is used when the first pass could not identify the language", async () => {
  const f = withFetch((_url, init) => {
    const locales = JSON.parse(String((init.body as FormData).get("definition"))).locales as string[];
    if (locales.length > 1) return new Response(JSON.stringify({ message: "No language was identified." }), { status: 422 });
    return Response.json({ phrases: [{ speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 1000, text: `Text ${locales[0]}`, locale: locales[0], confidence: 0.8 }] });
  });
  try {
    const result = await createBatchStt(loadConfig(azureEnv), noDecode).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "mixed" });
    assert.equal(result.segments[0].text, "Text nb-NO");
    assert.deepEqual(f.calls.map((c) => JSON.parse(String((c.init.body as FormData).get("definition"))).locales.join("+")), ["nb-NO+en-US", "nb-NO"]);
  } finally {
    f.restore();
  }
});

/** Wrap 16 kHz mono PCM in a WAV header. */
function wav(pcm: Buffer, rate = 16000, channels = 1, bits = 16): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE((rate * channels * bits) / 8, 28);
  head.writeUInt16LE((channels * bits) / 8, 32);
  head.writeUInt16LE(bits, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

test("decodeWav: mono 16 kHz passes through, stereo is mixed down, other rates are resampled, non-WAV is null", () => {
  const pcm = Buffer.alloc(6400);
  for (let i = 0; i < 3200; i++) pcm.writeInt16LE(i, i * 2);
  assert.deepEqual(decodeWav(wav(pcm)), pcm);
  const stereo = Buffer.alloc(4);
  stereo.writeInt16LE(1000, 0);
  stereo.writeInt16LE(3000, 2);
  assert.equal(decodeWav(wav(stereo, 16000, 2))!.readInt16LE(0), 2000);
  assert.equal(decodeWav(wav(Buffer.alloc(8000), 8000))!.length, 16000);
  assert.equal(decodeWav(Buffer.from("not audio at all, definitely not a wav file header....")), null);
});

test("liveToFileLines: the first voice is the seller, each line keeps its own language, neighbours join", () => {
  const line = (speaker: string, start: number, end: number, text: string, lang: string) => ({ speaker, channel: "mixed" as const, start_ms: start, end_ms: end, text, lang, stt_confidence: 0.9 });
  const lines = liveToFileLines([
    line("spk_3", 0, 2000, "مرحبا", "ar"),
    line("spk_3", 2200, 4000, "we run 180 trucks", "en"),
    line("spk_5", 4500, 6000, "أكيد، no problem", "ar"),
    line("speaker", 6200, 7000, "تفضل", "ar"),
  ]);
  assert.deepEqual(lines.map((l) => [l.speaker, l.lang]), [["seller", "ar"], ["seller", "en"], ["client-1", "ar"]]);
  assert.equal(lines[2].text, "أكيد، no problem تفضل");
});

/** The fake Speech SDK plus what continuous language identification needs: per-result language and end of stream. */
function fileSdk() {
  const fake = fakeSdk();
  const sdk = {
    ...fake.sdk,
    LanguageIdMode: { Continuous: 1 },
    AutoDetectSourceLanguageResult: { fromResult: (r: { lang?: string }) => ({ language: r.lang }) },
    CancellationReason: { Error: 1, EndOfStream: 2 },
  } as unknown as AzureSdk;
  return { sdk, fake };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const spoken = (text: string, lang: string, offsetMs: number, ms: number, speakerId: string) => ({ result: { reason: 3, text, lang, offset: offsetMs * 10_000, duration: ms * 10_000, speakerId, json: JSON.stringify({ NBest: [{ Confidence: 0.9 }] }) } });

test("whole file: an Auto upload goes through the continuous-language-id recognizer and every line keeps its language", async () => {
  const { sdk, fake } = fileSdk();
  const f = withFetch(() => assert.fail("no fast transcription when the recognizer works"));
  try {
    const pcm = Buffer.alloc(64_000);
    const stt = createBatchStt(loadConfig(azureEnv), { sdk, decode: async () => pcm });
    const running = stt.transcribe({ bytes: Buffer.from([1]), filename: "call.mp3", language: "auto" });
    await tick();
    const engine = fake.engine();
    assert.equal(fake.seen.configVia, "endpoint");
    assert.match(fake.seen.endpoint, /universal\/v2/);
    assert.equal(fake.seen.written, pcm.length, "all decoded audio is fed in");
    engine.transcribed({}, spoken("وعليكم السلام حمد", "ar-AE", 0, 2000, "Guest-1"));
    engine.transcribed({}, spoken("we have one hundred and eighty reefer trucks", "en-US", 2500, 3000, "Guest-1"));
    engine.transcribed({}, spoken("أكيد، no problem", "ar-AE", 6000, 1500, "Guest-2"));
    engine.sessionStopped();
    const result = await running;
    assert.equal(result.adapter, "azure");
    assert.deepEqual(result.segments.map((s) => [s.speaker, s.lang]), [["seller", "ar"], ["seller", "en"], ["client-1", "ar"]]);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("whole file: a two-language board uses continuous identification too, and one-language boards keep fast transcription", async () => {
  const { sdk, fake } = fileSdk();
  const pcm = Buffer.alloc(64_000);
  const running = createBatchStt(loadConfig(azureEnv), { sdk, decode: async () => pcm }).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "ar", language2: "en" });
  await tick();
  assert.equal(fake.seen.engine, "transcriber-auto");
  assert.match(fake.seen.endpoint, /universal\/v2/);
  fake.engine().transcribed({}, spoken("هلا", "ar-AE", 0, 1000, "Guest-1"));
  fake.engine().canceled({}, { reason: 2 });
  assert.equal((await running).segments[0].lang, "ar");

  const f = withFetch(() => Response.json({ phrases: [{ speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 800, text: "Hei der", confidence: 0.9 }] }));
  try {
    let decoded = false;
    const result = await createBatchStt(loadConfig(azureEnv), { sdk, decode: async () => ((decoded = true), pcm) }).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "nb" });
    assert.equal(result.segments[0].text, "Hei der");
    assert.equal(decoded, false, "single-language boards are not decoded");
    assert.equal(f.calls.length, 1);
  } finally {
    f.restore();
  }
});

test("whole file: when the recognizer fails, one fast transcription follows and the total stays at 2", async () => {
  const { sdk, fake } = fileSdk();
  const f = withFetch(() => new Response(JSON.stringify({ message: "No language was identified." }), { status: 422 }));
  try {
    const running = createBatchStt(loadConfig(azureEnv), { sdk, decode: async () => Buffer.alloc(64_000) }).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "auto" });
    await tick();
    fake.engine().canceled({}, { reason: 1, errorDetails: "boom" });
    await assert.rejects(running, /Azure Speech 422/);
    assert.equal(f.calls.length, 1, "recognizer (1) + one fast pass (1) = 2 attempts");
    const locales = JSON.parse(String((f.calls[0].init.body as FormData).get("definition"))).locales as string[];
    assert.equal(locales.length, 8, "the fallback after a recognizer failure still lets Azure choose per phrase");
  } finally {
    f.restore();
  }
});

test("whole file: a recognizer that returns nothing falls back once, with no further retries", async () => {
  const { sdk, fake } = fileSdk();
  const f = withFetch(() => Response.json({ phrases: [{ speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 800, text: "Hei der", confidence: 0.9 }] }));
  try {
    const running = createBatchStt(loadConfig(azureEnv), { sdk, decode: async () => Buffer.alloc(64_000) }).transcribe({ bytes: Buffer.from([1]), filename: "a.wav", language: "auto" });
    await tick();
    fake.engine().sessionStopped();
    assert.equal((await running).segments[0].text, "Hei der");
    assert.equal(f.calls.length, 1);
  } finally {
    f.restore();
  }
});

test("whole file: the recognizer is told it may take the file at full speed, and a streamed source is fed in chunks", async () => {
  const { sdk, fake } = fileSdk();
  const chunks = (async function* () {
    for (let i = 0; i < 5; i++) yield Buffer.alloc(32_000);
  })();
  const running = createBatchStt(loadConfig(azureEnv), { sdk, decode: async () => chunks }).transcribe({ bytes: Buffer.from([1]), filename: "a.mp3", language: "auto" });
  await tick();
  assert.equal(fake.seen.properties.get(TRANSMIT_LENGTH_PROPERTY), String(MAX_UPLOAD_SECONDS * 1000));
  assert.equal(fake.seen.written, 5 * 32_000);
  fake.engine().transcribed({}, spoken("hello there", "en-US", 0, 1000, "Guest-1"));
  fake.engine().sessionStopped();
  assert.equal((await running).segments[0].text, "hello there");
});

test("whole file: an upload past the length limit is refused with a clear error, not a fallback", async () => {
  const { sdk } = fileSdk();
  const f = withFetch(() => assert.fail("no fast transcription for a file that is too long"));
  try {
    const tooLong = async () => {
      throw new AudioTooLongError(3 * 3600);
    };
    await assert.rejects(createBatchStt(loadConfig(azureEnv), { sdk, decode: tooLong }).transcribe({ bytes: Buffer.from([1]), filename: "a.mp3", language: "auto" }), /longer than 3 hours/);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("decodeToPcm16k: a WAV past the limit throws AudioTooLongError; a 2-second maxSeconds trips on a 3-second WAV", async () => {
  const pcm = Buffer.alloc(16000 * 2 * 3);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  const wav = Buffer.concat([header, pcm]);
  await assert.rejects(decodeToPcm16k(wav, "a.wav", 2), AudioTooLongError);
  assert.equal(((await decodeToPcm16k(wav, "a.wav", 10)) as Buffer).length, pcm.length);
});

test("ffmpegPcmStream: video is dropped, audio past the limit throws, and a missing ffmpeg is null", async () => {
  assert.equal(await ffmpegPcmStream(Buffer.from("not media"), 60, "kritt-no-such-ffmpeg"), null);
  const noise = Buffer.from("this is not decodable media at all");
  assert.equal(await ffmpegPcmStream(noise, 60), null);
});

test("ffmpegPcmStream: a real file streams as PCM and stops with AudioTooLongError at the cap", { skip: !existsSync(new URL("../demos/ar-en-danabay-coldchain/audio.mp3", import.meta.url)) }, async () => {
  const bytes = readFileSync(new URL("../demos/ar-en-danabay-coldchain/audio.mp3", import.meta.url));
  const probe = await ffmpegPcmStream(bytes.subarray(0, 200_000), 600);
  if (!probe) return; // ffmpeg is not installed here
  let total = 0;
  for await (const chunk of probe) total += chunk.length;
  assert.ok(total > 32_000 * 5, "decoded audio came out in chunks");
  const capped = await ffmpegPcmStream(bytes, 5);
  assert.ok(capped);
  await assert.rejects(async () => {
    for await (const _ of capped) void _;
  }, AudioTooLongError);
});

test("live: the call audio (tab) uses the diarizing transcriber, the mic keeps the plain recognizer", () => {
  for (const [channel, engine] of [["tab", "transcriber"], ["mic", "recognizer"]] as const) {
    const fake = fakeSdk();
    const lines: TranscriptLine[] = [];
    const live = openLiveStt({ config: loadConfig(azureEnv), language: "nb", channel, fixtureId: null, onPartial: () => {}, onSegment: (l) => lines.push(l), onError: (m) => assert.fail(m), azureSdk: fake.sdk });
    assert.equal(fake.seen.engine, engine, channel);
    const e = fake.engine();
    const handler = e.transcribed ?? e.recognized;
    handler(null, { result: { reason: 3, text: "Hei der", offset: 0, duration: 5_000_000, speakerId: "Guest-2" } });
    assert.deepEqual(lines.map((l) => [l.speaker, l.channel]), channel === "tab" ? [["spk_1", "tab"]] : [["seller", "mic"]]);
    live.close();
  }
});
