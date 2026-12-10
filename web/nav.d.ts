export const WS_LABEL: Record<string, string>;
export function topbar(
  active: string,
  ws: string,
  workspaces?: string[],
  extra?: string,
  opts?: { owner?: boolean; pending?: number; collapsible?: boolean; sticky?: boolean },
): string;
export function setNavProposals(count?: number): void;
export function setNavUser(user: { owner?: boolean; scoped?: boolean; name?: string; email?: string } | null | undefined, pending?: number): void;
