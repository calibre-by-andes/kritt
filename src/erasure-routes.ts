// POST /api/erasure: erase one person from the case event log of one workspace, on request (rule: src/erasure.ts). GET /api/erasure: the audit rows.
// Owner only, and only with the browser session (requireOwnerSession): never a bot token, never the service token, never a personal token.
// Without confirm: true it is a dry run: counts, nothing written. With it the erasure runs in one transaction and one audit row is written.
// Whom it reaches is never decided by a name alone: a Twenty id (twenty_id) reaches the entries that carry it, and the events the owner picks
// (unlinked_event_ids) reach the entries typed with no id and that name. The dry run with a name lists the candidates (every Twenty id seen
// with that name and the events typed with no id) so the owner can pick. Candidates do list Twenty ids, to the signed-in owner only; nothing
// is stored. No response carries the name or a summary, and the audit row holds counts and the ticket reference only.
// Kritt does not change Twenty or the stakeholders inside prep-case models: the answer says how many mentions remain and what to do by hand.
import type http from "node:http";
import { isWorkspace } from "./crm-twenty.ts";
import { NAME_MAX } from "./case-events-store.ts";
import { REQUEST_REF, type ErasureMatch } from "./erasure.ts";
import { caseStakeholders } from "./person-lookup.ts";
import { normalise } from "./person-resolver.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
const UNLINKED_IDS_MAX = 500;
const CANDIDATES_MAX = 200;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function createErasureRoutes(deps: { store: Store; workspaces: () => string[]; now?: () => number }) {
  const { store } = deps;
  const now = deps.now ?? Date.now;

  /** The request, validated. Only the fields below count; anything else the caller sent is ignored. */
  function parse(raw: unknown) {
    const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (!isWorkspace(b.workspace)) throw new HttpError(400, `workspace is ${workspaceList()}.`);
    if (!deps.workspaces().includes(b.workspace)) throw new HttpError(404, "That CRM workspace is not switched on.");
    const rawId = b.twenty_id === undefined || b.twenty_id === null || b.twenty_id === "" ? null : b.twenty_id;
    if (rawId !== null && (typeof rawId !== "string" || !UUID.test(rawId))) throw new HttpError(400, "twenty_id is a Twenty record id.");
    const typed = b.name_as_typed === undefined || b.name_as_typed === null || b.name_as_typed === "" ? null : b.name_as_typed;
    if (typed !== null && (typeof typed !== "string" || !oneLine(typed) || oneLine(typed).length > NAME_MAX || !normalise(typed))) throw new HttpError(400, `name_as_typed is a name of 1 to ${NAME_MAX} characters.`);
    if (rawId === null && typed === null) throw new HttpError(400, "Send twenty_id, name_as_typed or both: erasure needs to know whom.");
    const rawIds = b.unlinked_event_ids === undefined || b.unlinked_event_ids === null ? [] : b.unlinked_event_ids;
    if (!Array.isArray(rawIds) || rawIds.length > UNLINKED_IDS_MAX || !rawIds.every((x) => typeof x === "string" && x.length >= 1 && x.length <= 64)) throw new HttpError(400, `unlinked_event_ids is a list of at most ${UNLINKED_IDS_MAX} event ids (each 1 to 64 characters).`);
    const unlinked = new Set(rawIds as string[]);
    if (unlinked.size && typed === null) throw new HttpError(400, "unlinked_event_ids needs name_as_typed: the name those events carry.");
    const confirm = b.confirm === true;
    const ref = b.request_ref === undefined || b.request_ref === null || b.request_ref === "" ? null : b.request_ref;
    if (ref !== null && (typeof ref !== "string" || !REQUEST_REF.test(ref))) throw new HttpError(400, "request_ref is a ticket reference of 1 to 40 letters, digits, dots, dashes or underscores.");
    if (confirm && ref === null) throw new HttpError(400, "request_ref is required to erase: the ticket reference of the request.");
    if (confirm && rawId === null && !unlinked.size) throw new HttpError(400, "A name alone never erases. Run the dry run with the name, then send a twenty_id from its candidates or the unlinked_event_ids you pick.");
    const match: ErasureMatch = { twenty_id: rawId === null ? null : (rawId as string).toLowerCase(), name: typed === null ? null : normalise(typed as string), unlinked };
    return { workspace: b.workspace, match, confirm, ref };
  }

  /** The stakeholder mentions of the person on this owner's prep cases in the workspace. Same normalised name; Kritt does not change them. */
  function stakeholdersOf(ownerId: string, workspace: string, names: Set<string>) {
    const hits = caseStakeholders(store, ownerId, workspace).filter((s) => names.has(normalise(s.name)));
    return { mentions: hits.length, cases: new Set(hits.map((h) => h.case_id)).size };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireOwnerSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireOwnerSession, readJson, send } = h;

    on("POST", "/api/erasure", async (req, res, _url, _p, user) => {
      const me = requireOwnerSession(user);
      const { workspace, match, confirm, ref } = parse(await readJson<unknown>(req));
      const candidates = match.name === null ? null : store.erasure.candidates(me.id, workspace, match.name);
      // Every event the caller picked must be one of the id-less candidates of that name: a subset is never erased silently.
      if (confirm && match.unlinked.size) {
        const known = new Set((candidates?.unlinked ?? []).map((c) => c.event_id));
        if ([...match.unlinked].some((id) => !known.has(id))) throw new HttpError(400, "An unlinked_event_ids entry is not an event with that name typed without a Twenty id. Run the dry run again and pick from its candidates.");
      }
      const seen = store.erasure.preview(me.id, workspace, match);
      const stake = stakeholdersOf(me.id, workspace, seen.names);
      const counts = { ...seen.counts, stakeholders_remaining: stake.mentions, shared_sources: seen.shared_sources };
      const nothing = counts.events === 0 ? { nothing_to_erase: true } : {};
      if (!confirm) {
        const shown = candidates && { linked: candidates.linked, unlinked: candidates.unlinked.slice(0, CANDIDATES_MAX), unlinked_truncated: candidates.unlinked.length > CANDIDATES_MAX };
        send(res, 200, { dry_run: true, workspace, ...counts, ...nothing, ...(shown ? { candidates: shown } : {}) });
        return;
      }
      const at = new Date(now()).toISOString();
      const done = store.erasure.erase(me.id, workspace, match, { at, request_ref: ref!, stakeholders_remaining: stake.mentions });
      if (!done) {
        send(res, 200, { dry_run: false, workspace, ...counts, nothing_to_erase: true });
        return;
      }
      const next = [`Remove the person in Twenty (workspace ${workspace}). Kritt does not change Twenty, so lookup_person can still find them there until you do.`];
      if (stake.mentions) next.push(`Remove the person from the stakeholders of ${plural(stake.cases, "prep case", "prep cases")} (${plural(stake.mentions, "mention", "mentions")}) in this workspace. Kritt does not change prep cases.`);
      send(res, 200, { dry_run: false, workspace, ...done.counts, stakeholders_remaining: stake.mentions, shared_sources: done.shared_sources, erasure_id: done.row.id, at: done.row.at, next });
    });

    on("GET", "/api/erasure", async (_req, res, _url, _p, user) => {
      const me = requireOwnerSession(user);
      send(res, 200, { erasures: store.erasure.list(me.id).map(({ owner_id: _owner, ...row }) => row) });
    });
  }

  return { mount };
}
