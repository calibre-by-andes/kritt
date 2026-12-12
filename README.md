# Kritt

Kritt is a conversation whiteboard for sellers, and a gateway that lets AI agents work in your CRM inside rules you set.

It has two parts.

1. **The meeting board.** Kritt listens to a sales conversation (an uploaded recording or a live session) and fills a board while people talk: the goal, the problems, what a fix must do, the value, who decides and the plan. Every line keeps a verbatim quote, a timestamp and a change history. The seller sees evidence, a score for each factor of a sales methodology with the weakest one marked, and one to three questions to ask next. The client sees none of that: the client page is built on the server from buyer language only.
2. **The agent gateway.** AI agents (bots) read and write deals through a REST API and an MCP (Model Context Protocol) endpoint. Each bot works inside a **lane** that its owner locks, on top of a **floor** of rules every bot in a workspace shares. A bot asks before it acts. The server blocks actions outside the lane and logs every refusal and change.

> Status: pre-1.0 and not audited. Read `SECURITY.md` before you host it for other people.

## Why Kritt

- **A harness, not a list of skills.** Skills are pre-built prompts you trigger one at a time. Kritt keeps state, runs on a schedule and enforces limits, so agents can work on their own.
- **Knows what you sell.** Your sell profile and offerings ground every suggestion and every agent action.
- **Live meeting coach.** It suggests the next best thing to say during the call, based on the deal's business case.
- **Proactive agents.** Weekly mandates and rotas let agents prospect and follow up on their own, within a scope you set.
- **Governed writes.** A person approves every agent write, or can undo it. Spend caps switch an agent off.
- **Open and portable.** Open source and self-hostable. Works with any CRM (Twenty today; Salesforce in beta, read-only) and with any agent. No Claude Enterprise needed.

### What you can run here

This repository includes [sell profiles](src/sell-profile.ts), the [live coach](src/coach.ts), [mandates](web/mandate.js) and the [rota](web/rota.html). Connect your agent through MCP or the REST API. Schedule it in its own app and check planned and completed work on Kritt’s rota. Spend caps cover Ask Kritt and the live coach.

Kritt stores deals in [Twenty](https://twenty.com). For deal fields such as stage and next step, you can approve an agent’s proposal before saving or undo an edit within 30 days. The Salesforce beta reads accounts and open opportunities.

The `get_crm_update` MCP tool prepares a meeting update for any CRM. Review it before using your agent’s own connector to save it. Kritt can’t undo changes made through another connector.

Kritt is not affiliated with Salesforce.

## Run it locally with mocks

You need Node 22 or newer. You do not need any API key.

```bash
cp .env.example .env
npm ci
npm run samples
npm start
```

Open <http://localhost:8787>. On first boot Kritt creates a local seller from `DEMO_EMAIL` and `DEMO_PASSWORD` in `.env`. That account exists only in `./data/kritt.sqlite`. Turn it off with `KRITT_SEED_DEMO=0`.

With `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY` empty, the language model and the speech-to-text service are in-process fakes, and the HTTP path is the same as with real providers:

| Step | Mock | Real |
|---|---|---|
| Speech, upload | The file name picks a fixture (`atelier`, `verksted` or `studio`). The bytes are not heard. | ElevenLabs Scribe, or Azure AI Speech with `KRITT_STT_PROVIDER=azure`. |
| Speech, live | Audio frames clock a role-play fixture. | Scribe realtime. |
| Board updates | A rule extractor that may only quote the transcript. | Claude, through the Anthropic API. |

`GET /api/health` reports `llm` and `stt` as `mock` or the real provider. `KRITT_FORCE_MOCK=1` keeps the fakes even when keys are present. The tests use it.

To try the board: sign in, create a board, upload `web/samples/atelier.wav`, and read the transcript and the board that follow. The fixtures in `fixtures/` are fictional role-plays in Norwegian and English.

```bash
npm test
npm run typecheck
```

## Workspaces

A workspace is a wall. It has its own CRM (a Twenty workspace), people, deals, bots and shelf, and nothing crosses it. Workspaces come from configuration, not from code: set `KRITT_WORKSPACES_FILE` to a file shaped like `config/workspaces.example.json`, or `KRITT_WORKSPACES` to a comma list of ids. With neither, two fictional workspaces (`harbor` and `summit`) exist so a fresh checkout runs. See `docs/workspaces.md`.

## Sales methodology

Kritt checks a conversation against a **method pack**. The default is **AndesSelling**: four factors (Fit, Value, Power and Plan), three questions each, after a short opening on the goal and the problems. Every board item is filed under fixed intents, and a pack is a JSON view over them, so a workspace or a single deal can change method without losing evidence. You can use the small example (`three-questions`) or write your own pack, including one for a method you hold a licence for. Kritt ships no pack for a licensed method. See `docs/method-packs.md`.

## Agent gateway

An agent gets a **bot token** (`Authorization: Bearer kritt_...`). With that token:

- **Lane and floor.** The bot proposes its lane (`POST /api/lane/proposals`): its purpose, the workspaces it works in, the actions it may take (`create_deal`, `add_postit`, `upload_prep`, `move_stage`, `report_activity`, and more), its own yes and no rules, daily caps and routines. The owner reviews the proposal and locks it. Only the locked version counts. A lane can only narrow the floor, never widen it.
- **Mandate check.** Before it acts, the bot calls `POST /api/mandate/check` (or the `check_opportunity` MCP tool) and gets one of `go`, `no_go`, `prepare_only` or `needs_owner`. What the floor reserves for the owner, such as prices, commitments, closing a deal as won or lost and submitting a tender, never comes back as `go`.
- **Server-side enforcement.** A bot token may write only through an allowlist of routes, and each of those routes asks the lane before it writes (`src/lane-guard.ts`). A bot is bound to the workspaces its locked lane names. Everything else is refused with a 403 or 404.
- **Audit.** Every check and every refusal goes to a check log. The change log records before and after values. The owner can undo deal edits such as a stage change. Activity reports and case files stay outside Undo. Work done outside Kritt is reported with `POST /api/activity` and references (a mail id, a URL, a file path), never message text. A report without references does not count toward a target.
- **MCP.** `/mcp` (Streamable HTTP) offers the bot the tools `whoami`, `check_opportunity`, `report_activity`, `lookup_person` and `case_page`. They run the same checks as the REST routes.

`docs/bot-skill.md` is the guide a bot reads. The server serves it at `GET /api/skill`. `docs/agent-gateway.md` explains the model and the route list for people who build on it.

## Layout

| Path | What is there |
|---|---|
| `src/` | The server (Node and TypeScript, no framework) |
| `src/methodology/` | The methodology interface, the default template and the loader |
| `web/` | The browser pages (plain JavaScript modules) |
| `config/` | Example workspaces and example methodology |
| `fixtures/`, `demos/` | Fictional transcripts and guided demos |
| `tests/` | The test suite (`npm test`) |
| `docs/` | Guides |

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`. "Kritt" and "AndesSelling" are names of Andes: see `TRADEMARKS.md`. A fork must use another name.
