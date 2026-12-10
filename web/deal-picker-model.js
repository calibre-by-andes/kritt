// The pure part of the deal picker: the stages a new deal can start in and the request body built from the picker state.
export const NEW_DEAL_STAGES = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER"];

/** The deal the picker holds as { workspace, company: { id } or { name, domain }, deal: { id } or the new deal's fields }. The shape the transcript import takes. */
export function dealSpec(s, form) {
  const base = pickerBody(s, form);
  const company = s.company.isNew ? { name: s.company.name, domain: s.company.domain || "" } : { id: s.company.id };
  return { workspace: s.ws, company, deal: base.opportunity_id ? { id: base.opportunity_id } : base.new_deal };
}

/** Request body for POST /api/cases/:id/deal, from the picker's state. Throws a plain message when something is missing. */
export function pickerBody(s, form) {
  if (!s.company) throw new Error("Pick a company, or create a new one.");
  const pick = form.deal;
  if (pick && pick !== "__new") return { workspace: s.ws, opportunity_id: pick };
  const name = (form.name || "").trim();
  if (name.length < 2) throw new Error("Pick a deal, or give the new deal a name.");
  const new_deal = { name, stage: form.stage || "SCREENING", amount: form.amount || undefined, currency: form.currency || undefined, close_date: form.close || undefined };
  return s.company.isNew ? { workspace: s.ws, new_company: { name: s.company.name, domain: s.company.domain || "" }, new_deal } : { workspace: s.ws, company_id: s.company.id, new_deal };
}
