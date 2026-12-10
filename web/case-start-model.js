// What the Start meeting dialog shows and whether Start works. Pure, so tests import it in Node.
/** One message at most, and Start is off whenever a message applies or nothing is picked. */
export function startState(opts, mode, picked, max = 3) {
  if (!opts) return { message: "", canStart: false, dossier: false };
  if (mode !== "sim") return { message: "", canStart: true, dossier: false };
  const sim = opts.sim;
  if (!sim.ready) return { message: sim.missing || "Simulating is not ready for this deal.", canStart: false, dossier: Boolean(sim.needs_dossier) };
  return { message: "", canStart: picked >= 1 && picked <= (sim.max_panel || max), dossier: false };
}

const pad = (n) => String(n).padStart(2, "0");
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** "today 14:05", or "2026-11-18 14:05" for an earlier day. `stale` is true when the meeting was left open from an earlier day. */
export function openedText(iso, nowMs = Date.now()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { text: "", stale: false };
  const stale = day(d) !== day(new Date(nowMs));
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { text: stale ? `${day(d)} ${time}` : `today ${time}`, stale };
}

/** What the Start meeting dialog says when a meeting is already open: resume it, or end it and start a new one. Null when none is open. */
export function openChoice(running, nowMs = Date.now()) {
  if (!running) return null;
  const { text, stale } = openedText(running.created_at, nowMs);
  const kind = running.mode === "sim" ? "practice" : "meeting";
  return { text: `You have an open ${kind} from ${text}.${stale ? " It was left open from an earlier day." : ""}`, resume: `Resume the open ${kind} from ${text}`, fresh: "End it and start a new meeting", stale };
}

/** A meeting row for the case page: its status and the control that fits. */
export function meetingStatus(live, nowMs = Date.now()) {
  if (!live) return null;
  const { text, stale } = openedText(live.started_at, nowMs);
  return live.status === "running"
    ? { label: stale ? `Open since ${text}` : "Open", open: true, stale, action: "Resume" }
    : { label: "Ended", open: false, stale: false, action: "Open" };
}
