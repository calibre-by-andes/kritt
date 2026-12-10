/**
 * The rota: for each bot, its routines by weekday (planned against completed) and its results for a week and a month.
 * Pure: it takes the bots with their lanes, the logged changes, the activity reports and the open post-its, and returns what the page
 * draws. Days are Oslo calendar days. Completed work comes from two sources, always kept apart: observed by Kritt (the change log) and
 * reported by the bot with references. A report without references is unverified and never counts toward a target.
 */
import { OBSERVED_ROUTINES, addDays, osloDay, weekday, type Lane, type Routine } from "./mandate.ts";
import type { ActivityRow } from "./activity-store.ts";
import { HttpError } from "./store.ts";

export type RotaBotIn = { id: string; name: string; lane: Lane; lane_version: number };
export type RotaOp = { bot_id: string; op: string; record_type: string; record_id: string; workspace: string; created_at: string; after: unknown; undone: boolean };
export type RotaPostit = { id: string; workspace: string; opportunity_id: string; text: string; due: string | null; bot_id: string };
export type CellState = "on_target" | "short" | "missed" | "over_cap" | "pending" | "upcoming" | "extra";
export type Link = { kind: "deal" | "case"; ws?: string; id: string; href: string };

/** What each routine that Kritt counts itself looks for in the change log. */
export const OBSERVED_OPS: Record<string, { ops: string[]; type: string }> = {
  deals_created: { ops: ["create_deal"], type: "deal" },
  stage_moves: { ops: ["set_stage"], type: "deal" },
  postits_added: { ops: ["add_postit"], type: "postit" },
  // The same writes the results total calls prep delivered: a new prep case, a file or a note on one.
  prep_uploaded: { ops: ["create_case", "add_file", "add_note"], type: "case" },
};
export const LINK_MAX = 50;

export const weekStart = (day: string) => addDays(day, 1 - weekday(day));
const monthOf = (day: string) => day.slice(0, 7);
const nextMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
};

/** The week (Monday to Sunday) and the month the page shows. `week` is any day in the week; `month` is YYYY-MM. */
export function rotaWindows(today: string, week?: string | null, month?: string | null) {
  const realDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
  if (week && !realDay(week)) throw new HttpError(400, "week must be a real day, YYYY-MM-DD.");
  if (month && !(/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) throw new HttpError(400, "month must be YYYY-MM.");
  const start = weekStart(week || today);
  const m = month || monthOf(start);
  return { week_start: start, week_end: addDays(start, 6), month: m, month_start: `${m}-01`, month_end: addDays(`${nextMonth(m)}-01`, -1) };
}

const planned = (r: Routine, dayIndex: number): number => {
  if (!r.days.includes(dayIndex)) return 0;
  if (r.period === "day") return r.target;
  // A weekly target is spread over the planned days, the first days taking the remainder.
  const n = r.days.length;
  const at = [...r.days].sort((a, b) => a - b).indexOf(dayIndex);
  return Math.floor(r.target / n) + (at < r.target % n ? 1 : 0);
};

const stateOf = (date: string, today: string, plan: number, done: number, cap: number | null): CellState => {
  if (cap !== null && done > cap) return "over_cap";
  if (done >= plan) return "on_target";
  if (date > today) return "upcoming";
  if (date === today) return "pending";
  return done === 0 ? "missed" : "short";
};

const stageAfter = (o: RotaOp): string => ((o.after && typeof o.after === "object" ? (o.after as Record<string, unknown>).stage : "") as string) || "";
const dealLink = (ws: string, id: string): Link => ({ kind: "deal", ws, id, href: `/case/${ws}/${id}` });
const caseLink = (id: string): Link => ({ kind: "case", id, href: `/prep/${id}` });
const uniq = (links: Link[]) => [...new Map(links.map((l) => [`${l.kind}:${l.ws ?? ""}:${l.id}`, l])).values()].slice(0, LINK_MAX);

type Window = { from: string; to: string };
const within = (day: string, w: Window) => day >= w.from && day <= w.to;

function results(ops: RotaOp[], acts: ActivityRow[], w: Window) {
  const mine = ops.filter((o) => !o.undone && !o.op.startsWith("undo:") && within(osloDay(Date.parse(o.created_at)), w));
  const of = (pred: (o: RotaOp) => boolean) => mine.filter(pred);
  const deals = (list: RotaOp[]) => ({ count: new Set(list.map((o) => `${o.workspace}:${o.record_id}`)).size, links: uniq(list.map((o) => dealLink(o.workspace, o.record_id))) });
  const stage = (to: string) => deals(of((o) => o.op === "set_stage" && stageAfter(o) === to));
  const prepOps = of((o) => o.record_type === "case" && ["create_case", "add_file", "add_note"].includes(o.op));
  const reported = (kind: string) => {
    const rows = acts.filter((a) => a.kind === kind && within(osloDay(Date.parse(a.at)), w));
    return {
      reported: rows.filter((a) => a.refs > 0).reduce((n, a) => n + a.count, 0),
      unverified: rows.filter((a) => a.refs === 0).reduce((n, a) => n + a.count, 0),
      links: uniq(rows.filter((a) => a.workspace && a.deal_id).map((a) => dealLink(a.workspace!, a.deal_id!))),
    };
  };
  return {
    from: w.from,
    to: w.to,
    deals_created: deals(of((o) => o.op === "create_deal")),
    moved_to_meeting: stage("MEETING"),
    moved_to_proposal: stage("PROPOSAL"),
    won: stage("WON"),
    lost: stage("LOST"),
    prep_delivered: { count: new Set(prepOps.map((o) => o.record_id)).size, links: uniq(prepOps.map((o) => caseLink(o.record_id))) },
    replies: reported("reply"),
    meetings_booked: reported("meeting_booked"),
  };
}

export function buildRota(input: { today: string; week_start: string; month_start: string; month_end: string; bots: RotaBotIn[]; ops: RotaOp[]; activity: ActivityRow[]; postits: RotaPostit[] }) {
  const { today, week_start } = input;
  const days = Array.from({ length: 7 }, (_, i) => ({ date: addDays(week_start, i), weekday: i + 1 }));
  const weekWin = { from: days[0].date, to: days[6].date };
  const monthWin = { from: input.month_start, to: input.month_end };
  return {
    today,
    week: { start: weekWin.from, end: weekWin.to, days },
    month: { start: monthWin.from, end: monthWin.to },
    bots: input.bots.map((bot) => {
      const ops = input.ops.filter((o) => o.bot_id === bot.id);
      const acts = input.activity.filter((a) => a.bot_id === bot.id);
      const routines = bot.lane.routines.map((r) => {
        const observed = (OBSERVED_ROUTINES as readonly string[]).includes(r.kind);
        const first = bot.lane.routines.find((x) => x.kind === r.kind)?.id === r.id;
        const mine = acts.filter((a) => a.kind === r.kind && (a.routine_id ? a.routine_id === r.id : first));
        const count = (date: string) => {
          if (observed) {
            const want = OBSERVED_OPS[r.kind] ?? { ops: [], type: "" };
            return { observed: ops.filter((o) => !o.undone && !o.op.startsWith("undo:") && o.record_type === want.type && want.ops.includes(o.op) && osloDay(Date.parse(o.created_at)) === date).length, reported: 0, unverified: 0 };
          }
          const rows = mine.filter((a) => osloDay(Date.parse(a.at)) === date);
          return { observed: 0, reported: rows.filter((a) => a.refs > 0).reduce((n, a) => n + a.count, 0), unverified: rows.filter((a) => a.refs === 0).reduce((n, a) => n + a.count, 0) };
        };
        const cells = days.map((d) => {
          const plan = planned(r, d.weekday);
          const c = count(d.date);
          const done = c.observed + c.reported;
          // A weekly routine has its cap on the week, not on each day.
          if (plan === 0) return done + c.unverified > 0 ? { date: d.date, planned: 0, completed: c, done, state: "extra" as CellState } : null;
          return { date: d.date, planned: plan, completed: c, done, state: stateOf(d.date, today, plan, done, r.period === "day" ? r.cap : null) };
        });
        const all = days.map((d) => count(d.date));
        const plan = cells.reduce((n, c) => n + (c?.planned ?? 0), 0);
        return {
          id: r.id,
          kind: r.kind,
          label: r.label,
          source: observed ? ("observed" as const) : ("reported" as const),
          period: r.period,
          target: r.target,
          cap: r.cap,
          days: r.days,
          cells,
          week: (() => {
            const done = all.reduce((n, c) => n + c.observed + c.reported, 0);
            return { planned: plan, done, unverified: all.reduce((n, c) => n + c.unverified, 0), over_cap: r.period === "week" && r.cap !== null && done > r.cap };
          })(),
        };
      });
      const open = input.postits.filter((p) => p.bot_id === bot.id);
      const entry = (p: RotaPostit) => ({ id: p.id, ws: p.workspace, deal_id: p.opportunity_id, text: p.text, due: p.due, overdue: Boolean(p.due && p.due < today), href: `/case/${p.workspace}/${p.opportunity_id}` });
      return {
        bot: { id: bot.id, name: bot.name },
        lane: { version: bot.lane_version, purpose: bot.lane.purpose, why: bot.lane.why },
        routines,
        results: { week: results(ops, acts, weekWin), month: results(ops, acts, monthWin) },
        escalations: open.filter((p) => p.text.startsWith("[Owner]")).map(entry),
        overdue: open.filter((p) => !p.text.startsWith("[Owner]") && p.due && p.due < today).map(entry),
      };
    }),
  };
}
