// Which phase the conversation sounds like, from the last few transcript turns. Pure and cheap: word cues and ratios, no model call.
// It answers with a family (intro, discovery, show, next_step) or null when nothing stands out. The pulse bar shows it as a
// quiet "sounds like" note next to the planned phase. Turns look like { side: "seller" | "client", text }.

export const WINDOW = 8;

const INTRO = /\b(nice to meet|good to meet|pleasure to meet|my name is|i'?m (?:the|our|a)|i am (?:the|our|a)|i lead|i head|i run|i work (?:as|at|in|with)|my role|welcome|thanks for (?:joining|coming|making time)|let me introduce|introduce myself|introductions?|quick round|go around|on (?:the )?agenda|purpose of (?:today|this)|hyggelig å møte|jeg heter|jeg er (?:leder|sjef|direktør)|velkommen|takk for at)\b/i;
const NEXT = /\b(next steps?|follow[- ]?up|send (?:you|over|a)|calendar invite|book (?:a|the)|schedule (?:a|the)|next (?:week|call|meeting|friday|monday|tuesday|wednesday|thursday)|by (?:friday|monday|tuesday|wednesday|thursday|end of (?:the )?(?:week|month))|who will|action items?|circle back|let'?s (?:set|book|plan)|neste steg|oppfølging|send deg|neste uke)\b/i;
const SHOW = /\b(let me show|i'?ll show|share (?:my|the) screen|screen share|as you can see|you can see|here you can|this is how|walk (?:you )?through|demo|slide|dashboard|on screen|look at this|la meg vise|som du ser|skjermen)\b/i;

const words = (t) => (String(t || "").match(/\S+/g) || []).length;
const isQuestion = (t) => /[?؟]/.test(String(t || ""));

/**
 * @param {{ side?: string, text?: string }[]} turns Recent turns, oldest first. Only the last WINDOW are read.
 * @returns {{ family: "intro" | "discovery" | "show" | "next_step" | null, score: number, questions: number }}
 */
export function detectPhase(turns = [], size = WINDOW) {
  const recent = (turns || []).filter((t) => t && String(t.text || "").trim()).slice(-size);
  if (recent.length < 2) return { family: null, score: 0, questions: 0 };
  const score = { intro: 0, discovery: 0, show: 0, next_step: 0 };
  let sellerWords = 0;
  let clientWords = 0;
  let sellerQuestions = 0;
  let sellerTurns = 0;
  recent.forEach((t, i) => {
    const w = i >= recent.length - 3 ? 1.5 : 1; // the latest turns weigh a little more
    const text = String(t.text);
    const seller = t.side === "seller";
    if (INTRO.test(text)) score.intro += 2 * w;
    if (NEXT.test(text)) score.next_step += 2 * w;
    if (SHOW.test(text)) score.show += (seller ? 3 : 1) * w;
    if (seller) {
      sellerTurns += 1;
      sellerWords += words(text);
      if (isQuestion(text)) sellerQuestions += 1;
    } else clientWords += words(text);
  });
  // Questions from the seller and the client doing the talking: discovery. The seller explaining at length: showing.
  if (sellerTurns) {
    const ratio = sellerQuestions / sellerTurns;
    if (ratio >= 0.5 && clientWords >= sellerWords) score.discovery += 3 + ratio * 2;
    else if (ratio >= 0.5) score.discovery += 1.5;
    if (ratio < 0.25 && sellerWords > clientWords * 1.5 && sellerWords > 40) score.show += 3;
  }
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return { family: best[1] >= 3 ? best[0] : null, score: Math.round(best[1] * 10) / 10, questions: sellerQuestions };
}
