/**
 * Workspaces. A workspace is a wall: its own CRM (a Twenty workspace), its own people, deals, bots and shelf. Nothing crosses a wall.
 * Which workspaces exist comes from configuration, never from code:
 *   1. KRITT_WORKSPACES_FILE: path to a JSON file shaped like config/workspaces.example.json, or
 *   2. KRITT_WORKSPACES: a comma list of ids (names default to the id), or
 *   3. the built-in pair "harbor" and "summit", two fictional workspaces that exist so a fresh checkout runs with mocks.
 *
 * Per workspace, environment variables carry the secrets and addresses, suffixed with the upper-case id:
 *   KRITT_TWENTY_URL_<ID>, KRITT_TWENTY_KEY_<ID>, KRITT_OWN_DOMAINS_<ID>.
 *
 * Features are opt-in switches on a workspace ("research", "signals"). A feature runs only in the first workspace that lists it.
 */
import { readFileSync } from "node:fs";

export type WorkspaceDef = { id: string; name: string; features: string[]; ownDomains: string[] };

export const WORKSPACE_ID = /^[a-z][a-z0-9-]{1,31}$/;
export const MAX_WORKSPACES = 8;
/** A brand shared by every workspace. A space may carry its own workspace's brand or this one. */
export const SHARED_BRAND = "neutral";
export const FEATURES = ["research", "signals"] as const;

export const DEFAULT_WORKSPACES: WorkspaceDef[] = [
  { id: "harbor", name: "Harbor", features: ["research", "signals"], ownDomains: [] },
  { id: "summit", name: "Summit", features: [], ownDomains: [] },
];

const domains = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v : []).map((d) => String(d).trim().toLowerCase().replace(/^@/, "")).filter((d) => d.includes(".")))];

/** Checks a list of definitions and returns clean copies. Throws a plain Error naming the first problem. */
export function validateWorkspaceDefs(input: unknown): WorkspaceDef[] {
  const list = Array.isArray(input) ? input : (input as { workspaces?: unknown } | null)?.workspaces;
  if (!Array.isArray(list) || list.length < 1) throw new Error("Workspaces config needs a non-empty \"workspaces\" list.");
  if (list.length > MAX_WORKSPACES) throw new Error(`At most ${MAX_WORKSPACES} workspaces.`);
  const seen = new Set<string>();
  return list.map((raw, i) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    if (!WORKSPACE_ID.test(id)) throw new Error(`Workspace ${i + 1}: id must be 2 to 32 characters: a lower-case letter, then lower-case letters, digits or dashes.`);
    if (id === SHARED_BRAND) throw new Error(`Workspace id "${SHARED_BRAND}" is reserved.`);
    if (seen.has(id)) throw new Error(`Workspace id "${id}" is used twice.`);
    seen.add(id);
    const features = (Array.isArray(o.features) ? o.features : []).map(String).filter((f) => (FEATURES as readonly string[]).includes(f));
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 80) : id;
    return { id, name, features: [...new Set(features)], ownDomains: domains(o.ownDomains) };
  });
}

/** Reads the workspace definitions from the environment (see the header). */
export function loadWorkspaceDefs(env: NodeJS.ProcessEnv = process.env, read: (file: string) => string = (f) => readFileSync(f, "utf8")): WorkspaceDef[] {
  const file = (env.KRITT_WORKSPACES_FILE || "").trim();
  if (file) return validateWorkspaceDefs(JSON.parse(read(file)));
  const ids = (env.KRITT_WORKSPACES || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (ids.length) return validateWorkspaceDefs(ids.map((id, i) => ({ id, features: i === 0 ? [...FEATURES] : [] })));
  return DEFAULT_WORKSPACES.map((w) => ({ ...w, features: [...w.features], ownDomains: [...w.ownDomains] }));
}

// The live registry. Arrays are edited in place so modules that imported WORKSPACES see a change.
let defs: WorkspaceDef[] = DEFAULT_WORKSPACES.map((w) => ({ ...w }));
export const WORKSPACES: string[] = defs.map((w) => w.id);
export type Workspace = string;

/** Switches the registry to these definitions. Called once at start-up from loadConfig, and by tests. */
export function configureWorkspaces(next: WorkspaceDef[]): void {
  defs = validateWorkspaceDefs(next);
  WORKSPACES.splice(0, WORKSPACES.length, ...defs.map((w) => w.id));
}

export const workspaceDefs = (): readonly WorkspaceDef[] => defs;
export const isWorkspace = (value: unknown): value is Workspace => typeof value === "string" && WORKSPACES.includes(value);
export const workspaceName = (id: string): string => defs.find((w) => w.id === id)?.name ?? id;
export const workspaceHas = (id: string, feature: (typeof FEATURES)[number]): boolean => Boolean(defs.find((w) => w.id === id)?.features.includes(feature));
/** The one workspace a feature runs in: the first that lists it, or "" when none does. */
export const featureWorkspace = (feature: (typeof FEATURES)[number]): string => defs.find((w) => w.features.includes(feature))?.id ?? "";
/** The brands a space of this workspace may carry: the workspace's own and the shared one. */
export const brandsFor = (id: string): string[] => [id, SHARED_BRAND];
export const brandAllowed = (id: string, brand: string): boolean => brandsFor(id).includes(brand);
/** The wording for the "Pick one of ..." messages: "harbor or summit", "a, b or c". */
export const workspaceList = (): string => (WORKSPACES.length < 2 ? WORKSPACES.join("") : `${WORKSPACES.slice(0, -1).join(", ")} or ${WORKSPACES[WORKSPACES.length - 1]}`);
