// Owner-only account merge: POST /api/admin/users/merge moves every owned row, suspends the source, writes an audit row.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { MOVED_TABLES, REVOKED_TABLES } from "../src/user-merge.ts";

const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: path.join(mkdtempSync(path.join(tmpdir(), "kritt-merge-")), "kritt.sqlite"),
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "closed",
    KRITT_OWNER_EMAIL: "",
    KRITT_OWNER_PASSWORD: "",
    KRITT_OWNER_EMAILS: "owner@example.com",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
  }),
);
const port = await app.listen(0);
const base = `http://127.0.0.1:${port}`;
const store = app.store;
const db = store.database;
const PASSWORD = "long-password-1";

test.after(async () => {
  await app.close();
});

async function signIn(email: string) {
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  if (login.status === 200) {
    const consent = await fetch(`${base}/api/me/consent`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
    assert.equal(consent.status, 200);
  }
  return { status: login.status, cookie };
}

async function merge(cookie: string, body: unknown) {
  const res = await fetch(`${base}/api/admin/users/merge`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
}

const count = (sql: string, ...args: string[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);

/** One user with something in every table that has a user column, plus rows that hang off a board and a case. */
function seedUser(email: string) {
  const user = store.createUser(email, email.split("@")[0], PASSWORD);
  const board = store.createBoard(user.id, { opportunity_name: `${email} deal` });
  store.createBoard(user.id, { opportunity_name: `${email} deal 2` });
  const c = store.cases.create(user.id, { workspace: null, company_id: null, opportunity_id: null, title: "Prep", company_name: "Acme", language: "en" });
  db.prepare("INSERT INTO case_files (id, case_id, filename, type, size, text, created_at) VALUES (?, ?, 'a.txt', 'text', 1, 'x', ?)").run(`cf_${email}`, c.id, new Date().toISOString());
  db.prepare("INSERT INTO case_models (id, case_id, version, json, created_by, created_at) VALUES (?, ?, 1, '{}', 'test', ?)").run(`cm_${email}`, c.id, new Date().toISOString());
  db.prepare("INSERT INTO station_state (board_id, json, updated_at) VALUES (?, '{}', ?)").run(board.id, new Date().toISOString());
  db.prepare("INSERT INTO board_prep (board_id, filename, text, plan, created_at) VALUES (?, 'p.txt', 'prep', 'plan', ?)").run(board.id, new Date().toISOString());
  store.createToken(user.id, "bot");
  store.crmAudit({ user_id: user.id, board_id: board.id, workspace: "w", method: "GET", record_type: "company", record_ids: ["1"], ok: true });
  db.prepare("INSERT INTO oauth_clients (id, name, redirect_uris, created_at) VALUES (?, 'Claude', '[]', ?) ON CONFLICT DO NOTHING").run("client-1", new Date().toISOString());
  db.prepare("INSERT INTO oauth_grants (id, client_id, user_id, scope, resource, created_at) VALUES (?, 'client-1', ?, 'kritt', 'r', ?)").run(`g_${email}`, user.id, new Date().toISOString());
  db.prepare("INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, scope, resource, expires_at) VALUES (?, 'client-1', ?, 'u', 'c', 's', 'r', ?)").run(`code_${email}`, user.id, new Date().toISOString());
  db.prepare("INSERT INTO mcp_audit (at, user_id, client, tool, board_id, ok) VALUES (?, ?, 'Claude', 't', ?, 1)").run(new Date().toISOString(), user.id, board.id);
  return { user, board };
}

test("every table with a user or owner column is covered by the merge", () => {
  const covered = new Set([...MOVED_TABLES, ...REVOKED_TABLES].map((entry) => `${entry.table}.${entry.column}`));
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((row) => row.name);
  const found: string[] = [];
  for (const table of tables) {
    for (const col of db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]) {
      if (/^((.+_)?(user|owner)_id|user|owner)$/.test(col.name)) found.push(`${table}.${col.name}`);
    }
  }
  const seen = [...covered].filter((entry) => /^((.+_)?(user|owner)_id|user|owner)$/.test(entry.split(".")[1]));
  assert.ok(found.length >= seen.length, "the scan found the known columns");
  const missing = found.filter((entry) => !covered.has(entry));
  assert.deepEqual(missing, [], `new table with a user column is not covered by src/user-merge.ts: ${missing.join(", ")}`);
  // A column the scan's name rule cannot see (created_by, actor_id) is listed on purpose: it must still exist.
  for (const entry of covered) {
    const [table, column] = entry.split(".");
    assert.ok((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column), `${entry} no longer exists; remove it from the registry`);
  }
});

test("guards: non-owner 403, same user 400, unknown 404, missing emails 400", async () => {
  store.createUser("owner@example.com", "Owner", PASSWORD);
  store.createUser("plain@example.com", "Plain", PASSWORD);
  store.createUser("guard-a@example.com", "A", PASSWORD);
  const owner = await signIn("owner@example.com");
  const plain = await signIn("plain@example.com");
  assert.equal((await merge("", { from_email: "guard-a@example.com", to_email: "plain@example.com", confirm: true })).status, 401);
  assert.equal((await merge(plain.cookie, { from_email: "guard-a@example.com", to_email: "plain@example.com", confirm: true })).status, 403);
  assert.equal((await merge(owner.cookie, { from_email: "guard-a@example.com", to_email: "Guard-A@example.com ", confirm: true })).status, 400);
  assert.equal((await merge(owner.cookie, { from_email: "guard-a@example.com" })).status, 400);
  assert.equal((await merge(owner.cookie, { from_email: "nobody@example.com", to_email: "guard-a@example.com", confirm: true })).status, 404);
  assert.equal((await merge(owner.cookie, { from_email: "guard-a@example.com", to_email: "nobody@example.com", confirm: true })).status, 404);
  assert.equal(store.userByEmail("guard-a@example.com")?.status, "active");
});

test("dry run answers 409 with counts and moves nothing", async () => {
  const from = seedUser("dry-from@example.com");
  const to = seedUser("dry-to@example.com");
  const owner = await signIn("owner@example.com");
  await signIn("dry-from@example.com");
  const res = await merge(owner.cookie, { from_email: "dry-from@example.com", to_email: "dry-to@example.com" });
  assert.equal(res.status, 409);
  assert.equal(res.json.dry_run, true);
  assert.deepEqual(res.json.moves, { boards: 2, case_notes: 0, bots: 0, mandate_checks: 0, bot_activity: 0, case_events: 0, reconcile_posts: 0, erasure_log: 0, event_source_pins: 0, lane_proposals: 0, shelf_entries: 0, "shelf_entries.added_by_user_id": 0, shelf_versions: 0, cases: 1, deal_cases: 0, deal_origin: 0, rehearsals: 0, live_meetings: 0, person_corrections: 0, workstream_proposals: 0, workstreams: 0, workstream_changes: 0, api_tokens: 1, oauth_grants: 1, oauth_codes: 1, crm_audit: 1, mcp_audit: 1, change_log: 0, ask_usage: 0 });
  assert.deepEqual(res.json.travels_with, { sessions: 0, items: 0, events: 0, station_state: 1, board_prep: 1, crm_notes: 0, case_files: 1, case_scripts: 0, rehearsal_turns: 0, case_models: 1, business_case: 0, case_attendees: 0 });
  assert.deepEqual(res.json.revoked, { auth_sessions: 1, derived_pages: 0, pin_removals: 0, space_members: 0, workspace_partners: 0, meeting_briefs: 0, salesforce_links: 0 });
  assert.equal((await merge(owner.cookie, { from_email: "dry-from@example.com", to_email: "dry-to@example.com", confirm: "yes" })).status, 409);
  assert.equal(count("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?", from.user.id), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?", to.user.id), 2);
  assert.equal(store.userByEmail("dry-from@example.com")?.status, "active");
});

test("confirm moves every owned row, suspends the source, revokes its sessions and audits", async () => {
  const from = seedUser("move-from@example.com");
  const to = seedUser("move-to@example.com");
  const owner = await signIn("owner@example.com");
  const fromLogin = await signIn("move-from@example.com");
  const fromBefore = store.countForUser(from.user.id);
  const fromToken = store.createToken(from.user.id, "second").token;

  const res = await merge(owner.cookie, { from_email: "move-from@example.com", to_email: "move-to@example.com", confirm: true });
  assert.equal(res.status, 200);
  assert.equal(res.json.merged, true);
  assert.deepEqual(res.json.kept_on_source, {});

  for (const { table, column } of MOVED_TABLES) {
    assert.equal(count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, from.user.id), 0, `${table} left on source`);
  }
  assert.equal(count("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?", to.user.id), 4);
  assert.equal(count("SELECT COUNT(*) AS n FROM cases WHERE owner_id = ?", to.user.id), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?", to.user.id), 3);
  assert.equal(count("SELECT COUNT(*) AS n FROM oauth_grants WHERE user_id = ?", to.user.id), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = ?", to.user.id), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM crm_audit WHERE user_id = ?", to.user.id), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM mcp_audit WHERE user_id = ?", to.user.id), 2);
  // Board and case children followed their parents, untouched.
  const toBoards = store.listBoards(to.user.id).map((b) => b.id);
  assert.ok(toBoards.includes(from.board.id));
  assert.equal(count("SELECT COUNT(*) AS n FROM station_state WHERE board_id = ?", from.board.id), 1);
  assert.equal(count("SELECT COUNT(*) AS n FROM board_prep WHERE board_id = ? AND text = 'prep'", from.board.id), 1);
  assert.equal(store.cases.countFor(to.user.id).case_files, 2);
  assert.equal(store.cases.countFor(to.user.id).case_models, 2);
  assert.equal(store.countForUser(to.user.id).boards, 4);
  assert.equal(fromBefore.boards, 2);

  // The source is suspended, signed out, and cannot come back by any route.
  assert.equal(store.userByEmail("move-from@example.com")?.status, "suspended");
  assert.equal(count("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?", from.user.id), 0);
  const me = await fetch(`${base}/api/boards`, { headers: { cookie: fromLogin.cookie } });
  assert.equal(me.status, 401);
  assert.equal((await signIn("move-from@example.com")).status, 401);
  assert.equal(store.userByToken(fromToken)?.id, to.user.id);
  assert.throws(() => store.decideAccess(from.user.id, "approve", "owner@example.com"), /merged/);
  assert.throws(() => store.requestAccess(from.user.id, "let me in"), /merged/);
  const oidc = store.upsertOidcUser({ sub: "sub-from", email: "move-from@example.com", name: "x", isOwner: true });
  assert.equal(oidc.status, "suspended");
  // The target is still active and untouched on its own consent.
  assert.equal(store.userByEmail("move-to@example.com")?.status, "active");

  // Audit row: who, which accounts, counts. No content.
  const audit = db.prepare("SELECT * FROM admin_audit WHERE from_email = ?").all("move-from@example.com") as Record<string, string>[];
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_email, "owner@example.com");
  assert.equal(audit[0].to_email, "move-to@example.com");
  assert.equal(audit[0].action, "merge_users");
  assert.equal(JSON.parse(audit[0].counts_json).moves.boards, 2);
  assert.doesNotMatch(JSON.stringify(audit[0]), /move-from@example.com deal|prep|plan/);

  // Running it again targets a suspended account that owns nothing: it still works and moves zero rows.
  const again = await merge(owner.cookie, { from_email: "move-from@example.com", to_email: "move-to@example.com", confirm: true });
  assert.equal(again.status, 200);
  assert.equal(again.json.moves.boards, 0);
});

test("collision rule: a row that would break a unique key stays with the source, the target row wins", async () => {
  const from = seedUser("coll-from@example.com");
  const to = seedUser("coll-to@example.com");
  store.createToken(from.user.id, "shared-label");
  store.createToken(to.user.id, "shared-label");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS test_token_label ON api_tokens(user_id, label) WHERE label = 'shared-label'");
  try {
    db.prepare("UPDATE users SET consent_version = 'target-version', mcp_transcripts = 0 WHERE id = ?").run(to.user.id);
    db.prepare("UPDATE users SET consent_version = 'source-version', mcp_transcripts = 1 WHERE id = ?").run(from.user.id);
    const owner = await signIn("owner@example.com");
    const res = await merge(owner.cookie, { from_email: "coll-from@example.com", to_email: "coll-to@example.com", confirm: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.kept_on_source, { api_tokens: 1 });
    assert.equal(count("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ? AND label = 'shared-label'", to.user.id), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ? AND label = 'bot'", to.user.id), 2);
    assert.equal(count("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?", to.user.id), 4);
    const row = db.prepare("SELECT consent_version, mcp_transcripts FROM users WHERE id = ?").get(to.user.id) as { consent_version: string; mcp_transcripts: number };
    assert.equal(row.consent_version, "target-version");
    assert.equal(row.mcp_transcripts, 0);
  } finally {
    db.exec("DROP INDEX IF EXISTS test_token_label");
  }
});

test("the merge is one transaction: a failure part-way leaves everything in place", async () => {
  const from = seedUser("atomic-from@example.com");
  const to = seedUser("atomic-to@example.com");
  const owner = await signIn("owner@example.com");
  db.exec("CREATE TRIGGER test_block_audit BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  try {
    const res = await merge(owner.cookie, { from_email: "atomic-from@example.com", to_email: "atomic-to@example.com", confirm: true });
    assert.equal(res.status, 500);
  } finally {
    db.exec("DROP TRIGGER test_block_audit");
  }
  assert.equal(count("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?", from.user.id), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?", to.user.id), 2);
  assert.equal(store.userByEmail("atomic-from@example.com")?.status, "active");
});
