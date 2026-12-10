// The browser's side of a live recording that must survive a dropped connection. Pure, so the tests import it.
// Every 16 kHz audio chunk gets a per-channel sequence number and its place on the recording's clock (ms since the recording started).
// Chunks wait here until the server has acknowledged them. While the socket is down they pile up in memory, up to a cap; past the cap
// the OLDEST audio is dropped (the newest is what the seller can still use) and the dropped stretch is recorded as a gap.
// Stretches where the microphone gave us nothing (screen locked, a call on the phone) are found from the clock and become gaps too.
// A repeated chunk is harmless: the server drops any sequence number it already has.

export const FRAME_RATE = 16000;
/** 16 kHz, 16-bit mono: 32 bytes per millisecond. */
export const BYTES_PER_MS = (FRAME_RATE * 2) / 1000;
/**
 * The buffer cap, per channel: 5 minutes of audio = 9,600,000 bytes. With the call shared as well as the microphone, two channels
 * can hold 19.2 MB at most. Five minutes matches how long the browser keeps trying to reconnect (web/reconnect.js GIVE_UP_MS), so the
 * buffer never grows past what could still be sent when the link comes back.
 */
export const BUFFER_CAP_MS = 5 * 60 * 1000;
export const BUFFER_CAP_BYTES = BUFFER_CAP_MS * BYTES_PER_MS;
/** A hole shorter than this is timer jitter, not a gap. */
export const GAP_MIN_MS = 1000;
export const CHANNEL_CODE = { mic: 0, tab: 1, mixed: 2 };
export const FRAME_HEADER = 9;

/** One binary frame of the resumable format: byte 0 = 0x80 | channel, bytes 1-4 = sequence, 5-8 = start in ms (big-endian), then PCM. */
export function frameBytes(channel, seq, offsetMs, pcm) {
  const out = new Uint8Array(FRAME_HEADER + pcm.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 0x80 | CHANNEL_CODE[channel];
  view.setUint32(1, seq >>> 0);
  view.setUint32(5, offsetMs >>> 0);
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), FRAME_HEADER);
  return out;
}

/** "1 min 23 s", "45 s", "2 min". For the line that says how long was not captured. */
export function durationText(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (!m) return `${s} s`;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** m:ss for a point on the recording's clock. */
export function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** @param {{ capBytes?: number }} [opts] */
export function createOutbox(opts = {}) {
  const capBytes = opts.capBytes ?? BUFFER_CAP_BYTES;
  /** Per channel: the next sequence number, the clock position just past the last chunk, and the bytes held. */
  const channels = {};
  /** Every chunk not yet acknowledged, in the order it was captured. */
  let items = [];
  /** Gaps: { startMs, endMs, reason, sent }. */
  let gaps = [];
  let reason = "phone";
  const events = [];

  const chan = (name) => (channels[name] ||= { seq: 0, cursor: -1, bytes: 0 });

  /** Add a range to the gaps. Overlap with a gap not yet sent grows it; the part that overlaps a sent one is not sent twice. */
  function addGap(startMs, endMs, why) {
    let start = Math.round(startMs);
    const end = Math.round(endMs);
    for (const g of gaps) if (g.sent && start < g.endMs && end > g.startMs) start = Math.max(start, g.endMs);
    if (end - start < 1) return null;
    const open = gaps.find((g) => !g.sent && start <= g.endMs && end >= g.startMs);
    if (open) {
      open.startMs = Math.min(open.startMs, start);
      open.endMs = Math.max(open.endMs, end);
      return open;
    }
    const gap = { startMs: start, endMs: end, reason: why, sent: false };
    gaps.push(gap);
    events.push({ ...gap });
    return gap;
  }

  /** Drop the oldest chunks of a channel until it fits the cap, and record what was dropped as one gap. */
  function enforceCap(name) {
    const c = chan(name);
    let dropFrom = -1;
    let dropTo = -1;
    while (c.bytes > capBytes) {
      const at = items.findIndex((i) => i.channel === name);
      if (at < 0) break;
      const [gone] = items.splice(at, 1);
      c.bytes -= gone.pcmBytes;
      if (dropFrom < 0) dropFrom = gone.offsetMs;
      dropTo = gone.offsetMs + gone.durationMs;
    }
    if (dropFrom >= 0) addGap(dropFrom, dropTo, "buffer");
  }

  return {
    /** What the next gap that is found will be called: "hidden" (screen locked or app switched), "mic" (microphone taken), "phone". */
    setReason(next) {
      reason = next;
    },

    /**
     * One chunk of 16 kHz PCM (Int16 samples as bytes) that ended `endMs` after the recording started. Its start is where the previous
     * chunk ended unless the clock says more time passed: that hole is a gap. A burst that arrives late never overlaps the last chunk.
     * Returns the frame that was queued.
     */
    push(channel, pcm, endMs) {
      const c = chan(channel);
      const durationMs = pcm.byteLength / BYTES_PER_MS;
      const wanted = Math.round(endMs - durationMs);
      const start = c.cursor < 0 ? Math.max(0, wanted) : Math.max(c.cursor, wanted);
      if (c.cursor >= 0 && start - c.cursor >= GAP_MIN_MS) {
        addGap(c.cursor, start, reason);
        reason = "phone";
      }
      c.seq += 1;
      c.cursor = start + Math.round(durationMs);
      c.bytes += pcm.byteLength;
      const item = { channel, seq: c.seq, offsetMs: start, durationMs: Math.round(durationMs), pcmBytes: pcm.byteLength, frame: frameBytes(channel, c.seq, start, pcm), sent: false };
      items.push(item);
      enforceCap(channel);
      return item;
    },

    /** The recording ended (or the connection was given up) at `nowMs`: a channel that has been silent since is a gap up to now. */
    finish(nowMs) {
      for (const c of Object.values(channels)) {
        if (c.cursor >= 0 && nowMs - c.cursor >= GAP_MIN_MS) {
          addGap(c.cursor, nowMs, reason);
          c.cursor = Math.round(nowMs);
        }
      }
      reason = "phone";
    },

    /** Send everything not yet sent, oldest first. `sendFrame` and `sendGap` return false when the socket cannot take more. */
    flush(sendFrame, sendGap) {
      for (const item of items) {
        if (item.sent) continue;
        if (sendFrame(item.frame) === false) return false;
        item.sent = true;
      }
      for (const g of gaps) {
        if (g.sent) continue;
        if (sendGap(g) === false) return false;
        g.sent = true;
      }
      return true;
    },

    /** A new socket: whatever is still here has to go again. The server keeps what it already has by sequence number. */
    rewind() {
      for (const i of items) i.sent = false;
      for (const g of gaps) g.sent = false;
    },

    /** The server has everything up to `seq` on a channel. */
    ack(channel, seq) {
      const c = chan(channel);
      items = items.filter((i) => {
        const gone = i.channel === channel && i.seq <= seq;
        if (gone) c.bytes -= i.pcmBytes;
        return !gone;
      });
    },

    ackAll(acked) {
      for (const [channel, seq] of Object.entries(acked || {})) this.ack(channel, Number(seq));
    },

    ackGap(startMs, endMs) {
      gaps = gaps.filter((g) => !(g.startMs === startMs && g.endMs === endMs));
    },

    /** Gaps found since the last call, for the screen ("2 min 10 s was not captured"). */
    takeEvents() {
      return events.splice(0);
    },

    /** Audio held (not yet acknowledged) on a channel, in ms and bytes. */
    held: (channel) => ({ ms: Math.round(chan(channel).bytes / BYTES_PER_MS), bytes: chan(channel).bytes }),
    /** Audio never sent in this connection, across channels, in ms. */
    unsentMs: () => Math.round(items.filter((i) => !i.sent).reduce((n, i) => n + i.pcmBytes, 0) / BYTES_PER_MS),
    pendingGaps: () => gaps.map((g) => ({ ...g })),
    seq: (channel) => chan(channel).seq,
  };
}
