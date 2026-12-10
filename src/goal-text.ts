/** A meeting goal as stored: one line, at most GOAL_MAX characters. No imports, so the stores can use it without a cycle. */
export const GOAL_MAX = 240;
export const cleanGoal = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, GOAL_MAX) : "";
  return s || null;
};
