// The one line that says how a deal's meetings sit in Twenty. Pure, no imports, so the deal page, the board cards and the tests share it.
// counts: { total, kritt, notes, held, sent, unsent, unheld } (see meetingCounts in src/deals.ts).
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function syncText(c) {
  if (!c || !c.total) return "No meetings";
  const parts = [plural(c.total, "meeting")];
  if (c.held > 0) {
    if (c.unsent === 0) parts.push("all saved to Twenty");
    else parts.push(`${c.sent === 0 ? "none" : c.sent} saved to Twenty, ${c.unsent} not sent (Send to CRM)`);
  }
  if (c.unheld > 0) parts.push(`${c.unheld} not held yet`);
  if (c.notes > 0) parts.push(plural(c.notes, "Twenty-only note"));
  return parts.join(" · ");
}
