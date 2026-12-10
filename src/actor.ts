// Who is acting on this request: a bot (named identity owned by a person) or nobody special (the person themselves).
// Set once per request in the server; the change log, the post-it store and the case store read it, so no write path
// has to carry the bot through its arguments. The server also puts the bot's lane enforcement here: a write route calls
// enforceLane(workspace, action) and a bot that is not allowed gets a 403 with the reason, which is logged.
import { AsyncLocalStorage } from "node:async_hooks";

export type LaneFacts = { stage_to?: string };
export type Actor = { bot_id: string; bot_name: string; /** The space this bot's lane binds it to; null or absent when it is bound to a workspace only. */ space_id?: string | null; enforce?: (workspace: string | null, action: string, facts?: LaneFacts) => void };

const als = new AsyncLocalStorage<{ actor: Actor | null; write: boolean }>();

/** `write` is true for a request that may change data (anything but GET, HEAD, OPTIONS). The space check reads it, so a viewer can read and not write. */
export const runAs = <T>(actor: Actor | null, work: () => T, opts: { write?: boolean } = {}): T => als.run({ actor, write: opts.write ?? true }, work);
/** True outside a request (internal work, the strict choice) and for a request that may write. */
export const currentWrite = (): boolean => als.getStore()?.write ?? true;
export const currentActor = (): Actor | null => als.getStore()?.actor ?? null;
/** Throws 403 when the request is a bot's and its lane does not allow this write. A person, or a token without a bot, always passes. */
export const enforceLane = (workspace: string | null, action: string, facts: LaneFacts = {}): void => currentActor()?.enforce?.(workspace, action, facts);
