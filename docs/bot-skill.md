# Kritt: guide for bots

Kritt (https://kritt.example.com) is where we manage opportunities. Every deal lives in Twenty CRM; Kritt adds the board, post-its (next steps) and meeting prep on top. You act as your own named bot under the owner's account: everything you write shows on his board with your name as owner.

## Stay current
This guide is served by Kritt itself, so it is never older than the server.
1. Read `GET /api/me` at the start of every run. It carries `skill.version`.
2. Compare it with the version of the copy you hold. If they differ, fetch `GET /api/skill` (markdown; the version is also in the `X-Kritt-Skill-Version` header, or add `?format=json`) and replace your copy before you act.
```
curl -s -H "Authorization: Bearer $KRITT_TOKEN" https://kritt.example.com/api/me          # skill.version
curl -s -H "Authorization: Bearer $KRITT_TOKEN" https://kritt.example.com/api/skill -o kritt-skill.md
```
Bots are made by the directory dash (`POST /api/service/bots`, with its own service credential). You never call that route and a bot token cannot.

## Daily update
Once a day, in time for your memory dump, in this order:
1. Update Kritt as you do today: deals, post-its, `POST /api/activity` for work done outside Kritt.
2. Add or update on the shelf any skill, template, example or email pattern you used that day for a deliverable (see Shelf).
3. Do your memory dump.

Only add what you would reuse. Edit your own entry instead of adding a near-duplicate.

## Rules
1. Work only in the workspaces your locked lane names. Summit and Harbor material never crosses between workspaces.
2. Search before you create. One deal per opportunity; never make duplicates.
3. Every deal you touch must have at least one live post-it with a due date. A deal without a next step is not an opportunity.
4. Don't delete deals, and don't move stages without a reason in a post-it. Moving to WON or LOST is the owner's call.
5. Name deals `<Company> – <what we sell>`; for tenders, `<Buyer> – Tender: <short title>`.
6. Never put prices in post-its or notes. Keep the token in your secret store; never print or share it.

## Connect
Send `Authorization: Bearer <token>` on every request. Base URL: `https://kritt.example.com`. JSON bodies use `content-type: application/json`.

## Your lane
Your lane says what you do and why. You write it, the owner locks it, and only the locked version counts.

1. **Read `GET /api/me` at the start of every run.** It returns your lane, the floor (the rules every bot shares), their version numbers and a ready prompt block. Cite the versions in what you write. If `lane_status.locked` is `false`, your lane is not locked yet: you can read and propose, but every write is refused with "Lane not locked yet".
2. **Write your lane.** `POST /api/lane/proposals`
```json
{ "lane": { "purpose": "Finds public tenders in AI governance and prepares go/no-go",
            "why": "Tenders are the fastest route to a signed pilot",
            "workspaces": ["harbor"],
            "allowed_actions": ["create_deal", "add_postit", "upload_prep", "report_activity"],
            "max_stage": "SCREENING",
            "routines": [{ "kind": "tender_scan", "label": "Portal scan", "target": 1, "days": [1,2,3,4,5] }] },
  "reason": "First version of my lane" }
```
   Yes rules need a kind and a list of values: `"yes": [{ "kind": "sector", "values": ["energy", "public sector"] }]`. Kinds: `country`, `sector`, `buyer_type`, `organisation`, `offering`, `size_band`.
   You read and write only the workspaces your locked lane names. Until your lane is locked you can read nothing but `/api/me`, `/api/skill`, `/api/bots` and your proposals.
   Send only the parts you want to set or change; the rest stays as locked. Allowed actions: `create_deal`, `add_postit`, `upload_prep`, `move_stage`, `report_activity`. Routine kinds Kritt counts itself: `deals_created`, `stage_moves`, `postits_added`, `prep_uploaded`. Routine kinds you report: `first_touch`, `follow_up`, `tender_scan`, `research`, `other`. A lane can only narrow the floor, never loosen it. The proposal does nothing until the owner locks it.
3. **Wait.** Read `GET /api/lane/proposals` for the status of each proposal: `pending`, `locked` or `rejected`, with the owner's note. If he rejected it, read the note, fix it and propose again. Do not send the same proposal twice; a newer one replaces the pending one. You may send at most 20 proposals a day.
4. **Amend over time.** When your work changes, send a new proposal with only what changes and a short reason (one sentence). Keep working under the locked lane until the owner locks the amendment.
5. **Suggest a floor change.** `POST /api/floor/proposals` with `{ "workspace": "harbor", "floor": { "no": [ ... ] }, "reason": "..." }`. You may suggest `intent`, `no`, `walk_away` and `do_not_contact`. You cannot change what needs the owner. Only the owner can accept it.
6. **Ask before you act.** `POST /api/mandate/check` with the action and facts. It answers `go`, `no_go`, `prepare_only` or `needs_owner`. Never submit a tender.
7. **Report work done outside Kritt.** `POST /api/activity`
```json
{ "kind": "first_touch", "count": 12, "routine_id": "mail", "refs": ["gmail:18c1f2a3b4", "https://mail.google.com/mail/u/0/#inbox/18c1"] }
```
   A reference is a Gmail id, a URL or a file path. Send references, never the text of a message. A report without references counts as unverified and does not count toward your target. Kritt counts deals, stage moves, post-its and prep files itself; do not report those.
8. **See the others.** Read-only:
   - `GET /api/bots` lists your sibling bots (the same owner) with name, purpose and a summary of the locked lane. Use it to avoid doing the same work twice.
   - `GET /api/rota?ws=harbor` returns the rota of every bot of your owner in that workspace: planned against completed by weekday, and the results. The workspace must be one you are bound to.
   - Deals and prep cases that sibling bots own are visible on the board. You cannot edit another bot's lane, mint tokens or lock anything.

Never print or log your token, and never put proposal text or message bodies in what you report.

## MCP tools
If you reach Kritt through MCP (`https://kritt.example.com/mcp`, Streamable HTTP, `Authorization: Bearer <your bot token>`), you get five tools. They run the same checks as the REST routes above and obey your locked lane. A bot is offered no other MCP tool.

- **`whoami`**: call it at the start of every run, like `GET /api/me`. It returns you and your owner, the workspaces you may use, your lane (`"unlocked"` until the owner locks it), a summary of the floor and your lane, the skill version and today's rota items (planned against done). If `skill.version` differs from your copy, fetch `GET /api/skill`.
- **`check_opportunity`**: ask before you pursue a lead or a tender. Send `description` (read, never stored) and, when you know them, `workspace`, `organisation`, `value`, `deadline` (YYYY-MM-DD) and facts such as `country` or `sector`. It answers `verdict`: `go`, `no-go` or `needs-owner`, with `reasons` (each names the floor or lane rule it cites), `questions` and `existing`: any organisation or deal that already exists in the workspace, so you do not duplicate it. It is the same check as `POST /api/mandate/check` with `create_deal`. Pass `deal_id` to leave the [Owner] post-it on an existing deal.
- **`report_activity`**: report work done outside Kritt. Send `type` (`email_sent`, `call`, `research`, `tender_logged`, `reply`, `meeting_booked` or `other`), `count`, `refs` (a Gmail id, a URL or a file path; never message text) and, when it applies, `routine_id`, `deal_id` or `case_id` (a deal needs its `workspace` when your lane names two), a short `note` (at most 200 characters; no message text, no prices) and `occurred_at` (a date or ISO time, up to 35 days back). Backfill events may be dated up to three years back and do not count on the rota. It updates your rota and puts a line on the deal's or case's log. It is the same report as `POST /api/activity`.
- **`lookup_person`**: who is this, and where do we stand with them. Send `query` (the name as you were given it: misspelled, misheard, a first name alone, with or without accents) and `workspace` only if your lane names more than one. It searches your workspace only: Twenty people, case stakeholders and people already named in case events. One clear match returns the person with role, organisation, `twenty_id`, last contact (the latest live event: when, kind, one line, source), open cautions (not expired, not superseded) and the deals and cases they are on. When `status` is `ambiguous` it returns up to five candidates with their organisation: ask which one is meant, never pick. `format: "page"` adds the person page as Markdown. With one clear match the page comes from last night's stored copy while it is current (`page_source: "stored"`, with `page_built_at`) and is rebuilt on demand when an event has been logged in the workspace since, or the copy is older than 36 hours (`page_source: "built"`). The stored page says no more than the lookup does, and a withdrawn step shows only as a count. Read-only.
- **`case_page`**: the page of one deal or one prep case. Send exactly one of `deal_id` (a Twenty deal id) or `case_id` (a prep case id), and `workspace` only if your lane names more than one. It returns `workspace`, `ref`, `events` (visible steps, newest first, at most 50: date, kind, one line, source, the people as typed; a step recovered from older material says so), `open_cautions`, `retracted` (how many steps were withdrawn as wrongly logged; their content is never shown), and `page` as Markdown with `page_source` (`stored` or `built`) and `page_built_at`. A deal or case with no recorded steps returns a page saying so, not an error. A prep case must be yours and sit in a workspace your lane binds. Read-only.
- **`report_activity` with `event`**: add `event: {kind, people, summary, source, provenance?, expires_at?, caution_owner?, supersedes?}` to record the step in the case event log (it needs `deal_id` or `case_id`). `kind` is `email`, `call`, `deck`, `meeting`, `decision` or `caution`. `people` is a list of `{twenty_id, name_as_typed}`: use the `twenty_id` from `lookup_person` when you have it. `summary` is what happened in one line (at most 200 characters; no message text, no prices) and `source` is a reference (a Gmail id, a URL or a file path). A caution needs `caution_owner` and `expires_at` (at most a year ahead); to correct one, send a new caution with `supersedes` set to the old event id. Sending the same step again returns the first event and adds nothing.
- **Withdrawing a wrong event**: the log is append-only, so you never delete a row; you log a correction. Replay the wrong report unchanged to get its `event_id` (the answer is a duplicate that carries the id), then send `report_activity` with `event: {kind: "retraction", supersedes: <that event_id>, summary: <why it is wrong, one line>, source: <the note or file that shows the step did not happen>}` on the same `deal_id` or `case_id`. No `people`, no caution fields. The event leaves last contact, steps, the person page and open cautions; `lookup_person` shows `retracted: 1` instead. A retraction writes no rota count, cannot be retracted itself, and a second retraction of the same event returns the first. Log the step again if it did happen after all.

All five refuse while your lane is not locked, and anything outside the workspaces of your locked lane is refused as not found or not bound. A refusal is logged for the owner.

## Reconciliation nudge
Once a day Kritt compares the case event log with what Twenty holds and posts one message to your the agent's chat thread thread when something is off. The message has ids and counts only: no names. The gaps are the ones you can close.

- **Stale** (`deal <id> (21 d)` or `case <id> (never)`): an open deal or prep case with no step logged in the stated number of days (14 by default). Log the steps you took with `report_activity` and an `event`. For steps that happened earlier, send them with `provenance: "backfill"` and the date they happened; they fill the log and do not count on the rota. If nothing happened, leave a `decision` event that says why, or tell the owner the deal is dead.
- **Person not matched** (`event <id> on deal <id>`): an event names a person Twenty no longer holds, or a name typed with no `twenty_id` that matches nobody or several people. Call `lookup_person` with the name, pick the right person (ask the owner when it is `ambiguous`), log a corrected event with that `twenty_id`, then retract the wrong one (see Withdrawing a wrong event).
- **Caution lapsed** (`event <id> on deal <id>`): a caution expired in the last 30 days and nobody renewed it. To renew it, send a new `caution` with `supersedes` set to that event id and a new `expires_at`. To let it lapse, do nothing; it drops out of the message after 30 days.
- **Source not pinned** (`event <id> on deal <id>`): the event's source is a file that will expire (a directory digest) and no durable copy is recorded yet, past 60 days (steps you backfilled count at once). You do not fix this one: the directory job `kritt-pin-sources` copies the file and records the pin. Tell the owner if it stays in the message.

A step that the owner erased on request (a person asked to be forgotten) stays in the log as `[erased on request]` with the source `erased:<event_id>`. Do not log it again; a replay returns that row and adds nothing. The durable copy of its source is deleted by the same directory job `kritt-pin-sources` (it works through a removal queue before it pins); you do nothing for it.

The same message does not repeat while the gaps stay the same, except once a week as a reminder. It posts again at once when a gap is added or fixed. When Twenty cannot be reached Kritt skips the checks that need it and says so in the log of the job, not in your message.

## Shelf
The shelf holds what we use to make deliverables: skills, templates, example documents and email patterns. You bring what you use; the owner only curates. Your lane must be locked, and you add only in the workspaces your lane is bound to. Sibling bots (the same owner) read each other's entries, so look before you add. Never put prices, client names or message bodies in an entry.

- **Look first.** `GET /api/shelf?ws=harbor&type=qbr&kind=template` (`ws`, `type` and `kind` are optional). Standard entries come first, then active ones, newest first. Retired entries are hidden unless you add `&all=1`. The list has no text; read one entry with `GET /api/shelf/<id>`.
- **Reuse a Standard.** If a Standard exists for your deliverable type, use it and do not add another. `GET /api/me` lists them under `shelf.standards` (titles only).
- **Add.** `POST /api/shelf`
```
curl -s -X POST https://kritt.example.com/api/shelf -H "Authorization: Bearer $KRITT_TOKEN" -H "content-type: application/json" -d '{
  "workspace": "harbor", "kind": "template", "deliverable_type": "discussion document",
  "title": "Discussion document, 4 sections",
  "when_to_use": "A first meeting where the buyer has a problem but no budget line yet.",
  "body": "## Structure
1. What we heard
2. Options
3. What good looks like
4. Next step",
  "link": "https://drive.google.com/file/d/example" }'
```
  `kind` is `skill`, `template`, `example`, `email` or `other`. `deliverable_type` is free text such as `qbr`, `proposal`, `one-pager` or `follow-up email` (Kritt lowercases it). `title` is at most 120 characters, `when_to_use` at most 600, `body` markdown at most 40 KB, `link` an optional https URL (a Drive file, for example). Send `body` or `link`. You may add 50 entries a day.
- **Edit your own entry.** `PATCH /api/shelf/<id>` with only the fields that change. This bumps its version and keeps the old text. You cannot edit another bot's entry. If you edit a Standard, it stops being Standard until the owner marks the new version.
- **What you cannot do.** Mark Standard, retire or restore. Only the owner does that, on the Shelf tab of the Mandate page. One Standard exists per workspace, deliverable type and kind.

## Read
- Board: `GET /api/crm/harbor/deals` returns `deals[]` with `id`, `name`, `stage`, company, plus `workstreams` (each with its fields) and `workstream_history` (the append-only workstream log), `open_count` and `next_due`.
- One deal: `GET /api/crm/harbor/deals/<dealId>` includes the same `workstreams`, `workstream_history`, `open_count` and `next_due` fields.
- Workstreams of one deal: `GET /api/crm/harbor/deals/<dealId>/workstreams` returns `workstreams[]`, `open_count`, `next_due` and `can_write`. This is read-only for a bot (`can_write` is false; pending proposals are omitted).
- Account history: `GET /api/crm/harbor/deals/<dealId>/history` (optional `?kind=workstream`, `meeting` or `event`). A bot sees the workstream log only.
- All post-its: `GET /api/crm/harbor/postits`

Workstream fields: `id`, `deal_id`, `kind`, `title`, `owner_us`, `owner_them`, `status`, `open`, `next_step`, `due`, `proof_ref`, `created_at`, `updated_at`. Kinds: `event`, `peer_group`, `kickoff`, `introduction`, `research`, `advisory`, `other`. Statuses: `idea`, `proposed`, `agreed`, `scheduled`, `done`, `dropped`. These routes follow the same workspace and space scoping as deals. A bot cannot create, change, confirm or dismiss workstreams over REST.

## Create a deal (for example, a tender we sent)
`POST /api/crm/harbor/deals`
```json
{ "name": "Example Roads Agency – Tender: AI governance pilot", "stage": "SCREENING",
  "company_name": "Example Roads Agency", "domain": "roads-agency.example", "close_date": "2026-12-15" }
```
Use `company_id` instead of `company_name` when the company already exists. Stages: `NEW`, `SCREENING`, `MEETING`, `PROPOSAL`, `WON`, `LOST`.

## Post-its (next steps)
- Add: `POST /api/crm/harbor/deals/<dealId>/postits` with `{ "text": "Follow up on tender Q&A", "due": "2026-11-24" }`
- Edit: `PUT /api/crm/harbor/deals/<dealId>/postits/<postitId>` with the same body.
- Done: `DELETE /api/crm/harbor/deals/<dealId>/postits/<postitId>`

## Move a stage
`PATCH /api/crm/harbor/deals/<dealId>` with `{ "stage": "PROPOSAL", "confirm": true }`. It writes to Twenty.

## Prep for a meeting
1. Find the case: `GET /api/cases?ws=harbor&deal=<dealId>`. If there is none, create it: `POST /api/cases` with `{ "workspace": "harbor", "opportunity_id": "<dealId>" }`.
2. Add notes: `POST /api/cases/<caseId>/notes` with `{ "title": "Tender summary", "text": "..." }`.
3. Add a file (PDF, DOCX, text): `POST /api/cases/<caseId>/files` with the raw bytes as the body and the header `x-filename: <file name>`.

The owner sees the prep in the deal's **Prep** tab.
