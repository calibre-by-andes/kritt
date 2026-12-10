// A guess at what kind of meeting this is, from what the Case already knows. Pure, so the server (Start meeting options) and the
// tests share one copy. The seller can change the guess in one click; this only picks the first choice.
//
// Order: a deal at proposal stage or later is a proposal meeting. An account with won deals is a relationship meeting. With no
// earlier meeting it is a first meeting. After that, an account with agreed or scheduled workstreams is a delivery meeting: the work between meetings is the business. Earlier meetings and people the case lists who never spoke in one: a follow-up with new
// people. Otherwise a follow-up.

const PROPOSAL_OR_LATER = new Set(["PROPOSAL", "NEGOTIATION", "CUSTOMER", "WON"]);

/**
 * @param {{ priorMeetings?: number, newPeople?: number, stage?: string | null, wonDeals?: number, openWorkstreams?: number }} facts
 * @returns {{ type: string, reason: string }}
 */
export function guessMeetingType(facts = {}) {
  const prior = Math.max(0, Number(facts.priorMeetings) || 0);
  const fresh = Math.max(0, Number(facts.newPeople) || 0);
  const won = Math.max(0, Number(facts.wonDeals) || 0);
  const open = Math.max(0, Number(facts.openWorkstreams) || 0);
  const stage = String(facts.stage || "").trim().toUpperCase();
  if (PROPOSAL_OR_LATER.has(stage)) return { type: "proposal", reason: "The deal is at proposal stage or later." };
  if (won > 0) return { type: "relationship", reason: `${won} won deal${won === 1 ? "" : "s"} on this account.` };
  if (prior === 0) return { type: "first", reason: "No earlier meeting in this case." };
  // Work the account has agreed to do (agreed or scheduled) makes a meeting about delivering it. An idea or a proposal is not yet work to deliver.
  if (open > 0) return { type: "delivery", reason: `${open} agreed or scheduled workstream${open === 1 ? "" : "s"} on this account.` };
  if (fresh > 0) return { type: "first_with_new_people", reason: `${fresh} ${fresh === 1 ? "person" : "people"} on the case ${fresh === 1 ? "has" : "have"} not been in a meeting yet.` };
  return { type: "follow_up", reason: `${prior} earlier meeting${prior === 1 ? "" : "s"}, same people.` };
}
