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
