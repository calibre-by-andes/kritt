// Order of the post-its on a deal: dated ones by day (overdue come first because their day is earliest), then undated by position.
// Pure, no imports, so the tests load it directly.

/** @param {{due: string|null, position?: number, created_at?: string}[]} list */
export function sortPostits(list) {
  const pos = (p) => p.position ?? 0;
  return [...list].sort((a, b) => {
    if (a.due && b.due) return a.due < b.due ? -1 : a.due > b.due ? 1 : pos(a) - pos(b);
    if (a.due) return -1;
    if (b.due) return 1;
    return pos(a) - pos(b) || String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });
}

/** The first `max` post-its and how many are hidden behind "+N more". */
export function splitPostits(list, max, expanded) {
  const sorted = sortPostits(list);
  if (expanded || sorted.length <= max) return { shown: sorted, hidden: 0 };
  return { shown: sorted.slice(0, max), hidden: sorted.length - max };
}
