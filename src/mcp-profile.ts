// The read-only MCP profile served at /mcp/core (directory submission, gate G3).
// One object owns the audience and the scopes, so a later gate can retarget core without editing the handlers.
// /mcp does not read this file.
import type { Scope } from "./oauth-store.ts";

/**
 * Tools a /mcp/core client may see and call. Pinned on purpose: a tool is listed here only when its handler
 * reads the caller's own meeting data and stays in-process. Read-only means no business-data mutation; auth
 * and audit bookkeeping may still be written. Anything else is rejected in the core endpoint before a handler
 * runs, including a direct tools/call.
 *
 * get_meeting_summary and get_crm_update are not listed. They share the CRM field extractor, which sends board
 * notes to the model provider when a key is configured. They may return later with a local-only extractor and
 * a privacy note.
 *
 * Order is the tools/list order.
 */
export const CORE_READONLY_TOOLS = [
  "whoami",
  "list_boards",
  "get_board",
  "get_transcript",
] as const;

export type CoreReadonlyTool = (typeof CORE_READONLY_TOOLS)[number];

export function isCoreReadonlyTool(name: string): name is CoreReadonlyTool {
  return (CORE_READONLY_TOOLS as readonly string[]).includes(name);
}

/**
 * OAuth resource (audience) and scopes for the core profile.
 * `resourcePath` is what protected-resource metadata advertises, and what the authorize endpoint mints for a client that
 * asks for `resource=<origin>/mcp/core`. `legacyResourcePaths` are other audiences core still accepts: today `/mcp`, so a
 * token minted before the core audience existed keeps working. Set `legacyResourcePaths` to [] to require `resourcePath` exactly.
 */
export type McpCoreProfile = {
  id: string;
  /** Streamable HTTP path. */
  path: string;
  /** Path under the public origin that is this profile's OAuth resource. */
  resourcePath: string;
  /** Scopes advertised in metadata and required on the raw grant (no implicit scope). */
  scopes: readonly Scope[];
  /** Other resource paths whose tokens core accepts. */
  legacyResourcePaths: readonly string[];
};

export const MCP_CORE_PROFILE: McpCoreProfile = {
  id: "core",
  path: "/mcp/core",
  resourcePath: "/mcp/core",
  scopes: ["kritt.read"],
  legacyResourcePaths: ["/mcp"],
};

/** One Salesforce tool: its name, title, OAuth scope, MCP annotations, and what it sends outside Kritt. */
export type SfToolSpec = {
  name: string;
  title: string;
  scope: Scope;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  sends: string;
};

/**
 * The Salesforce tools (src/salesforce-tools.ts). They exist on /mcp only when KRITT_SF_ENABLED is on AND the caller is a person with a usable
 * Salesforce link, so every other caller's tool list is unchanged. Never on /mcp/core. All four are read-only and reach Salesforce.
 */
const sfReads = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
export const SF_TOOL_SPECS: readonly SfToolSpec[] = [
  { name: "sf_whoami", title: "Salesforce connection and quota", scope: "kritt.read", annotations: sfReads, sends: "Nothing is sent to Salesforce: it reads the stored link and the last quota Salesforce reported." },
  { name: "sf_search_accounts", title: "Search Salesforce accounts", scope: "kritt.read", annotations: sfReads, sends: "A read-only SOQL query with the company name you give goes to your Salesforce org, under your own Salesforce grant." },
  { name: "sf_account_overview", title: "Salesforce account overview", scope: "kritt.read", annotations: sfReads, sends: "Three read-only SOQL queries about one account id go to your Salesforce org." },
  { name: "sf_open_opportunities", title: "My open Salesforce opportunities", scope: "kritt.read", annotations: sfReads, sends: "A read-only SOQL query for opportunities you own goes to your Salesforce org." },
] as const;
// These tools store pending proposals in Kritt. They cannot approve or undo a write.
const propose = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
export const SF_PROPOSAL_SPECS: readonly SfToolSpec[] = [
  { name: "sf_propose_activity", title: "Propose logging an activity", scope: "kritt.write", annotations: propose, sends: "Read the account or contact name. The completed activity waits for your approval in Kritt." },
  { name: "sf_propose_task", title: "Propose a Salesforce task", scope: "kritt.write", annotations: propose, sends: "Read the account or contact name. The new task waits for your approval in Kritt." },
  { name: "sf_propose_opportunity", title: "Propose an opportunity update", scope: "kritt.write", annotations: propose, sends: "Read the opportunity name and the fields to change. The update waits for your approval in Kritt." },
];
export const isSfTool = (name: string, proposals = false): boolean =>
  SF_TOOL_SPECS.some((s) => s.name === name) || (proposals && SF_PROPOSAL_SPECS.some((s) => s.name === name));
