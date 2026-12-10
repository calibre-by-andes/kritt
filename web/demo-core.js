// Guided demo core: pure timeline replay. No DOM and no imports, so the browser player, the recorder and the tests share it.
//
// A timeline is { id, lang, title, duration_ms, meeting_min, prep, events: [{ t_ms, kind, data }] }.
// Kinds: "segment" (a transcript line), "board" and "station" (the earlier topic board), and the live screen:
// "case" (business case, marks, tackle), "coach" (Say next) and "present" (the Present window, including Whole case).
// The state at time t is the newest board, station, case, coach and present with t_ms <= t, plus every segment up to t.

/** An empty replay state. */
export const emptyState = () => ({ view: null, board: null, segments: [], case: null, coach: null, present: null });

/** Events sorted by time. Equal times keep the recorded order, so a segment always lands before the views it caused. */
export function sortedEvents(timeline) {
  return (timeline?.events || []).map((e, i) => [e, i]).sort((a, b) => a[0].t_ms - b[0].t_ms || a[1] - b[1]).map((x) => x[0]);
}

/**
 * Replays a timeline. advance(t) applies events up to t going forward. seek(t) rebuilds from the start, so going
 * backwards gives exactly the state a forward run to t gives.
 */
export class Replayer {
  constructor(timeline) {
    this.timeline = timeline;
    this.events = sortedEvents(timeline);
    this.reset();
  }

  reset() {
    this.cursor = 0;
    this.at = -1;
    this.state = emptyState();
    return this.state;
  }

  /** Apply every not-yet-applied event with t_ms <= t. A time before the current one rebuilds from the start. */
  advance(t) {
    if (t < this.at) this.reset();
    this.at = t;
    while (this.cursor < this.events.length && this.events[this.cursor].t_ms <= t) {
      const e = this.events[this.cursor++];
      if (e.kind === "segment") this.state.segments.push(e.data);
      else if (e.kind === "board") this.state.board = e.data;
      else if (e.kind === "station") this.state.view = e.data;
      else if (e.kind === "case") this.state.case = e.data;
      else if (e.kind === "coach") this.state.coach = e.data;
      else if (e.kind === "present") this.state.present = e.data;
    }
    return this.state;
  }

  seek(t) {
    this.reset();
    return this.advance(t);
  }
}

/** The state at t, built from scratch. */
export const stateAt = (timeline, t) => new Replayer(timeline).seek(t);

/** The meeting clock follows media time: elapsed = media time. Returns a view the station renderer can draw. */
export function meetingView(view, timeline) {
  if (!view) return null;
  const length_min = Number(timeline?.meeting_min) || Number(view.meeting?.length_min) || 45;
  return { ...view, server_now: undefined, meeting: { length_min, started_at: "1970-01-01T00:00:00.000Z", paused_ms: 0, paused_at: null } };
}

/** The caption on screen at t: the newest caption that started within `hold` ms, or null. */
export function captionAt(captions, t, hold = 6000) {
  let found = null;
  for (const c of captions || []) {
    if (c.t_ms <= t) found = c;
    else break;
  }
  return found && t - found.t_ms < hold ? found : null;
}

/** Jump targets for previous and next moment. Moments are caption times, sorted. */
export function momentBefore(captions, t, grace = 1500) {
  let at = 0;
  for (const c of captions || []) if (c.t_ms < t - grace) at = c.t_ms;
  return at;
}
export function momentAfter(captions, t, duration) {
  for (const c of captions || []) if (c.t_ms > t + 50) return c.t_ms;
  return duration;
}

/** Right-to-left for a language code. */
export const isRtl = (lang) => ["ar", "he", "fa", "ur"].includes(String(lang || "").slice(0, 2));
