export const BACKOFF: { baseMs: number; factor: number; maxMs: number; jitter: number };
export const GIVE_UP_MS: number;
export const PERMANENT_CLOSE: number[];
export function isPermanentClose(code: number | string): boolean;
export function backoffDelay(attempt: number, rand?: () => number, o?: typeof BACKOFF): number;
export function shouldGiveUp(downSinceMs: number, nowMs: number, giveUpMs?: number): boolean;
export function createReconnector(o: {
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (id: unknown) => void;
  connect: () => Promise<boolean>;
  rand?: () => number;
  giveUpMs?: number;
  onWait?: (atMs: number | null) => void;
  onGiveUp?: () => void;
}): {
  down(): void;
  up(): void;
  retryNow(): void;
  stop(): void;
  readonly isDown: boolean;
  readonly downSince: number | null;
  readonly attempts: number;
};
