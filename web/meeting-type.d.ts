import type { MeetingType } from "./phase-templates.js";
export function guessMeetingType(facts?: { priorMeetings?: number; newPeople?: number; stage?: string | null; wonDeals?: number; openWorkstreams?: number }): { type: MeetingType; reason: string };
