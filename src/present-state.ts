/**
 * Workshop mode: what the seller has done to the projected screen, held in memory per meeting (a restart forgets it, like the
 * live refresh cache). Hide (per item), Pause (freeze), Blank (turn it off), and which phase is on screen. The Present window
 * is a second view of the seller's own meeting: it plays back, it never edits and it never confirms.
 */
import type { DatabaseSync } from "node:sqlite";
import type { BusinessCase } from "./business-case-model.ts";
import { blankView, brandOf, isPresentPhase, isPresentPick, itemsOf, projectCase, PRESENT_PHASES, withoutHidden, type PresentBrand, type PresentPhase, type PresentPick, type PresentView } from "./case-present.ts";
import { scalePhases } from "../web/phase-templates.js";

export type Controls = {
  hidden: Set<string>;
  paused: boolean;
  blank: boolean;
  /** The seller's pick: one phase, "all" (the whole case, stacked), or null to follow the clock (a workshop) or stay on the first phase (any other meeting). */
  phase: PresentPick | null;
  frozen: PresentView | null;
  /** The newest case the live screen refreshed. The Present window reads this and never calls the model. */
  bc: BusinessCase | null;
  touched: number;
};

export type Patch = { hide?: unknown; show?: unknown; paused?: unknown; blank?: unknown; phase?: unknown };
/** `brand` comes from the meeting's workspace on the server. Every view takes it from here, even a frozen one, so it can never be stale or supplied by a client. */
export type Meeting = { meeting_type: string; slot_min: number; created_at: string; brand?: PresentBrand };

const MAX = 200;
const MAX_HIDDEN = 300;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The phase the clock says. A workshop walks its five phases by the scaled template; any other meeting sits on the first. */
export function clockPhase(m: Meeting, nowMs: number): PresentPhase {
  if (m.meeting_type !== "workshop") return PRESENT_PHASES[0];
  const start = Date.parse(m.created_at);
  const elapsedMin = Number.isFinite(start) ? Math.max(0, nowMs - start) / 60000 : 0;
  let edge = 0;
  for (const p of scalePhases("workshop", m.slot_min)) {
    edge += p.minutes;
    if (elapsedMin < edge && isPresentPhase(p.id)) return p.id;
  }
  return PRESENT_PHASES[PRESENT_PHASES.length - 1];
}

/**
 * Controls live in SQLite (table present_controls) and the map is a cache in front of it: a restart, or a window that reconnects,
 * finds Hide, Pause, Blank and the phase as the seller left them. Without a database (some tests) it is memory only.
 */
export class PresentStore {
  private all = new Map<string, Controls>();
  constructor(private db?: DatabaseSync) {}

  private load(id: string): Controls {
    const c: Controls = { hidden: new Set(), paused: false, blank: false, phase: null, frozen: null, bc: null, touched: Date.now() };
    const row = this.db?.prepare("SELECT * FROM present_controls WHERE meeting_id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) return c;
    try {
      const ids = JSON.parse(String(row.hidden_json));
      if (Array.isArray(ids)) for (const x of ids) if (typeof x === "string" && ID.test(x)) c.hidden.add(x);
      c.frozen = row.frozen_json ? (JSON.parse(String(row.frozen_json)) as PresentView) : null;
    } catch {
      // A row that cannot be read is treated as a screen that must show nothing: blank, never everything.
      c.blank = true;
    }
    c.paused = Number(row.paused) === 1 && Boolean(c.frozen);
    c.blank = c.blank || Number(row.blank) === 1;
    c.phase = isPresentPick(row.phase) ? row.phase : null;
    return c;
  }

  private save(id: string, c: Controls) {
    this.db
      ?.prepare("INSERT INTO present_controls (meeting_id, hidden_json, paused, blank, phase, frozen_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(meeting_id) DO UPDATE SET hidden_json = excluded.hidden_json, paused = excluded.paused, blank = excluded.blank, phase = excluded.phase, frozen_json = excluded.frozen_json, updated_at = excluded.updated_at")
      .run(id, JSON.stringify([...c.hidden]), c.paused ? 1 : 0, c.blank ? 1 : 0, c.phase, c.frozen ? JSON.stringify(c.frozen) : null, new Date().toISOString());
  }

  private entry(id: string): Controls {
    let c = this.all.get(id);
    if (!c) {
      c = this.load(id);
      this.all.set(id, c);
      // The cache is bounded and eviction loses nothing: the next access reloads from the database.
      if (this.db) while (this.all.size > MAX) this.all.delete(this.all.keys().next().value as string);
    }
    c.touched = Date.now();
    return c;
  }

  peek(id: string): Controls | undefined {
    return this.all.get(id);
  }

  state(id: string): Controls {
    return this.entry(id);
  }

  /** The live screen refreshed the case: remember it for the window. A paused screen keeps showing its frozen view. */
  setCase(id: string, bc: BusinessCase) {
    this.entry(id).bc = bc;
  }

  forget(id: string) {
    this.all.delete(id);
    this.db?.prepare("DELETE FROM present_controls WHERE meeting_id = ?").run(id);
  }

  /** The window as the room sees it now. Blank wins, then Pause (frozen content, Hide still applied), then the live projection. */
  view(id: string, language: string, m: Meeting, saved: BusinessCase | null, nowMs = Date.now()): PresentView {
    const c = this.entry(id);
    if (c.blank) return blankView(language, "live", m.brand);
    if (c.paused && c.frozen) return { ...withoutHidden(c.frozen, c.hidden), paused: true, brand: brandOf(m.brand) };
    return this.project(c, language, m, saved, nowMs);
  }

  private project(c: Controls, language: string, m: Meeting, saved: BusinessCase | null, nowMs: number): PresentView {
    return projectCase(c.bc ?? saved, { language, brand: m.brand, mode: "live", phase: c.phase ?? clockPhase(m, nowMs), hidden: c.hidden });
  }

  /** What the seller's panel shows: the controls and every showable item, with the phase the clock would pick. */
  panel(id: string, language: string, m: Meeting, saved: BusinessCase | null, nowMs = Date.now()) {
    const c = this.entry(id);
    const clock = clockPhase(m, nowMs);
    // Paused: the screen keeps the phase it froze on. A phase picked since applies on Resume.
    const on = c.paused ? (c.frozen?.whole ? "all" : (c.frozen?.phase?.id ?? null)) : null;
    const next = c.phase ?? clock;
    return { paused: c.paused, blank: c.blank, phase: c.phase, clock_phase: clock, phases: [...PRESENT_PHASES], hidden: [...c.hidden], paused_on: on, phase_pending: Boolean(on && next !== on) ? next : null, items: itemsOf(c.bc ?? saved, language, c.hidden) };
  }

  /** Apply one change. Bad input is ignored field by field: this never throws on a wrong shape. */
  apply(id: string, patch: Patch, language: string, m: Meeting, saved: BusinessCase | null, nowMs = Date.now()) {
    const c = this.entry(id);
    const idOf = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : null);
    const hide = idOf(patch.hide);
    if (hide && c.hidden.size < MAX_HIDDEN) c.hidden.add(hide);
    const show = idOf(patch.show);
    if (show) c.hidden.delete(show);
    if (patch.phase === null || patch.phase === "clock") c.phase = null;
    else if (isPresentPick(patch.phase)) c.phase = patch.phase;
    if (typeof patch.blank === "boolean") c.blank = patch.blank;
    if (typeof patch.paused === "boolean" && patch.paused !== c.paused) {
      // Freeze what is on screen now, with the pick of phase and the hidden items as they stand.
      c.frozen = patch.paused ? this.project(c, language, m, saved, nowMs) : null;
      c.paused = patch.paused;
    }
    this.save(id, c);
    return c;
  }
}
