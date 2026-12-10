export const topicState: (t: any) => "done" | "active" | "open";
export const orderedTopics: (view: any) => any[];
export const fmt: (ms: number) => string;
export const lengthMin: (view: any) => number;
export function elapsedMs(view: any, now?: number): number;
export function boundaries(view: any): number[] | null;
export function currentTopicIndex(view: any, ms: number): number;
export function behind(view: any, ms: number): boolean;
export const meetingStatus: (view: any) => "idle" | "paused" | "running";
