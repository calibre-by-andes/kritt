type Seg = { id: string; title: string; minutes: number; checks: string[]; lines: string[]; questions: { primary: string; follow_up: string }[] };
export function haveSet(view: { topics?: { id: string; checks?: { id: string; status: string }[] }[] } | null | undefined): Set<string>;
export function segmentDone(seg: Seg | undefined, have: Set<string>): boolean;
export function firstOpen(segments: Seg[], have: Set<string>): number;
export function stepOnFill(segments: Seg[], index: number, prevHave: Set<string>, have: Set<string>): number;
export function step(segments: Seg[], index: number, delta: number): number;
export function segmentProgress(seg: Seg | undefined, have: Set<string>): { have: number; total: number };
export function segmentClock(enteredAtMs: number, nowMs: number, minutes: number): { used: number; planned: number; over: boolean };
export function upNext(seg: Seg | undefined, said: number, asked: number): { line: string | null; question: { primary: string; follow_up: string } | null };
