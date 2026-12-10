/**
 * Migration to one case per deal (docs/ONE-CASE-DESIGN.md, step 1). A dry run lists each deal with the boards, notes and prep cases
 * that would form its case. With apply it creates the deal cases and links boards and prep cases. With build it also runs the business
 * case builder. Idempotent: a second run creates and links nothing. A board or prep case without a deal stays standalone.
 */
import { isWorkspace, type Workspace } from "./crm-twenty.ts";
import { buildBusinessCase, type Deps } from "./business-case.ts";
import { HttpError } from "./store.ts";

export type MigrateOpts = { workspace?: string; deal?: string; apply: boolean; /** true: every deal that has no business case yet. A deal id: that deal, always. */ build?: boolean | string };
export type DealPlan = {
  workspace: string;
  opportunity_id: string;
  title: string;
  boards: number;
  prep_cases: number;
  /** Twenty notes on the deal and its company, not counting notes Kritt itself wrote. Null when Twenty could not be read. */
  notes: number | null;
  action: "create" | "exists" | "skipped_other_owner";
  deal_case_id: string | null;
  linked_boards: number;
  linked_prep_cases: number;
  built?: { version: number; by: string; cost_usd: number } | { skipped: string } | { error: string };
};

type Group = { workspace: Workspace; opportunity_id: string; company_id: string | null; boards: string[]; names: string[]; cases: string[] };

function groups(deps: Deps, userId: string, opts: MigrateOpts): Group[] {
  const map = new Map<string, Group>();
  const at = (ws: unknown, opp: unknown): Group | null => {
    if (!isWorkspace(ws) || typeof opp !== "string" || !opp) return null;
    if (opts.workspace && ws !== opts.workspace) return null;
    if (opts.deal && opp !== opts.deal) return null;
    const key = `${ws}|${opp}`;
    if (!map.has(key)) map.set(key, { workspace: ws, opportunity_id: opp, company_id: null, boards: [], names: [], cases: [] });
    return map.get(key)!;
  };
  for (const b of deps.store.listOwnBoards(userId)) {
    const g = at(b.crm_workspace, b.crm_opportunity_id);
    if (!g) continue;
    g.boards.push(b.id);
    g.names.push(b.opportunity_name);
    g.company_id ??= b.crm_company_id;
  }
  for (const c of deps.store.cases.listOwn(userId)) {
    const g = at(c.workspace, c.opportunity_id);
    if (!g) continue;
    g.cases.push(c.id);
    g.names.push(c.title);
    g.company_id ??= c.company_id;
  }
  return [...map.values()].sort((a, b) => (a.workspace + a.opportunity_id < b.workspace + b.opportunity_id ? -1 : 1));
}

export async function migrateCases(deps: Deps, userId: string, opts: MigrateOpts): Promise<{ dry_run: boolean; deals: DealPlan[]; totals: { deals: number; created: number; linked_boards: number; linked_prep_cases: number; built: number } }> {
  if (opts.build && !opts.apply) throw new HttpError(400, "Building needs apply: a business case hangs off a deal case.");
  const buildOne = typeof opts.build === "string" && opts.build !== "all" ? opts.build : null;
  const filter: MigrateOpts = { ...opts, deal: opts.deal ?? buildOne ?? undefined };
  const deals: DealPlan[] = [];
  for (const g of groups(deps, userId, filter)) {
    const client = deps.clientFor(userId, g.workspace);
    let title = g.names[0] ?? "Deal";
    let notes: number | null = null;
    let companyId = g.company_id;
    if (client) {
      try {
        const deal = await client.getDeal(g.opportunity_id);
        title = deal.name || title;
        companyId = deal.companyId ?? companyId;
      } catch {
        /* the title falls back to the first board or prep case name */
      }
      try {
        const sent = new Set<string>();
        for (const id of g.boards) for (const n of deps.store.crmNotes(id)) sent.add(n.note_id);
        const ids = new Set((await client.noteLinks({ opportunityIds: [g.opportunity_id] })).map((l) => l.noteId));
        if (companyId) for (const l of await client.noteLinks({ companyIds: [companyId] })) ids.add(l.noteId);
        notes = [...ids].filter((id) => !sent.has(id)).length;
      } catch {
        notes = null;
      }
    }
    const existing = deps.store.dealCases.byDeal(g.workspace, g.opportunity_id);
    const plan: DealPlan = { workspace: g.workspace, opportunity_id: g.opportunity_id, title, boards: g.boards.length, prep_cases: g.cases.length, notes, action: !existing ? "create" : existing.owner_id === userId ? "exists" : "skipped_other_owner", deal_case_id: existing?.id ?? null, linked_boards: 0, linked_prep_cases: 0 };
    if (opts.apply && plan.action !== "skipped_other_owner") {
      const made = deps.store.dealCases.ensure(userId, { workspace: g.workspace, opportunity_id: g.opportunity_id, company_id: companyId, title })!;
      plan.deal_case_id = made.row.id;
      plan.linked_boards = deps.store.dealCases.linkBoards(made.row);
      plan.linked_prep_cases = deps.store.dealCases.linkPrepCases(made.row);
      const wanted = opts.build === true || opts.build === "all" ? !deps.store.dealCases.latest(made.row.id) : buildOne === g.opportunity_id;
      if (wanted) {
        try {
          const out = await buildBusinessCase(deps, userId, made.row, "migration");
          plan.built = "skipped" in out ? out : { version: out.version, by: out.by, cost_usd: out.cost_usd };
        } catch (error) {
          plan.built = { error: error instanceof Error ? error.message : "Build failed" };
        }
      }
    } else if (!opts.apply) {
      const rows = existing ? deps.store.dealCases.boardIds(existing.id) : [];
      plan.linked_boards = g.boards.filter((id) => !rows.includes(id)).length;
      plan.linked_prep_cases = g.cases.filter((id) => !deps.store.dealCases.prepCaseIds(existing?.id ?? "").includes(id)).length;
    }
    deals.push(plan);
  }
  const done = (p: DealPlan) => p.action === "create" && opts.apply;
  return {
    dry_run: !opts.apply,
    deals,
    totals: {
      deals: deals.length,
      created: deals.filter(done).length,
      linked_boards: deals.reduce((a, d) => a + d.linked_boards, 0),
      linked_prep_cases: deals.reduce((a, d) => a + d.linked_prep_cases, 0),
      built: deals.filter((d) => d.built && "version" in d.built).length,
    },
  };
}
