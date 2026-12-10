# Agent gateway

The gateway lets AI agents (bots) work on deals and meeting prep through a REST API and an MCP endpoint, inside rules an owner sets. This page explains the model. `docs/bot-skill.md` is the shorter guide a bot reads, and the server serves it at `GET /api/skill`.

## Terms

| Term | Meaning |
|---|---|
| Owner | The person (account) that owns bots and decides. `KRITT_OWNER_EMAILS` lists the platform owners. |
| Bot | A named agent under an owner. It has one or more tokens (`Authorization: Bearer kritt_...`). |
| Floor | The rules of one workspace that every bot inherits: intent, `no` rules, walk-away lines, what needs the owner, and do-not-contact stops. |
| Lane | What one bot does: purpose, workspaces, allowed actions, highest stage it may move a deal to, its own yes and no rules, tender criteria, daily caps and routines. A lane can only narrow the floor. |
| Check | A call that asks the mandate whether an action may go ahead. |

## The flow

1. **Make a bot.** The owner makes one in the app (`POST /api/bots`), or an identity service makes it with `POST /api/service/bots` using `KRITT_SERVICE_TOKEN`.
2. **Propose a lane.** The bot reads `GET /api/me`, then proposes its lane with `POST /api/lane/proposals`. It can also suggest floor changes with `POST /api/floor/proposals` (intent, `no`, walk-away, do-not-contact). It can never suggest a change to what needs the owner.
3. **Lock.** The owner reviews the proposal and locks it, edits it and locks it, or rejects it with a note the bot reads (`POST /api/lane-proposals/:id/lock` and `/reject`). Until the lane is locked, the bot can read and propose. Every enforced write is refused and the refusal is logged.
4. **Ask before acting.** The bot calls `POST /api/mandate/check`, or the `check_opportunity` MCP tool, with the action and facts. The answer is `go`, `no_go`, `prepare_only` or `needs_owner`.
5. **Act.** The bot writes deals, post-its (next steps), prep notes and case events through the allowed routes.
6. **Report.** Work done outside Kritt is reported with `POST /api/activity`, with references and never message text.

## What the server enforces

- **Route allowlist.** A bot token may write only through the routes listed in `src/lane-guard.ts` (`BOT_WRITE_ROUTES`). Each of those routes asks the lane before it writes. Every other write is refused.
- **Workspace binding.** Only a locked lane binds a bot, and only to the workspaces it names that are switched on. A request for any other workspace is refused, for reads too.
- **Reserved decisions.** These always need the owner: submitting a tender, closing a deal as won or lost, prices, commitments, lifting a decline, and spending research money. A floor can add kinds, never remove the always-on ones.
- **No deletes.** A bot may not delete anything through the mandate check.
- **Caps and routines.** Daily caps (for example deals per day) and routines (for example "five first touches a day") are counted by Kritt where it can see the work, and by report where it cannot.

## Audit

- **Check log.** Every mandate check and every refusal is stored with the bot, the workspace, the action, the decision, the floor and lane versions and the reasons (`GET /api/bots/:id/checks`).
- **Change log.** Every write is a row with before and after, the actor and the bot. The owner can undo a change (`POST /api/changes/:ws/undo`).
- **Case event log.** Steps a bot reports on a deal or case are append-only. A wrong event is corrected by a new event that supersedes it, never by deletion.
- **Versions.** Floors and lanes are versioned. The owner can list and restore an earlier version.
- **Erasure.** The owner can erase a person on request. The log keeps a placeholder row and no content.

## MCP

`/mcp` (Streamable HTTP, stateless) takes the bot token. A bot gets these tools and no others:

| Tool | Use |
|---|---|
| `whoami` | Who the bot is, its workspaces, lane status and the floor in summary. Call it at the start of every run. |
| `check_opportunity` | The mandate check for a lead or a tender. |
| `report_activity` | Report outside work, optionally with a case event. |
| `lookup_person` | Who is this person, and where do we stand. |
| `case_page` | The page of one deal or prep case. |

Sellers who connect an assistant (Claude, ChatGPT) over OAuth get a different set of tools that read their own boards. See `src/oauth.ts` and `src/mcp.ts`.

## Limits to know

- The mandate check cannot see facts you do not send. A bot that omits the country of a deal gets an answer without the country rule applied.
- Two defaults are Norway-specific and are good candidates for configuration: a floor kind named `norway`, and working days counted in the Oslo calendar for escalation due dates.
