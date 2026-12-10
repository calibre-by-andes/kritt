// Meeting types and their phase templates. One editable data module: change the minutes or the phases here and the pulse bar,
// the Start meeting dialog and the tests follow. Pure, no DOM, so the browser and Node share one copy.
//
// Each phase has an id, a label, a family and the minutes it gets in a 30 minute slot. The family is what phase detection
// (phase-detect.js) can tell apart from the transcript: intro, discovery, show, next_step.

export const MEETING_TYPES = ["first", "first_with_new_people", "follow_up", "proposal", "relationship", "workshop", "delivery"];
export const DEFAULT_SLOT_MIN = 30;
export const MIN_SLOT_MIN = 5;
export const MAX_SLOT_MIN = 180;

export const TYPE_LABELS = {
  first: "First meeting",
  first_with_new_people: "Follow-up with new people",
  follow_up: "Follow-up",
  proposal: "Proposal",
  relationship: "Relationship",
  workshop: "Workshop",
  delivery: "Delivery",
};

/** The slot a type offers first, in minutes. Types not listed use the 30 minute default. A workshop is a long working session. */
export const TYPE_DEFAULT_SLOT = { workshop: 75 };

export const PHASE_FAMILIES = ["intro", "discovery", "show", "next_step"];
export const FAMILY_LABELS = { intro: "introductions", discovery: "discovery", show: "showing", next_step: "next step" };

/** Minutes in the slot the type is written for: 30, except the workshop (75, see TYPE_DEFAULT_SLOT). Scaling keeps the proportions. */
export const TEMPLATES = {
  first: [
    { id: "purpose", label: "Purpose", family: "intro", minutes: 2 },
    { id: "introductions", label: "Introductions", family: "intro", minutes: 5 },
    { id: "discovery", label: "Discovery", family: "discovery", minutes: 12 },
    { id: "show", label: "Show", family: "show", minutes: 6 },
    { id: "next_step", label: "Next step", family: "next_step", minutes: 5 },
  ],
  // The plan gives no numbers for this type: a recap, a short round of introductions, then the follow-up shape.
  first_with_new_people: [
    { id: "recap", label: "Recap", family: "intro", minutes: 3 },
    { id: "introductions", label: "Introductions", family: "intro", minutes: 4 },
    { id: "open_questions", label: "Open questions", family: "discovery", minutes: 11 },
    { id: "show", label: "Show", family: "show", minutes: 7 },
    { id: "next_step", label: "Next step", family: "next_step", minutes: 5 },
  ],
  follow_up: [
    { id: "recap", label: "Recap", family: "intro", minutes: 3 },
    { id: "open_questions", label: "Open questions", family: "discovery", minutes: 15 },
    { id: "show", label: "Show", family: "show", minutes: 7 },
    { id: "next_step", label: "Next step", family: "next_step", minutes: 5 },
  ],
  proposal: [
    { id: "recap", label: "Recap", family: "intro", minutes: 3 },
    { id: "walkthrough", label: "Walk-through", family: "show", minutes: 12 },
    { id: "concerns", label: "Concerns", family: "discovery", minutes: 10 },
    { id: "next_step", label: "Next step", family: "next_step", minutes: 5 },
  ],
  relationship: [
    { id: "catch_up", label: "Catch-up", family: "intro", minutes: 5 },
    { id: "priorities", label: "Their priorities", family: "discovery", minutes: 12 },
    { id: "updates", label: "Our updates", family: "show", minutes: 8 },
    { id: "next_step", label: "Next step", family: "next_step", minutes: 5 },
  ],
  // A delivery meeting agrees the work between meetings: where each workstream stands, then an owner and a date for each.
  delivery: [
    { id: "recap", label: "Where we stand", family: "intro", minutes: 3 },
    { id: "workstreams", label: "Workstreams", family: "show", minutes: 22 },
    { id: "next_step", label: "Owners and dates", family: "next_step", minutes: 5 },
  ],
  // The workshop builds the business case with the client, top-down (docs/WORKSHOP-MODE-DESIGN.md). The ids are the Present window's phases.
  workshop: [
    { id: "objective", label: "Their objective", family: "discovery", minutes: 10 },
    { id: "priorities", label: "Priorities", family: "discovery", minutes: 12 },
    { id: "challenges", label: "Challenges and initiatives", family: "discovery", minutes: 25 },
    { id: "value", label: "Value", family: "discovery", minutes: 15 },
    { id: "plan", label: "Plan", family: "next_step", minutes: 13 },
  ],
};

/** The slot to offer for a type: its own default, or 30 minutes. */
export const defaultSlotFor = (type) => TYPE_DEFAULT_SLOT[type] || DEFAULT_SLOT_MIN;

export const isMeetingType = (v) => MEETING_TYPES.includes(v);

/** A slot in whole minutes, kept between 5 and 180. Anything that is not a number is the 30 minute default. */
export function clampSlot(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SLOT_MIN;
  return Math.min(MAX_SLOT_MIN, Math.max(MIN_SLOT_MIN, n));
}

/**
 * The template for a type scaled to a slot. Minutes are whole numbers and always add up to the slot (largest remainder).
 * When the slot has room, every phase keeps at least one minute, so a short meeting still names a next step.
 * A type that is not known gets the first-meeting template.
 */
export function scalePhases(type, slotMin = DEFAULT_SLOT_MIN, templates = TEMPLATES) {
  const base = templates[type] || templates.first;
  const slot = clampSlot(slotMin);
  const total = base.reduce((a, p) => a + p.minutes, 0);
  const exact = base.map((p) => (p.minutes / total) * slot);
  const mins = exact.map(Math.floor);
  let left = slot - mins.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || b.i - a.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left -= 1) mins[order[k].i] += 1;
  if (slot >= base.length) {
    for (let i = 0; i < mins.length; i += 1) {
      while (mins[i] < 1) {
        const donor = mins.reduce((best, m, j) => (m > mins[best] ? j : best), 0);
        mins[donor] -= 1;
        mins[i] += 1;
      }
    }
  }
  return base.map((p, i) => ({ ...p, minutes: mins[i] }));
}
