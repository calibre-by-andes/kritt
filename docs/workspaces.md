# Workspaces

A workspace is a wall around one body of work. It has its own CRM (one Twenty workspace), people, deals, prep cases, bots, mandate and shelf. A person or bot reaches a workspace only when it is bound to it. Nothing crosses.

## Configure workspaces

Workspaces come from configuration. Kritt resolves them in this order:

1. `KRITT_WORKSPACES_FILE`: the path to a JSON file (see `config/workspaces.example.json`).
2. `KRITT_WORKSPACES`: a comma list of ids, for example `sales,partners`. The first workspace gets the optional features.
3. The built-in pair `harbor` and `summit`. Both are fictional and exist so a fresh checkout runs with mocks.

```json
{
  "workspaces": [
    { "id": "harbor", "name": "Harbor Advisory (fictional)", "features": ["research", "signals"], "ownDomains": ["harbor-advisory.example"] },
    { "id": "summit", "name": "Summit Works (fictional)", "features": [], "ownDomains": ["summit-works.example"] }
  ]
}
```

| Field | Rule |
|---|---|
| `id` | 2 to 32 characters: a lower-case letter, then lower-case letters, digits or dashes. `neutral` is reserved. |
| `name` | A display name. Defaults to the id. |
| `features` | Optional switches: `research`, `signals`. A feature runs only in the first workspace that lists it. |
| `ownDomains` | Your own email domains in this workspace, used to tell our side from their side in an invitation. |

You can have up to 8 workspaces.

## Per-workspace environment variables

The suffix is the upper-case id, with dashes as underscores.

| Variable | Meaning |
|---|---|
| `KRITT_TWENTY_URL_<ID>` and `KRITT_TWENTY_KEY_<ID>` | The Twenty CRM of this workspace. The workspace has a CRM only when both are set. |
| `KRITT_OWN_DOMAINS_<ID>` | Overrides `ownDomains` from the file. Falls back to `KRITT_OWN_DOMAINS`. |

Each Twenty client is built from one workspace's URL and key only, so it cannot reach another workspace's CRM.

## Spaces inside a workspace

A **space** is a Kritt record inside one workspace. People belong to spaces with a role (owner, associate or viewer). A **partner** sees everything in one workspace. The server enforces the wall on every route (`src/space-policy.ts`, `src/space-gate.ts`), and `tests/space-wall.test.ts` sweeps every route against data the caller does not own.

A space carries a **brand**: its own workspace's id, or the shared `neutral` brand. A brand can carry colours in `web/present.css`. A space never carries another workspace's brand.

## What a wall does not cover

A wall separates data inside one Kritt server. It is not a substitute for separate servers when two parties must never share an operator, a database file or a backup.
