/**
 * Resuming a live audio session after the connection drops (docs: recording reliability).
 *
 * A phone loses its network or its screen for a while. The browser keeps capturing, buffers the audio, and opens a new socket on
 * the SAME session. This module is the server's side of that, with no I/O so tests drive it with a fake clock:
 *   - who may resume: only the user who owns the session, and only while the session has not been finalized;
 *   - the grace window: after an unexpected close the meeting is not finalized for RESUME_GRACE_MS, so a returning phone can resume;
 *   - idempotent chunks: every audio frame carries a per-channel sequence number; a number at or below the last accepted one is dropped;
 *   - the timeline: every frame says where in the recording it starts, so speech after a reconnect lands at its true time.
 * State is in memory. A server restart forgets it: the sequence check then lets the browser's few unacknowledged frames through again
 * (at most a second of repeated words) and nothing is finalized on its own.
 */

/**
 * How long a dropped session may be resumed before the meeting is finalized: 6 minutes. The browser gives up reconnecting after
 * 5 minutes (web/reconnect.js GIVE_UP_MS) and then ends the meeting itself; the extra minute covers its last attempt and clock skew,
 * so the server never ends a meeting the browser is still trying to rescue.
 */
export const RESUME_GRACE_MS = 6 * 60_000;
/** Ack every Nth chunk per channel (about 0.7 s of audio), so the browser can drop what the server already has. */
export const ACK_EVERY = 8;
/** A frame that starts this far past where the last one ended is a hole in the recording: the speech run restarts at the new time. */
export const JUMP_MS = 1500;

export type Channel = "mic" | "tab" | "mixed";
const CHANNEL_BY_CODE: Channel[] = ["mic", "tab", "mixed"];
export const CHANNEL_CODE: Record<Channel, number> = { mic: 0, tab: 1, mixed: 2 };

/** Frame header of the resumable format: byte 0 = 0x80 | channel, bytes 1-4 = sequence, bytes 5-8 = start in ms (both big-endian). */
export const FRAME_HEADER = 9;

export type ParsedFrame =
  | { framed: false; channel: Channel; pcm: Buffer }
  | { framed: true; channel: Channel; seq: number; offsetMs: number; pcm: Buffer };

/** Reads one binary frame. Old frames (byte 0 = 0, 1 or 2) have no sequence and no timeline. Null for a malformed one. */
export function parseFrame(buf: Buffer): ParsedFrame | null {
  if (buf.length < 1) return null;
  const head = buf[0];
  if (head & 0x80) {
    const channel = CHANNEL_BY_CODE[head & 0x7f];
    if (!channel || buf.length < FRAME_HEADER) return null;
    return { framed: true, channel, seq: buf.readUInt32BE(1), offsetMs: buf.readUInt32BE(5), pcm: buf.subarray(FRAME_HEADER) };
  }
  return { framed: false, channel: head === 1 ? "tab" : head === 2 ? "mixed" : "mic", pcm: buf.subarray(1) };
}

/** Builds a framed binary frame. The browser has its own copy of this in web/capture-outbox.js; the tests keep the two equal. */
export function buildFrame(channel: Channel, seq: number, offsetMs: number, pcm: Buffer): Buffer {
  const out = Buffer.alloc(FRAME_HEADER + pcm.length);
  out[0] = 0x80 | CHANNEL_CODE[channel];
  out.writeUInt32BE(seq >>> 0, 1);
  out.writeUInt32BE(offsetMs >>> 0, 5);
  pcm.copy(out, FRAME_HEADER);
  return out;
}

type Entry = {
  owner: string;
  /** The live connection's closer, so a newer connection can replace a half-open one. Null while detached. */
  close: (() => void) | null;
  generation: number;
  /** Set when the connection dropped without a clean stop; the meeting may be finalized once the grace window ends. */
  detachedAt: number | null;
  /** Highest sequence accepted per channel. */
  last: Partial<Record<Channel, number>>;
  /** Speech runs started per channel, so diarized voice ids of a later run never collide with an earlier one. */
  runs: Partial<Record<Channel, number>>;
};

export type Attach = { ok: true; generation: number; acked: Partial<Record<Channel, number>>; resumed: boolean } | { ok: false; reason: "owner" | "expired" };

export function createLiveResume(opts: { graceMs?: number; now?: () => number } = {}) {
  const grace = opts.graceMs ?? RESUME_GRACE_MS;
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, Entry>();
  let counter = 0;

  /** True while the session may still be resumed: it dropped and the grace window has not ended. */
  const resumable = (sessionId: string) => {
    const e = sessions.get(sessionId);
    return Boolean(e && e.detachedAt !== null && now() - e.detachedAt < grace);
  };

  return {
    /**
     * A socket opens on a session. The owner is checked here as well as by the store, so this module never lets one user take over
     * another user's session even if the caller forgets. A second socket on the same session closes the first (a half-open one).
     * After the grace window the session is gone: resuming is refused until the sweep has finalized it.
     */
    attach(sessionId: string, owner: string, close: () => void): Attach {
      const e = sessions.get(sessionId);
      if (e && e.owner !== owner) return { ok: false, reason: "owner" };
      if (e && e.detachedAt !== null && now() - e.detachedAt >= grace) return { ok: false, reason: "expired" };
      if (!e) {
        const fresh: Entry = { owner, close, generation: ++counter, detachedAt: null, last: {}, runs: {} };
        sessions.set(sessionId, fresh);
        return { ok: true, generation: fresh.generation, acked: {}, resumed: false };
      }
      const resumed = e.detachedAt !== null;
      const previous = e.close;
      e.close = close;
      e.generation = ++counter;
      e.detachedAt = null;
      if (previous) {
        try {
          previous();
        } catch {
          /* already closed */
        }
      }
      return { ok: true, generation: e.generation, acked: { ...e.last }, resumed };
    },

    /**
     * A socket closed. `clean` is a stop the seller asked for (or the server ended it): nothing to resume, nothing to finalize.
     * A close from a socket that was already replaced is ignored, so a late close never starts the clock on a live session.
     */
    detach(sessionId: string, generation: number, clean: boolean) {
      const e = sessions.get(sessionId);
      if (!e || e.generation !== generation) return;
      e.close = null;
      if (clean) sessions.delete(sessionId);
      else e.detachedAt = now();
    },

    /** One audio frame. "new" the first time a sequence number is seen on a channel, "duplicate" when it was already taken. */
    accept(sessionId: string, channel: Channel, seq: number): "new" | "duplicate" {
      const e = sessions.get(sessionId);
      if (!e) return "new";
      const last = e.last[channel] ?? 0;
      if (seq <= last) return "duplicate";
      e.last[channel] = seq;
      return "new";
    },

    /** The highest sequence taken on a channel; the browser drops everything up to it. */
    acked: (sessionId: string, channel: Channel) => sessions.get(sessionId)?.last[channel] ?? 0,

    /** A new speech run on a channel (the first is 0). Used to keep voice ids of different runs apart. */
    nextRun(sessionId: string, channel: Channel): number {
      const e = sessions.get(sessionId);
      if (!e) return 0;
      const n = e.runs[channel] ?? 0;
      e.runs[channel] = n + 1;
      return n;
    },

    resumable,

    /** Sessions whose grace window has ended: the caller finalizes their meetings. They are removed from the table. */
    expired(): { sessionId: string; owner: string }[] {
      const out: { sessionId: string; owner: string }[] = [];
      for (const [sessionId, e] of sessions) {
        if (e.detachedAt !== null && now() - e.detachedAt >= grace) {
          out.push({ sessionId, owner: e.owner });
          sessions.delete(sessionId);
        }
      }
      return out;
    },

    /** Forget a session: its meeting ended some other way (the seller pressed End), so there is nothing left to resume. */
    forget(sessionId: string) {
      sessions.delete(sessionId);
    },

    /** The session ids waiting out a grace window. For the status line and tests. */
    pending: () => [...sessions].filter(([, e]) => e.detachedAt !== null).map(([id]) => id),
  };
}
export type LiveResume = ReturnType<typeof createLiveResume>;
