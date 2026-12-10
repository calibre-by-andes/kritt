// Re-voice the live-screen demos into demos/<id>/audio.mp3. The files already in the repo were made with
// ElevenLabs eleven_multilingual_v2. This builds them again. It never prints a key.
//
//   ELEVENLABS_API_KEY=… npx tsx scripts/voice-demos.ts
//   AZURE_SPEECH_KEY=… AZURE_SPEECH_REGION=… npx tsx scripts/voice-demos.ts
//
// ElevenLabs is used when its key is set. Each speaker's voice id is meta.json → voices.<id>.eleven_voice_id.
// Azure is the fallback, and only for a speaker that still has azure_voice. Lines are placed at the script's
// own timestamps, so the timeline stays in sync. With no key, this exits without writing audio.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { parseFixture } from "../src/fixtures.ts";
import { LIVE_DEMO_IDS } from "./live-demo-scenes.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "demos");
const RATE = 16000;

function scrub(message: string, secret: string): string {
  return secret ? message.split(secret).join("[redacted]") : message;
}

function speak(text: string, voice: string, key: string, region: string): Promise<Buffer> {
  const config = sdk.SpeechConfig.fromSubscription(key, region);
  config.speechSynthesisVoiceName = voice;
  config.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm;
  const synth = new sdk.SpeechSynthesizer(config, null);
  return new Promise((resolve, reject) => {
    synth.speakTextAsync(
      text,
      (result) => {
        synth.close();
        if (result.reason !== sdk.ResultReason.SynthesizingAudioCompleted) {
          reject(new Error(scrub(result.errorDetails || "synthesis failed", key)));
          return;
        }
        resolve(Buffer.from(result.audioData));
      },
      (err) => {
        synth.close();
        reject(new Error(scrub(String(err), key)));
      },
    );
  });
}

function wavHeader(pcm: Buffer): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

function place(pcm: Buffer, clip: Buffer, startMs: number) {
  const start = Math.max(0, Math.round((startMs / 1000) * RATE));
  for (let i = 0; i + 1 < clip.length; i += 2) {
    const at = (start + i / 2) * 2;
    if (at + 1 >= pcm.length) break;
    const mixed = pcm.readInt16LE(at) + clip.readInt16LE(i);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, mixed)), at);
  }
}

type VoiceMeta = { eleven_voice_id?: string; eleven_voice?: string; azure_voice?: string };
const MODEL = "eleven_multilingual_v2";

/** Raw 16 kHz mono PCM from ElevenLabs. The key is sent as a header and is never written into an error. */
async function speakEleven(text: string, voiceId: string, key: string): Promise<Buffer> {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_16000`, {
    method: "POST",
    headers: { "xi-api-key": key, accept: "audio/pcm", "content-type": "application/json" },
    body: JSON.stringify({ text, model_id: MODEL }),
  });
  if (!res.ok) throw new Error(scrub(`ElevenLabs HTTP ${res.status}: ${await res.text()}`, key).slice(0, 240));
  return Buffer.from(await res.arrayBuffer());
}

async function voiceOne(id: string, clipFor: (speaker: string, text: string) => Promise<{ label: string; pcm: Buffer }>) {
  const dir = path.join(ROOT, id);
  const timeline = JSON.parse(readFileSync(path.join(dir, "timeline.json"), "utf8")) as { duration_ms: number };
  const script = parseFixture(readFileSync(path.join(dir, "script.txt"), "utf8"));
  const samples = Math.ceil((timeline.duration_ms / 1000) * RATE) + RATE;
  const pcm = Buffer.alloc(samples * 2);
  for (const line of script.lines) {
    const clip = await clipFor(line.speaker, line.text);
    console.error(`${id}: ${line.speaker} (${clip.label}) at ${line.start_ms} ms`);
    place(pcm, clip.pcm, line.start_ms);
  }
  const wavPath = path.join(tmpdir(), `kritt-${id}.wav`);
  const mp3Path = path.join(dir, "audio.mp3");
  writeFileSync(wavPath, wavHeader(pcm));
  const ff = spawnSync("ffmpeg", ["-y", "-i", wavPath, "-codec:a", "libmp3lame", "-b:a", "128k", mp3Path], { encoding: "utf8" });
  rmSync(wavPath, { force: true });
  if (ff.error || ff.status !== 0) {
    rmSync(mp3Path, { force: true });
    throw new Error(`${id}: ffmpeg failed (${ff.error ? ff.error.message : `exit ${ff.status}`}). audio.mp3 was not written.`);
  }
  console.error(`${id}: wrote audio.mp3`);
}

function voicesOf(id: string): Record<string, VoiceMeta> {
  const meta = JSON.parse(readFileSync(path.join(ROOT, id, "meta.json"), "utf8")) as { voices?: Record<string, VoiceMeta> };
  return meta.voices ?? {};
}

async function main() {
  const azureKey = (process.env.AZURE_SPEECH_KEY || "").trim();
  const region = (process.env.AZURE_SPEECH_REGION || "").trim();
  const eleven = (process.env.ELEVENLABS_API_KEY || "").trim();
  if (!azureKey && !eleven) {
    console.error("No AZURE_SPEECH_KEY or ELEVENLABS_API_KEY in the environment. Nothing was synthesized.");
    return;
  }
  if (!existsSync(path.join(ROOT, LIVE_DEMO_IDS[0], "script.txt"))) throw new Error("Demo scripts are missing. Run: npx tsx scripts/build-live-demos.ts");
  mkdirSync(ROOT, { recursive: true });
  if (eleven) {
    console.error(`Re-voicing with ElevenLabs ${MODEL}.`);
    for (const id of LIVE_DEMO_IDS) {
      const voices = voicesOf(id);
      await voiceOne(id, async (speaker, text) => {
        const voiceId = voices[speaker]?.eleven_voice_id;
        if (!voiceId) throw new Error(`${id}: no eleven_voice_id for ${speaker}`);
        return { label: voices[speaker]?.eleven_voice || voiceId, pcm: await speakEleven(text, voiceId, eleven) };
      });
    }
    return;
  }
  if (!region) throw new Error("AZURE_SPEECH_REGION is required with AZURE_SPEECH_KEY. Nothing was synthesized.");
  console.error("Re-voicing with Azure. The shipped demos use ElevenLabs; this path needs azure_voice on each speaker.");
  for (const id of LIVE_DEMO_IDS) {
    const voices = voicesOf(id);
    await voiceOne(id, async (speaker, text) => {
      const voice = voices[speaker]?.azure_voice;
      if (!voice) throw new Error(`${id}: no azure_voice for ${speaker}`);
      return { label: voice, pcm: await speak(text, voice, azureKey, region) };
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const secrets = [(process.env.AZURE_SPEECH_KEY || "").trim(), (process.env.ELEVENLABS_API_KEY || "").trim()].filter(Boolean);
    const message = error instanceof Error ? error.message : String(error);
    console.error(secrets.reduce((text, secret) => scrub(text, secret), message));
    process.exit(1);
  });
}
