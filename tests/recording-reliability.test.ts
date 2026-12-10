// Recording reliability, the parts that need no browser: the outbox (sequence numbers, order, the buffer cap, gaps), the reconnect timing,
// the wake lock, the status line, and the server's resume rules (owner, grace window, idempotent chunks, frame format).
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BUFFER_CAP_BYTES, BUFFER_CAP_MS, BYTES_PER_MS, clockText, createOutbox, durationText, frameBytes, GAP_MIN_MS } from "../web/capture-outbox.js";
import { gapReasonKey, statusOf, statusText } from "../web/capture-status.js";
import { backoffDelay, BACKOFF, createReconnector, GIVE_UP_MS, isPermanentClose, shouldGiveUp } from "../web/reconnect.js";
import { createWakeLock } from "../web/wake-lock.js";
import { GAP_MAX_MS, cleanRange } from "../src/gap-store.ts";
import { ACK_EVERY, buildFrame, createLiveResume, parseFrame, RESUME_GRACE_MS } from "../src/live-resume.ts";
import { LANG_CODES } from "../src/i18n.ts";
import { REC_UI } from "../src/i18n-ui.ts";

/** The page fills {name} the way web/i18n.js does. */
const fill = (tpl: string, vars: Record<string, unknown>) => tpl.replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));
const REC_RAW = REC_UI;

/** 85 ms of silence at 16 kHz, the chunk the microphone path sends. */
const CHUNK_MS = 85;
const chunk = (ms = CHUNK_MS) => new Uint8Array(Math.round(ms * BYTES_PER_MS));
/** Push `n` back-to-back chunks on a channel, as if the microphone ran with no hole. Returns the end of the last one. */
function run(outbox: ReturnType<typeof createOutbox>, channel: "mic" | "tab" | "mixed", n: number, from = 0) {
  let end = from;
  for (let i = 0; i < n; i += 1) {
    end += CHUNK_MS;
    outbox.push(channel, chunk(), end);
  }
  return end;
}
const sentFrames = (outbox: ReturnType<typeof createOutbox>) => {
  const frames: Uint8Array[] = [];
  const gaps: { startMs: number; endMs: number; reason: string }[] = [];
  outbox.flush((f) => { frames.push(f); }, (g) => { gaps.push({ startMs: g.startMs, endMs: g.endMs, reason: g.reason }); });
  return { frames, gaps };
};
const seqOf = (f: Uint8Array) => new DataView(f.buffer, f.byteOffset).getUint32(1);
const offsetOf = (f: Uint8Array) => new DataView(f.buffer, f.byteOffset).getUint32(5);

// ---------- the outbox ----------

test("the buffer cap is five minutes per channel and says so in bytes", () => {
  assert.equal(BUFFER_CAP_MS, 5 * 60 * 1000);
  assert.equal(BYTES_PER_MS, 32);
  assert.equal(BUFFER_CAP_BYTES, 9_600_000);
});

test("chunks leave in order with consecutive sequence numbers and their place on the clock", () => {
  const o = createOutbox();
  run(o, "mic", 5);
  const { frames } = sentFrames(o);
  assert.deepEqual(frames.map(seqOf), [1, 2, 3, 4, 5]);
  assert.deepEqual(frames.map(offsetOf), [0, 85, 170, 255, 340]);
});

test("the browser's frame is byte for byte the frame the server reads", () => {
  const pcm = Uint8Array.from({ length: 64 }, (_, i) => i);
  for (const channel of ["mic", "tab", "mixed"] as const) {
    const web = frameBytes(channel, 70_000, 123_456, pcm);
    const parsed = parseFrame(Buffer.from(web));
    assert.ok(parsed && parsed.framed);
    assert.equal(parsed.channel, channel);
    if (parsed.framed) {
      assert.equal(parsed.seq, 70_000);
      assert.equal(parsed.offsetMs, 123_456);
    }
    assert.deepEqual([...parsed!.pcm], [...pcm]);
    assert.deepEqual([...web], [...buildFrame(channel, 70_000, 123_456, Buffer.from(pcm))]);
  }
});

test("a drop buffers everything; after the reconnect the unacknowledged chunks go again in order, none twice once acked", () => {
  const o = createOutbox();
  run(o, "mic", 10);
  const first = sentFrames(o);
  assert.equal(first.frames.length, 10);
  // The server acknowledged 1..8 before the link died; 9 and 10 were in flight.
  o.ack("mic", 8);
  run(o, "mic", 6, 10 * CHUNK_MS);
  // New socket: the server says it holds up to 10 (the in-flight two did arrive).
  o.rewind();
  o.ackAll({ mic: 10 });
  const resent = sentFrames(o);
  assert.deepEqual(resent.frames.map(seqOf), [11, 12, 13, 14, 15, 16], "only what the server lacks, in order");
  assert.deepEqual(resent.frames.map(offsetOf), [850, 935, 1020, 1105, 1190, 1275], "correct timestamps after the gap in delivery");
});

test("a server that forgot everything (restart) gets the whole buffer again, still in order and still numbered", () => {
  const o = createOutbox();
  run(o, "mic", 4);
  sentFrames(o);
  o.rewind();
  o.ackAll({});
  assert.deepEqual(sentFrames(o).frames.map(seqOf), [1, 2, 3, 4]);
});

test("the server drops a repeated sequence number, so a resend never duplicates a segment", () => {
  const resume = createLiveResume();
  assert.equal(resume.attach("s1", "u1", () => {}).ok, true);
  const verdicts = [1, 2, 3, 2, 3, 4, 1].map((seq) => resume.accept("s1", "mic", seq));
  assert.deepEqual(verdicts, ["new", "new", "new", "duplicate", "duplicate", "new", "duplicate"]);
  assert.equal(resume.accept("s1", "tab", 1), "new", "channels count separately");
  assert.equal(resume.acked("s1", "mic"), 4);
});

test("past the cap the oldest audio goes, the newest stays, and the dropped stretch is one buffer gap", () => {
  const o = createOutbox({ capBytes: 10 * 85 * BYTES_PER_MS }); // ten chunks fit
  run(o, "mic", 25);
  const { frames, gaps } = sentFrames(o);
  assert.equal(frames.length, 10, "the cap holds");
  assert.deepEqual(frames.map(seqOf), [16, 17, 18, 19, 20, 21, 22, 23, 24, 25], "the newest ten");
  assert.equal(offsetOf(frames[0]), 15 * CHUNK_MS, "their clock positions are untouched");
  assert.deepEqual(gaps, [{ startMs: 0, endMs: 15 * CHUNK_MS, reason: "buffer" }], "one gap covers exactly what was dropped");
  assert.ok(o.held("mic").bytes <= 10 * 85 * BYTES_PER_MS);
});

test("with the real cap, five minutes of silence fit and the next chunk pushes the first out", () => {
  const o = createOutbox();
  const chunks = Math.floor(BUFFER_CAP_BYTES / (CHUNK_MS * BYTES_PER_MS));
  run(o, "mic", chunks);
  assert.equal(o.pendingGaps().length, 0, "five minutes fits");
  run(o, "mic", 20, chunks * CHUNK_MS);
  assert.ok(o.held("mic").bytes <= BUFFER_CAP_BYTES);
  assert.equal(o.pendingGaps().length, 1);
  assert.equal(o.pendingGaps()[0].reason, "buffer");
});

test("each channel has its own cap and its own sequence", () => {
  const o = createOutbox({ capBytes: 4 * 85 * BYTES_PER_MS });
  run(o, "mic", 10);
  run(o, "tab", 3);
  const { frames } = sentFrames(o);
  const tab = frames.filter((f) => (f[0] & 0x7f) === 1);
  assert.deepEqual(tab.map(seqOf), [1, 2, 3], "the call channel lost nothing");
  assert.equal(frames.filter((f) => (f[0] & 0x7f) === 0).length, 4);
});

test("time the microphone gave nothing is a gap, with the reason that was set; jitter is not", () => {
  const o = createOutbox();
  let end = run(o, "mic", 4);
  o.push("mic", chunk(), end + CHUNK_MS + GAP_MIN_MS - 10); // a late callback, under a second: no gap
  assert.equal(o.pendingGaps().length, 0);
  end = end + CHUNK_MS + GAP_MIN_MS - 10;
  o.setReason("hidden");
  // The screen locked: no callbacks for 90 seconds.
  o.push("mic", chunk(), end + 90_000);
  const [g] = o.pendingGaps();
  assert.equal(g.reason, "hidden");
  assert.ok(g.endMs - g.startMs > 89_000 && g.endMs - g.startMs < 91_000);
  assert.deepEqual(o.takeEvents().map((e) => e.reason), ["hidden"]);
  // The reason was used up: a later hole is "phone" again.
  o.push("mic", chunk(), end + 90_000 + 5_000);
  assert.equal(o.pendingGaps().at(-1)!.reason, "phone");
});

test("audio that arrives late in a burst never overlaps the chunk before it", () => {
  const o = createOutbox();
  o.push("mic", chunk(), 85);
  o.push("mic", chunk(), 90); // wall clock says it ended long before the previous one finished
  const { frames } = sentFrames(o);
  assert.deepEqual(frames.map(offsetOf), [0, 85]);
});

test("a microphone that never comes back leaves a gap up to the moment the recording ends", () => {
  const o = createOutbox();
  const end = run(o, "mic", 3);
  o.setReason("mic");
  o.finish(end + 45_000);
  assert.deepEqual(o.pendingGaps().map((g) => [g.startMs, g.endMs, g.reason]), [[end, end + 45_000, "mic"]]);
});

test("gaps are sent once, resent after a new socket until acknowledged, and merge when they touch", () => {
  const o = createOutbox({ capBytes: 2 * 85 * BYTES_PER_MS });
  run(o, "mic", 6);
  assert.equal(o.pendingGaps().length, 1, "successive drops grow one gap");
  assert.equal(sentFrames(o).gaps.length, 1);
  assert.equal(sentFrames(o).gaps.length, 0, "not sent twice on the same socket");
  o.rewind();
  const again = sentFrames(o).gaps;
  assert.equal(again.length, 1);
  o.ackGap(again[0].startMs, again[0].endMs);
  o.rewind();
  assert.equal(sentFrames(o).gaps.length, 0);
});

test("a socket that cannot take more stops the flush where it is", () => {
  const o = createOutbox();
  run(o, "mic", 4);
  let taken = 0;
  assert.equal(o.flush(() => (++taken <= 2 ? true : false), () => true), false);
  assert.equal(taken, 3);
  assert.deepEqual(sentFrames(o).frames.map(seqOf), [3, 4], "the rest waits for the next flush");
});

test("time words", () => {
  assert.equal(durationText(45_000), "45 s");
  assert.equal(durationText(120_000), "2 min");
  assert.equal(durationText(83_000), "1 min 23 s");
  assert.equal(clockText(754_000), "12:34");
});

// ---------- reconnect timing ----------

test("backoff doubles from half a second to a fifteen second ceiling, and jitter keeps each wait between half and all of the step", () => {
  assert.equal(backoffDelay(0, () => 1), 500);
  assert.equal(backoffDelay(1, () => 1), 1000);
  assert.equal(backoffDelay(4, () => 1), 8000);
  assert.equal(backoffDelay(5, () => 1), BACKOFF.maxMs);
  assert.equal(backoffDelay(30, () => 1), BACKOFF.maxMs);
  assert.equal(backoffDelay(3, () => 0), 2000, "lowest jitter is half of 4 s");
  for (let a = 0; a < 12; a += 1) for (const r of [0, 0.3, 0.99]) {
    const step = Math.min(BACKOFF.maxMs, BACKOFF.baseMs * 2 ** a);
    const d = backoffDelay(a, () => r);
    assert.ok(d >= step * 0.5 - 1 && d <= step, `attempt ${a} r ${r}: ${d}`);
  }
  assert.notEqual(backoffDelay(6, () => 0.1), backoffDelay(6, () => 0.9), "two phones do not retry together");
});

test("the browser gives up after five minutes, and that is inside the server's grace window", () => {
  assert.equal(GIVE_UP_MS, 5 * 60 * 1000);
  assert.equal(shouldGiveUp(1000, 1000 + GIVE_UP_MS - 1), false);
  assert.equal(shouldGiveUp(1000, 1000 + GIVE_UP_MS), true);
  assert.ok(RESUME_GRACE_MS > GIVE_UP_MS, "the server never finalizes while the browser is still trying");
  assert.ok(RESUME_GRACE_MS >= GIVE_UP_MS + 30_000);
});

test("the server's close codes that mean do not come back are permanent", () => {
  for (const code of [4401, 4403, 4404, 4409, 4410]) assert.equal(isPermanentClose(code), true);
  for (const code of [1000, 1001, 1006, 4000, 4408]) assert.equal(isPermanentClose(code), false);
});

function fakeTimers() {
  let t = 0;
  const jobs: { id: number; at: number; fn: () => void }[] = [];
  let next = 1;
  return {
    now: () => t,
    schedule: (fn: () => void, ms: number) => { jobs.push({ id: next, at: t + ms, fn }); return next++; },
    cancel: (id: unknown) => { const i = jobs.findIndex((j) => j.id === id); if (i >= 0) jobs.splice(i, 1); },
    advance: async (ms: number) => {
      const target = t + ms;
      for (;;) {
        jobs.sort((a, b) => a.at - b.at);
        const job = jobs[0];
        if (!job || job.at > target) break;
        jobs.shift();
        t = job.at;
        job.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      t = target;
    },
    pending: () => jobs.length,
  };
}

test("the reconnector retries with backoff until the socket opens, then stops", async () => {
  const clock = fakeTimers();
  const waits: (number | null)[] = [];
  let tries = 0;
  const r = createReconnector({ now: clock.now, schedule: clock.schedule, cancel: clock.cancel, rand: () => 1, connect: async () => ++tries >= 3, onWait: (at) => waits.push(at) });
  r.down();
  assert.equal(r.isDown, true);
  await clock.advance(500);
  assert.equal(tries, 1);
  await clock.advance(1000);
  assert.equal(tries, 2);
  await clock.advance(2000);
  assert.equal(tries, 3);
  assert.equal(r.isDown, false, "the third try opened");
  assert.equal(clock.pending(), 0);
  assert.equal(waits.find((w) => w !== null), 500, "the screen is told when the first try is");
});

test("the reconnector gives up exactly once, after the give-up time", async () => {
  const clock = fakeTimers();
  let gaveUp = 0;
  let tries = 0;
  const r = createReconnector({ now: clock.now, schedule: clock.schedule, cancel: clock.cancel, rand: () => 1, giveUpMs: 60_000, connect: async () => { tries += 1; return false; }, onGiveUp: () => { gaveUp += 1; } });
  r.down();
  await clock.advance(59_000);
  assert.equal(gaveUp, 0);
  await clock.advance(20_000);
  assert.equal(gaveUp, 1);
  await clock.advance(120_000);
  assert.equal(gaveUp, 1);
  assert.ok(tries >= 5);
  r.down();
  assert.equal(gaveUp, 1, "a dead reconnector stays dead");
});

test("online or a shown page retries at once instead of waiting out the backoff", async () => {
  const clock = fakeTimers();
  let tries = 0;
  const r = createReconnector({ now: clock.now, schedule: clock.schedule, cancel: clock.cancel, rand: () => 1, connect: async () => { tries += 1; return tries >= 2; } });
  r.down();
  await clock.advance(500);
  assert.equal(tries, 1);
  r.retryNow();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(tries, 2);
  assert.equal(r.isDown, false);
});

// ---------- the wake lock ----------

function fakeScreen(opts: { supported?: boolean; visible?: boolean } = {}) {
  const listeners: Record<string, (() => void)[]> = {};
  const doc = {
    visibilityState: opts.visible === false ? "hidden" : "visible",
    addEventListener: (t: string, fn: () => void) => { (listeners[t] ||= []).push(fn); },
    removeEventListener: (t: string, fn: () => void) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
  };
  const locks: { released: boolean; release: () => Promise<void>; addEventListener: (t: string, fn: () => void) => void; fire: () => void }[] = [];
  const nav = opts.supported === false ? {} : {
    wakeLock: {
      request: async (type: string) => {
        assert.equal(type, "screen");
        const rel: (() => void)[] = [];
        const lock = { released: false, release: async () => { lock.released = true; }, addEventListener: (_t: string, fn: () => void) => rel.push(fn), fire: () => { lock.released = true; rel.forEach((f) => f()); } };
        locks.push(lock);
        return lock;
      },
    },
  };
  return { nav, doc, locks, emit: (t: string) => (listeners[t] || []).forEach((f) => f()), listeners };
}

test("the wake lock is taken at the start, dropped by the browser when hidden, taken again when visible, and released at stop", async () => {
  const s = fakeScreen();
  const states: boolean[] = [];
  const wake = createWakeLock({ nav: s.nav, doc: s.doc, onChange: (h) => states.push(h) });
  assert.equal(wake.supported, true);
  await wake.start();
  assert.equal(wake.held, true);
  assert.equal(s.locks.length, 1);
  // The page is hidden: the browser releases the lock by itself.
  s.doc.visibilityState = "hidden";
  s.locks[0].fire();
  assert.equal(wake.held, false);
  s.emit("visibilitychange");
  await Promise.resolve();
  assert.equal(s.locks.length, 1, "no request while hidden");
  s.doc.visibilityState = "visible";
  s.emit("visibilitychange");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.locks.length, 2, "asked again when the page came back");
  assert.equal(wake.held, true);
  await wake.stop();
  assert.equal(s.locks[1].released, true);
  assert.equal(wake.held, false);
  assert.equal((s.listeners.visibilitychange || []).length, 0, "the listener is gone");
  s.emit("visibilitychange");
  assert.equal(s.locks.length, 2, "nothing is re-acquired after stop");
  assert.deepEqual(states, [true, false, true, false]);
});

test("where the browser has no wake lock the helper says so and does nothing", async () => {
  const s = fakeScreen({ supported: false });
  const wake = createWakeLock({ nav: s.nav, doc: s.doc });
  assert.equal(wake.supported, false);
  await wake.start();
  assert.equal(wake.held, false);
  await wake.stop();
});

test("a refused request leaves the lock not held and does not throw", async () => {
  const s = fakeScreen();
  (s.nav as { wakeLock: { request: () => Promise<never> } }).wakeLock.request = async () => { throw new Error("denied"); };
  const wake = createWakeLock({ nav: s.nav, doc: s.doc });
  await wake.start();
  assert.equal(wake.held, false);
});

// ---------- the status line ----------

test("the status line tells the truth: stopped, paused by the phone, reconnecting with seconds, or recording", () => {
  const base = { running: true, linkDown: false, retryAtMs: null, nowMs: 10_000, micPaused: false };
  assert.deepEqual(statusOf({ ...base, running: false }), { kind: "stopped", seconds: null });
  assert.deepEqual(statusOf(base), { kind: "recording", seconds: null });
  assert.deepEqual(statusOf({ ...base, linkDown: true, retryAtMs: 17_200 }), { kind: "reconnecting", seconds: 8 });
  assert.deepEqual(statusOf({ ...base, linkDown: true, retryAtMs: 9_000 }), { kind: "reconnecting", seconds: 0 });
  assert.equal(statusOf({ ...base, linkDown: true, retryAtMs: null }).seconds, null);
  assert.equal(statusOf({ ...base, micPaused: true, linkDown: true }).kind, "paused", "no audio is captured: that is said first");
  const w = REC_RAW.en;
  assert.equal(statusText({ kind: "reconnecting", seconds: 8 }, w, fill), "Reconnecting, next try in 8 s");
  assert.equal(statusText({ kind: "reconnecting", seconds: null }, w, fill), "Reconnecting now");
  assert.equal(statusText({ kind: "paused", seconds: null }, REC_RAW.nb, fill), "Satt på pause av telefonen");
  assert.equal(gapReasonKey("hidden"), "gapHidden");
  assert.equal(gapReasonKey("whatever"), "gapPhone");
});

test("every language has every recording word; English and Norwegian are written out", () => {
  const keys = Object.keys(REC_UI.en);
  for (const code of LANG_CODES) assert.deepEqual(Object.keys(REC_UI[code]).sort(), [...keys].sort(), code);
  for (const key of keys) assert.notEqual(REC_UI.nb[key as keyof typeof REC_UI.nb], REC_UI.en[key as keyof typeof REC_UI.en], `nb ${key} is translated`);
  assert.ok(!/—/.test(JSON.stringify(REC_UI)), "no em dashes in the words");
});

// ---------- the server's resume rules ----------

test("grace window: a dropped session can be resumed by its owner until the window ends, and then it is expired once", () => {
  let now = 1_000_000;
  const resume = createLiveResume({ graceMs: 6 * 60_000, now: () => now });
  const first = resume.attach("s1", "alice", () => {});
  assert.deepEqual(first, { ok: true, generation: first.ok ? first.generation : 0, acked: {}, resumed: false });
  resume.accept("s1", "mic", 5);
  assert.equal(resume.resumable("s1"), false, "connected, not dropped");
  resume.detach("s1", first.ok ? first.generation : 0, false);
  assert.equal(resume.resumable("s1"), true);
  now += 5 * 60_000;
  assert.deepEqual(resume.expired(), [], "nothing is finalized inside the window");
  const back = resume.attach("s1", "alice", () => {});
  assert.ok(back.ok && back.resumed && back.acked.mic === 5, "same session, and it knows what the server already has");
  assert.equal(resume.resumable("s1"), false);
  now += 60 * 60_000;
  assert.deepEqual(resume.expired(), [], "a connected session never expires");
  resume.detach("s1", back.ok ? back.generation : 0, false);
  now += 6 * 60_000 - 1;
  assert.deepEqual(resume.expired(), []);
  now += 1;
  assert.deepEqual(resume.expired(), [{ sessionId: "s1", owner: "alice" }], "finalized right after the window");
  assert.deepEqual(resume.expired(), [], "only once");
});

test("after the window the session cannot be resumed any more", () => {
  let now = 0;
  const resume = createLiveResume({ graceMs: 1000, now: () => now });
  const a = resume.attach("s1", "alice", () => {});
  resume.detach("s1", a.ok ? a.generation : 0, false);
  now = 1000;
  assert.deepEqual(resume.attach("s1", "alice", () => {}), { ok: false, reason: "expired" });
});

test("only the owner can resume: another user is refused, in the window and out of it", () => {
  let now = 0;
  const resume = createLiveResume({ graceMs: 1000, now: () => now });
  const a = resume.attach("s1", "alice", () => {});
  assert.deepEqual(resume.attach("s1", "mallory", () => {}), { ok: false, reason: "owner" }, "while connected");
  resume.detach("s1", a.ok ? a.generation : 0, false);
  assert.deepEqual(resume.attach("s1", "mallory", () => {}), { ok: false, reason: "owner" }, "while dropped");
  assert.equal(resume.attach("s1", "alice", () => {}).ok, true, "the owner is unaffected");
  assert.deepEqual(resume.pending(), []);
});

test("a clean stop leaves nothing to resume and nothing to finalize", () => {
  let now = 0;
  const resume = createLiveResume({ graceMs: 1000, now: () => now });
  const a = resume.attach("s1", "alice", () => {});
  resume.detach("s1", a.ok ? a.generation : 0, true);
  now = 10 * 60_000;
  assert.deepEqual(resume.expired(), []);
  assert.deepEqual(resume.pending(), []);
});

test("a newer socket replaces a half-open one, and the old socket's late close does not start the clock", () => {
  let now = 0;
  const resume = createLiveResume({ graceMs: 1000, now: () => now });
  let closed = 0;
  const old = resume.attach("s1", "alice", () => { closed += 1; });
  const fresh = resume.attach("s1", "alice", () => {});
  assert.equal(closed, 1, "the half-open socket was closed");
  resume.detach("s1", old.ok ? old.generation : 0, false); // its close event arrives late
  now = 5000;
  assert.deepEqual(resume.expired(), [], "the live session is not treated as dropped");
  assert.ok(fresh.ok);
});

test("voice runs count up per channel, so voices of a later run never share an id with an earlier one", () => {
  const resume = createLiveResume();
  resume.attach("s1", "alice", () => {});
  assert.deepEqual([resume.nextRun("s1", "tab"), resume.nextRun("s1", "tab"), resume.nextRun("s1", "mic")], [0, 1, 0]);
});

test("the reader of a frame rejects what is malformed and keeps the old format working", () => {
  assert.equal(parseFrame(Buffer.alloc(0)), null);
  assert.equal(parseFrame(Buffer.from([0x80 | 1, 0, 0])), null, "a framed header cut short");
  assert.equal(parseFrame(Buffer.from([0x80 | 9, ...new Array(8).fill(0)])), null, "an unknown channel");
  const old = parseFrame(Buffer.from([1, 9, 9]));
  assert.ok(old && !old.framed && old.channel === "tab" && old.pcm.length === 2);
  assert.equal(ACK_EVERY, 8);
});

test("a gap range is checked before it is stored", () => {
  assert.deepEqual(cleanRange(1000, 5000), { start_ms: 1000, end_ms: 5000 });
  assert.equal(cleanRange(5000, 5000), null);
  assert.equal(cleanRange(-1, 10), null);
  assert.equal(cleanRange("x", 10), null);
  assert.equal(cleanRange(0, GAP_MAX_MS + 1), null);
});

// ---------- wiring checks that need no browser ----------

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const file = (name: string) => readFileSync(path.join(web, name), "utf8");

test("the pure web modules import nothing from the page, so Node can load them", () => {
  for (const name of ["capture-outbox.js", "reconnect.js", "wake-lock.js", "capture-status.js"]) assert.ok(!/^import /m.test(file(name)), `${name} has no imports`);
});

test("the capture uses the screen lock, the reconnect, the outbox and the page events, and never a silent media trick", () => {
  const capture = file("live-capture.js");
  for (const needle of ["createWakeLock", "createReconnector", "createOutbox", "visibilitychange", "pagehide", "pageshow", "\"online\"", "\"offline\"", "onended", "onmute", "onstatechange", "recoverMic"]) assert.ok(capture.includes(needle), needle);
  const wake = file("wake-lock.js");
  assert.ok(!/video|audio|play\(\)|canvas/i.test(wake.replace(/\/\/.*$/gm, "")), "no NoSleep-style hacks");
});

test("the app is installable: the manifest has a name, icons from the existing mark, standalone display, the theme colour and a share target", () => {
  const manifest = JSON.parse(file("manifest.webmanifest"));
  assert.equal(manifest.name, "Kritt");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#0b110d");
  assert.ok(manifest.icons.some((i: { src: string; type: string }) => i.src === "/icon.svg" && i.type === "image/svg+xml"));
  assert.ok(manifest.icons.some((i: { src: string; sizes: string; type: string }) => i.src === "/icon-192.png" && i.sizes === "192x192" && i.type === "image/png"));
  assert.ok(manifest.icons.some((i: { src: string; sizes: string; type: string }) => i.src === "/icon-512.png" && i.sizes === "512x512" && i.type === "image/png"));
  assert.equal(manifest.share_target.method, "POST");
  assert.equal(manifest.share_target.enctype, "multipart/form-data");
  assert.equal(manifest.share_target.action, "/share-target");
  // The mark is the approved 02 Speaking logo the pages already use as their favicon.
  const mark = file("icon.svg");
  assert.match(mark, /#191412/i);
  assert.match(mark, /#F7F5F2/i);
  assert.ok(!/#1f4d40/i.test(mark) && !/#f4efe6/i.test(mark));
  for (const page of ["index.html", "live.html", "case.html", "deals.html"]) {
    assert.ok(file(page).includes('rel="manifest" href="/manifest.webmanifest"'), page);
    assert.ok(file(page).includes('href="/favicon.ico"'), page);
    assert.ok(file(page).includes('href="/favicon-32.png"'), page);
    assert.ok(file(page).includes('href="/icon.svg"'), page);
    assert.ok(file(page).includes('href="/apple-touch-icon.png"'), page);
  }
});

test("the share-target worker answers only the one POST route", () => {
  const sw = file("sw.js");
  assert.ok(sw.includes('"/share-target"') && sw.includes('"POST"'));
  assert.ok(!/addEventListener\("(push|sync|message)"/.test(sw));
});
