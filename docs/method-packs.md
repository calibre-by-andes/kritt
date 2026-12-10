# Method packs

A method pack lets a team plug in any sales method without losing what Kritt captures. Changing the method of a deal changes how its evidence is shown. It does not lose evidence, and nobody enters it again.

## How it works

There are two layers.

1. **Intents are the same for every method.** Kritt files every board item, with its quote, time, label and history, under one or more fixed intents. The list is versioned as `intents@1`.
2. **A pack is a view over the intents.** A pack is a JSON file that says which checks a method has, which intents satisfy each check, how checks roll up to factor scores, and what to say next. Packs refer to intents, never to each other.

| Intent | Meaning |
|---|---|
| `situation` | Current state, context, the customer's goal |
| `problem` | What is hard or broken, with its cause |
| `impact` | The consequence: cost, risk or value, ideally a number |
| `decision_power` | Who decides, signs, funds, or can block |
| `decision_process` | How they decide: steps, criteria, dates |
| `champion` | Who on their side moves it forward |
| `solution_fit` | What a fix must do, and how we would help |
| `differentiation` | Why us, an insight they lacked, the alternatives |
| `plan` | The mutual plan, next step and owner |
| `risk` | Concerns, objections, competitors |

Board cards file under intents by default (`objective` is `situation`, `objections` is `risk`, and so on). A clear word in the text can add one: a cost figure on a `problems` card adds `impact`, and "champion" or "approval" on a `power` card adds `champion` or `decision_process`. The tags are stored on each item. A database made before tags existed is tagged once when the server starts.

## What ships

| Pack | Use |
|---|---|
| `andesselling` | The default. Goal and problems first, then four scored factors: Fit, Value, Power and Plan, three questions each. |
| `three-questions` | A small neutral example: need, owner, next step. Copy it to start your own. |

Kritt ships no pack for a licensed method. A test fails if a shipped pack names one. If your organisation holds a licence for a method, write the pack yourself and keep it private (see [Write your own pack](#write-your-own-pack)).

## Choose the pack

A workspace has a default pack. A deal can override it. Only the owner, signed in as a person, sets either.

| Call | Effect |
|---|---|
| `GET /api/methodologies` | Lists the packs, the intents and the server default. |
| `GET /api/crm/:ws/methodology` | The pack of a workspace, where it came from, and the change history. |
| `PUT /api/crm/:ws/methodology` with `{"pack": "three-questions"}` | Sets the default of a workspace. |
| `GET /api/crm/:ws/deals/:id/methodology` | The pack of a deal and its history. |
| `PUT /api/crm/:ws/deals/:id/methodology` with `{"pack": "andesselling"}` | Sets the pack of one deal. `{"pack": null}` removes the override. |

A deal reads its own pack first, then the workspace pack, then the server default (`KRITT_METHODOLOGY` or `KRITT_METHODOLOGY_FILE`, else `andesselling`).

When you change the default of a workspace, every deal that already exists there and has no override keeps the pack it used until now. Kritt pins it for you. Each change, including each pin, is logged with the old pack, the new pack, the time and who made it.

## Where the pack is used

| Surface | What the pack decides |
|---|---|
| Live station (`GET /api/boards/:id/station`, and the live stream) | Topics, checks, questions, factors, weakest line, "Say next" and stage gates. |
| Case checklist (`meta.method` on a prep case) | The same, over the checks the case holds. |
| Deal case page (`method` on `GET /api/deal-cases/:ws/:id`) | The business case tree read through the pack. |
| MCP `get_board` | `factors` of the pack (each scored 0 to 3), `weakest`, `say_next`, `stages`, and `intents`: the raw evidence by intent, which does not depend on the pack. |

The station and the case checklist write their checks into fixed slots (the AndesSelling checks, each filed under intents). The language model fills those slots and never sees a pack. A pack reads the slots as intent evidence, so switching packs mid-meeting recomputes the view from the same evidence. Under a pack other than `andesselling`, the station shows no per-topic talk time and no prep plan points, because both are kept per slot topic.

## Write your own pack

A pack file lives under `config/methodologies/<id>.json`, or in any folder you name with `KRITT_PACKS_DIR`. To make one the server default, set `KRITT_METHODOLOGY=<id>` or point `KRITT_METHODOLOGY_FILE` at the file. Kritt checks every pack at start-up and stops with a message that names the first problem.

This fictional example, "Compass", has three factors.

```json
{
  "schema": 2,
  "id": "compass",
  "name": "Compass",
  "version": "1.0.0",
  "summary": "A fictional example: know the need, know who can say yes, know the route to a decision.",
  "owner": "Example Co",
  "licence": "Internal use",
  "intents": "intents@1",
  "languages": [],
  "topics": [
    {
      "id": "need",
      "title": { "en": "Need" },
      "opener": { "en": "What are you trying to fix?" },
      "checks": [
        {
          "id": "pain",
          "label": { "en": "The problem, in their words" },
          "question": { "en": "What is going wrong today?" },
          "intents": ["problem", "situation"],
          "evidence": ["MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"],
          "hint": "the problem or goal as the client states it"
        },
        {
          "id": "cost",
          "label": { "en": "What it costs" },
          "question": { "en": "What does that cost you each month?" },
          "intents": ["impact"],
          "evidence": ["CONFIRMED", "EVIDENCED", "CO_OWNED"]
        }
      ]
    },
    {
      "id": "sponsor",
      "title": { "en": "Sponsor" },
      "opener": { "en": "Who would say yes to this?" },
      "checks": [
        {
          "id": "signer",
          "label": { "en": "Who can say yes" },
          "question": { "en": "Who signs this off?" },
          "intents": ["decision_power"],
          "evidence": ["CONFIRMED", "EVIDENCED", "CO_OWNED"]
        },
        {
          "id": "ally",
          "label": { "en": "Who is on our side" },
          "question": { "en": "Who wants this to happen?" },
          "intents": ["champion"],
          "evidence": ["MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"]
        }
      ]
    },
    {
      "id": "route",
      "title": { "en": "Route" },
      "opener": { "en": "What happens next?" },
      "checks": [
        {
          "id": "steps",
          "label": { "en": "The steps to a decision" },
          "question": { "en": "What steps lead to a decision?" },
          "intents": ["decision_process", "plan"],
          "evidence": ["MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"]
        }
      ]
    }
  ],
  "factors": [
    { "key": "need", "label": { "en": "Need" }, "topic": "need", "tieRank": 3, "scoring": { "rule": "all" } },
    { "key": "sponsor", "label": { "en": "Sponsor" }, "topic": "sponsor", "tieRank": 1, "scoring": { "rule": "any" } },
    { "key": "route", "label": { "en": "Route" }, "topic": "route", "tieRank": 2, "scoring": { "rule": "all" } }
  ],
  "stages": [
    { "id": "ready", "label": { "en": "Ready to propose" }, "requires": ["need.pain", "sponsor.signer", "route.steps"] }
  ],
  "say_next": ["sponsor.signer", "route.steps", "need.cost", "need.pain", "sponsor.ally"]
}
```

### Fields

| Field | Rule |
|---|---|
| `schema` | Always `2`. |
| `id` | 2 to 32 characters: lower-case letters, digits, dashes. Starts with a letter. |
| `owner`, `licence` | Free text: who keeps the pack, and who may use its content. Shown, never enforced. |
| `intents` | Always `"intents@1"`. |
| `languages` | Languages besides English that every text carries. A text in a declared language that is missing is an error. A text in a language you do not declare is allowed. A reader in a language the pack lacks sees English. |
| `topics` | 1 to 8. Each has `id` (lower-case letters, digits, underscores; not `other`), `title`, `opener` and 1 to 6 `checks`. |
| `checks[].intents` | 1 to 4 intents the check reads. |
| `checks[].evidence` | The labels that satisfy the check: `GUESS`, `MENTIONED`, `CONFIRMED`, `EVIDENCED`, `CO_OWNED`. Evidence under a weaker label makes the check `ask`. |
| `checks[].question` | What the seller can ask. |
| `checks[].hint` | Optional English note about what counts. |
| `factors` | 0 to 6. Each scores the checks of one `topic` with a `scoring` rule. `tieRank` (1 to 99, different for each) breaks ties for "weakest": the lowest rank wins. |
| `stages` | Optional gates. A stage is open when every check in `requires` (as `topic.check`) is satisfied. |
| `say_next` | Check refs in the order "Say next" reaches for them. Empty means pack order. |

### Scoring

A check is `have` (an item under one of its intents with a satisfying label), `ask` (an item under its intents with a weaker label) or `missing`. A factor rolls its checks up to a score of 0 to 3.

| Rule | 3 | 2 | 1 | 0 |
|---|---|---|---|---|
| `{"rule": "all"}` | every check have | every check at least asked | some check asked or have | none |
| `{"rule": "any"}` | one check have | one check asked | not used | none |
| `{"rule": "count", "n": 2}` | 2 checks have | 2 checks at least asked | one check asked or have | none |
| `{"rule": "weighted", "weights": {...}, "thresholds": [1, 2, 3]}` | the weighted sum reaches the third threshold | the second | the first | below the first |

In a weighted rule, a `have` counts its weight and an `ask` counts half. A check with no weight counts 1.

### What the validator checks

- **Errors** stop the pack from loading: an unknown intent, a missing translation for a declared language, an invalid scoring rule, a `requires` or `say_next` reference to a check that does not exist, a duplicate id.
- **Warnings** do not stop it. The validator warns when no check reads a core intent (`problem`, `impact`, `decision_power` or `plan`), because evidence filed under it would not show in that pack. `GET /api/methodologies` returns the warnings with each pack.

## Use a licensed method

Many sales methods are copyrighted, and their names and terms are often trademarks. Kritt ships no pack for one. If your organisation holds a licence:

1. Write the pack as a JSON file of your own, in the format above.
2. Keep the file outside the repository, or in a private fork.
3. Point `KRITT_PACKS_DIR` at the folder, or `KRITT_METHODOLOGY_FILE` at the file.
4. Set `owner` and `licence` to the owner and the licence you hold.

Do not commit licensed text to a public repository.

## What a pack does not change

- The language model fills fixed slots. A pack never changes what it extracts, only how the result is shown.
- The suggestions on the board (`src/domain.ts`) and the 0 to 4 scores the business case builder writes (`src/business-case-model.ts`) still use the AndesSelling factor keys. The pack projection is separate and scores 0 to 3.
- Rules that look for one check key, such as a dated next step filling `plan.next_step` (`src/scorecard-checks.ts`), still use the AndesSelling slots.
- The wording of prompts to the model.
