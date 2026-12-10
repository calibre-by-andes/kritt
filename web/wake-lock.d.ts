export function createWakeLock(o?: { nav?: unknown; doc?: unknown; onChange?: (held: boolean) => void }): {
  readonly supported: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly held: boolean;
};
