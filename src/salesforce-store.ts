// Linked Salesforce accounts, one per Kritt user. Only the refresh token is stored, sealed with AES-256-GCM under KRITT_SECRETS_KEY
// (src/seal.ts) and bound to the user, the org, the Salesforce user, the instance, the login host and the app key. A row moved to
// another user, or edited, or read after the app key changed, does not open: it is treated as lost.
import type { DatabaseSync } from "node:sqlite";
import { openSecret, sealSecret } from "./seal.ts";

export type SalesforceLink = {
  userId: string;
  orgId: string;
  sfUserId: string;
  instanceOrigin: string;
  linkedAt: string;
};

export type LinkPins = { loginOrigin: string; clientId: string };

const now = () => new Date().toISOString();

export class SalesforceLinkStore {
  constructor(private db: DatabaseSync, private key: Buffer, private pins: LinkPins) {}

  private aad(l: Pick<SalesforceLink, "userId" | "orgId" | "sfUserId" | "instanceOrigin">): string {
    return JSON.stringify(["kritt-sf/v1", l.userId, l.orgId, l.sfUserId, l.instanceOrigin, this.pins.loginOrigin, this.pins.clientId]);
  }

  private row(userId: string): (SalesforceLink & { sealed: string }) | null {
    const r = this.db.prepare("SELECT user_id, org_id, sf_user, instance_origin, refresh_enc, linked_at FROM salesforce_links WHERE user_id = ?").get(userId) as Record<string, string> | undefined;
    return r ? { userId: r.user_id, orgId: r.org_id, sfUserId: r.sf_user, instanceOrigin: r.instance_origin, linkedAt: r.linked_at, sealed: r.refresh_enc } : null;
  }

  /** Whether a row exists, whether or not it still opens. Never the token. */
  meta(userId: string): SalesforceLink | null {
    const r = this.row(userId);
    if (!r) return null;
    const { sealed: _sealed, ...link } = r;
    return link;
  }

  /** A failed open normally drops the lost grant. During a merge only the merge transaction may remove it. */
  open(userId: string, { dropLost = true } = {}): { link: SalesforceLink; refresh: string } | "lost" | null {
    const r = this.row(userId);
    if (!r) return null;
    const refresh = openSecret(r.sealed, this.key, this.aad(r));
    if (!refresh) {
      if (dropLost) this.delete(userId);
      return "lost";
    }
    const { sealed: _sealed, ...link } = r;
    return { link, refresh };
  }

  put(link: Omit<SalesforceLink, "linkedAt">, refresh: string): void {
    const at = now();
    this.db
      .prepare(
        "INSERT INTO salesforce_links (user_id, org_id, sf_user, instance_origin, refresh_enc, linked_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET org_id = excluded.org_id, sf_user = excluded.sf_user, instance_origin = excluded.instance_origin, refresh_enc = excluded.refresh_enc, updated_at = excluded.updated_at",
      )
      .run(link.userId, link.orgId, link.sfUserId, link.instanceOrigin, sealSecret(refresh, this.key, this.aad(link)), at, at);
  }

  /** A rotated refresh token for the same link. */
  rotate(link: SalesforceLink, refresh: string): void {
    this.db.prepare("UPDATE salesforce_links SET refresh_enc = ?, updated_at = ? WHERE user_id = ?").run(sealSecret(refresh, this.key, this.aad(link)), now(), link.userId);
  }

  delete(userId: string): boolean {
    return Number(this.db.prepare("DELETE FROM salesforce_links WHERE user_id = ?").run(userId).changes) > 0;
  }

  /** Every linked Kritt user id (for the eligibility sweep). */
  userIds(): string[] {
    return (this.db.prepare("SELECT user_id FROM salesforce_links").all() as { user_id: string }[]).map((r) => r.user_id);
  }
}
