// A job's sign of life. The per-deal guard (src/spaces-store.ts) lets a move go ahead of a job that has shown no progress for 30 minutes, and
// keeps refusing it while the job still makes progress, however long it runs.
//
// How it is written: a job runs inside `withHeartbeat(beat, work)`, which stores `beat` in an AsyncLocalStorage for everything that work awaits.
// The loops that make progress call `heartbeat()`: each speech-to-text segment or partial (stt-azure `touch`), each extraction batch of a meeting
// (server Extractor.batch), each model call of a business-case build (the caller wrapper in case-routes), and each meeting of an ingestion
// re-run (case-listener). `beat` writes the current time into every hold on that deal (SpaceStore.beat). Outside a job it does nothing.
import { AsyncLocalStorage } from "node:async_hooks";

const als = new AsyncLocalStorage<() => void>();

export const withHeartbeat = <T>(beat: () => void, work: () => T): T => als.run(beat, work);

export const heartbeat = (): void => {
  try {
    als.getStore()?.();
  } catch {
    /* a heartbeat never fails the job */
  }
};
