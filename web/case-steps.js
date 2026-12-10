// Draws the "Steps" list on the deal page from crm.events (GET /api/crm/:ws/deals/:id). The words and the link rule are in case-steps-model.js.
import { stepsHtml } from "/case-steps-model.js";

export function mountSteps(host, events) {
  if (!host) return;
  const html = stepsHtml(events);
  host.innerHTML = html;
  host.hidden = !html;
}
