// A case with something to show in every workshop phase and a marker in every field that must never be shown.
import { blankRow, emptyBusinessCase, type BusinessCase, type Source, type Status } from "../src/business-case-model.ts";

export const M = (name: string) => `LEAK_${name}_X7Q`;
const src = (q: string): Source[] => [{ meeting_board_id: "b1", quote: q, date: "2026-11-01", label: M("sourcelabel"), speaker: { name: M("speaker"), title: M("speakertitle") } }];
const set = <T extends { status: Status; sources: Source[]; last_confirmed_at: string | null }>(b: T, status: Status, quote = M("quote")): T => {
  b.status = status;
  b.sources = src(quote);
  b.last_confirmed_at = status === "confirmed" ? "2026-11-01" : null;
  return b;
};

export function seeded(): BusinessCase {
  const bc = emptyBusinessCase();
  set(Object.assign(bc.corporate_objective, { text: "Grow revenue by 9%", flavour: "revenue" as const }), "confirmed");
  bc.corporate_objective.kpi = { metric: "Revenue growth", baseline: "3%", target: "9%", by_when: "2027" };
  const mcp = set(Object.assign(blankRow().challenge, {}), "unknown");
  void mcp;
  const m1 = { id: "m1", status: "confirmed" as Status, sources: src(M("mcpquote")), last_confirmed_at: "2026-11-01", name: "ERP migration", owner_lob: "IT", kpi: { metric: "Go-live", baseline: "", target: "on time", by_when: "2027-03" } };
  const m2 = { id: "m2", status: "hypothesis" as Status, sources: src(M("mcp2")), last_confirmed_at: null, name: "Customer onboarding", owner_lob: "Operations", kpi: { metric: "", baseline: "", target: "", by_when: "" } };
  bc.mission_critical_priorities = [m1, m2];
  const row = blankRow("m1");
  set(Object.assign(row.challenge, { text: "Programme is behind schedule", consequence_of_inaction: M("consequence") }), "confirmed");
  row.challenge.kpi = { metric: "Weeks late", baseline: "6", target: "0", by_when: "" };
  set(Object.assign(row.initiative, { name: "Migration to S/4", owner: "Head of IT", timeline: M("timeline") }), "hypothesis");
  row.initiative.milestone = { text: "Present state to leadership", date: "2026-05-28" };
  set(Object.assign(row.our_resource_plan, { text: M("resourceplan") }), "confirmed");
  set(Object.assign(row.anticipated_roi, { text: M("roi") }), "confirmed");
  set(Object.assign(row.fix_picture.must_do, { text: M("mustdo") }), "confirmed");
  set(Object.assign(row.fix_picture.our_match, { text: M("ourmatch_differentiation") }), "confirmed");
  set(Object.assign(row.fix_picture.why_us, { text: M("whyus_differentiation") }), "confirmed");
  row.value.metrics = [
    set({ ...row.value.figure, id: "met1", name: "Onboarding time", baseline: "12 weeks", target: "6 weeks" }, "confirmed") as never,
  ];
  set(Object.assign(row.value.figure, { text: M("figure") }), "confirmed");
  row.value.personal_value = [set({ ...row.value.figure, id: "pv1", person: M("personperson"), value: M("personalvalue") }, "confirmed") as never];
  bc.rows = [row];
  set(Object.assign(bc.power.decision_maker, { text: M("decisionmaker") }), "confirmed");
  set(Object.assign(bc.power.budget_holder, { text: M("budgetholder") }), "confirmed");
  set(Object.assign(bc.power.how_they_buy, { text: M("howtheybuy") }), "confirmed");
  bc.power.influencers = [set({ ...bc.power.how_they_buy, id: "inf1", text: M("influencer") }, "confirmed")];
  bc.power.blockers = [set({ ...bc.power.how_they_buy, id: "blk1", text: M("blocker") }, "confirmed")];
  set(Object.assign(bc.plan.next_step, { text: "Workshop on integration", owner: "Anna", date: "2026-12-01" }), "confirmed");
  bc.plan.mutual_plan = [set({ ...bc.plan.decision_timeline, id: "mp1", text: "Pilot in January" }, "hypothesis")];
  set(Object.assign(bc.plan.decision_timeline, { text: M("decisiontimeline") }), "confirmed");
  bc.people = [{ id: "p1", status: "confirmed", sources: src(M("personquote")), last_confirmed_at: "2026-11-01", name: M("personname"), title: M("persontitle"), roles: ["decision maker"], cares_about: M("caresabout"), layers: [] }];
  bc.scores = { fit: 3, value: 2, power: 1, plan: 4, weakest: "power" };
  bc.tackle_next = [{ id: "t1", level: "power", item_id: "x", text: M("tackletext"), question: M("tacklequestion") }];
  // A contradicted item carries its two quotes: none of it may show.
  const contra = set(Object.assign({ ...row.value.figure, id: "met2", name: M("contradictedmetric"), baseline: "1", target: "2" }), "contradicted");
  contra.contradiction = { text: M("contradiction"), quote: M("contradictionquote"), date: "2026-11-02", meeting_board_id: "b2", speaker: { name: M("contradictor"), title: "" } };
  row.value.metrics.push(contra as never);
  return bc;
}

export const allText = (v: unknown) => JSON.stringify(v);

