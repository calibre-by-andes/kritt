// Splits the transcript lines still to be read into batches that fit one model call. A live meeting sends a few lines at a time and
// stays one batch; an uploaded meeting can hold thousands, and one call over all of them times out and leaves the board empty.
import type { Segment } from "./types.ts";

export type BatchLimits = { maxSegments: number; maxChars: number };

/** Consecutive batches, in order. A batch closes when the next line would pass either limit; a single long line is its own batch. */
export function batchSegments(segments: Segment[], limits: BatchLimits): Segment[][] {
  const maxSegments = Math.max(1, Math.floor(limits.maxSegments));
  const maxChars = Math.max(1, Math.floor(limits.maxChars));
  const out: Segment[][] = [];
  let cur: Segment[] = [];
  let chars = 0;
  for (const segment of segments) {
    const len = segment.text.length;
    if (cur.length && (cur.length >= maxSegments || chars + len > maxChars)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(segment);
    chars += len;
  }
  if (cur.length) out.push(cur);
  return out;
}
