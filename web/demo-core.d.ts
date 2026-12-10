export type DemoEvent = { t_ms: number; kind: "segment" | "board" | "station" | "case" | "coach" | "present"; data: any };
export type DemoTimeline = {
  id: string;
  lang: string;
  title: string;
  duration_ms: number;
  meeting_min?: number;
  prep: unknown;
  llm?: string;
  consent?: { seq: number | null; quote: string | null };
  crm?: unknown;
  display_lang?: string;
  lang_label?: string;
  events: DemoEvent[];
  [key: string]: unknown;
};
export type DemoCaption = { t_ms: number; title: string; body: string; target: string; en?: { title: string; body: string } };
export type ReplayState = { view: any; board: any; segments: any[]; case: any; coach: any; present: any };
export function emptyState(): ReplayState;
export function sortedEvents(timeline: { events?: DemoEvent[] }): DemoEvent[];
export class Replayer {
  constructor(timeline: { events?: DemoEvent[] });
  state: ReplayState;
  advance(t: number): ReplayState;
  seek(t: number): ReplayState;
  reset(): ReplayState;
}
export function stateAt(timeline: { events?: DemoEvent[] }, t: number): ReplayState;
export function meetingView(view: any, timeline: { meeting_min?: number } | null): any;
export function captionAt(captions: DemoCaption[], t: number, hold?: number): DemoCaption | null;
export function momentBefore(captions: DemoCaption[], t: number, grace?: number): number;
export function momentAfter(captions: DemoCaption[], t: number, duration: number): number;
export function isRtl(lang: string): boolean;
