# Sales methodology

Kritt checks a conversation against a methodology. A methodology is plain data. It says which topics a seller wants covered, which questions belong to each topic, and which topics are scored as factors.

## The default: the four-factor check

After a short opening on the **goal** and the **problems**, the default methodology (`four-factor`) checks four factors, three questions each:

| Factor | Topic | Questions (checks) |
|---|---|---|
| Fit | Their picture of the fix | What a fix must do. Our capability tied to the need, confirmed. Why us over the alternatives. |
| Value | Value | A figure: measure, baseline, target. Cost of leaving it. What it means for the person. |
| Power | Power | Who decides and holds budget. Who influences, uses or could stop it. How they buy. |
| Plan | Plan | Next step with owner and date. Timeline to decision and value. Concerns heard and handled. |

The opening topics are **Goal and issue** (the result they want; by when and why now; the gap with today's way) and **Problems** (the cause in their words; what it costs; what they do or tried today).

Each factor is scored 0 to 4: 0 nothing, 1 a guess, 2 mentioned by the buyer, 3 confirmed by the buyer, 4 evidenced or co-owned. The factor with the lowest score is marked **weakest**. When factors tie, the one with the lowest `tieRank` wins: Power first, then Plan, Value and Fit.

The structure is in `src/methodology/four-factor.ts`. The wording of every question in every supported language is in `src/i18n-station.ts`.

## Choose a methodology

Kritt reads the methodology once, at start-up. Restart to change it.

| Setting | Effect |
|---|---|
| `KRITT_METHODOLOGY=four-factor` | The default. |
| `KRITT_METHODOLOGY=three-questions` | A deliberately tiny example: need, owner, next step. |
| `KRITT_METHODOLOGY_FILE=/path/to/file.json` | Your own methodology. Wins over `KRITT_METHODOLOGY`. |

A file that fails validation stops the server at start-up with a message that names the problem.

## The interface

A methodology file is JSON. The TypeScript types are in `src/methodology/types.ts`, and `validateMethodology` in `src/methodology/validate.ts` enforces them.

```json
{
  "schema": 1,
  "id": "three-questions",
  "name": "Three questions (example)",
  "version": "1.0.0",
  "summary": "One line on what it is.",
  "license": "CC0-1.0",
  "topics": [
    {
      "id": "need",
      "title": { "en": "Need", "nb": "Behov" },
      "opener": { "en": "What is the problem you want solved?" },
      "checks": [
        { "id": "pain", "label": { "en": "The problem, in their words" } }
      ]
    }
  ],
  "factors": [
    { "key": "need", "label": "Need", "topic": "need", "tieRank": 1 }
  ]
}
```

| Field | Rule |
|---|---|
| `schema` | Always `1`. |
| `id` | 2 to 32 characters: lower-case letters, digits, dashes. Starts with a letter. |
| `license` | Free text that says who may use the content. Shown, not enforced. |
| `topics` | 1 to 8 topics. Each has an `id` (lower-case letters, digits, underscores; not `other`), a `title`, an `opener` and 1 to 6 `checks`. |
| `checks[].label` | The question as the seller reads it on the live screen. |
| `opener` | A plain open question shown until the model has written better ones. |
| text values | `{ "en": "..." }` plus any other supported language code. A missing language falls back to English. At most 200 characters, no control characters. |
| `factors` | 0 to 6 scored factors. `key` names the factor, `topic` points at a topic, `tieRank` is a whole number from 1 to 99, different for each factor. |

## What a methodology changes today

Wired to the active methodology:

- The conversation station: topics, checks and openers on the live screen, and the check keys the model fills (`topic.check`).
- The case checklist and the list of scored factors, with their labels and tie order.

Still written for the four-factor check, and a different methodology does not change them yet:

- The score heuristics on the board (`src/domain.ts`) and the business case (`src/business-case-model.ts`), which use the factor keys `visionmatch`, `value`, `power` and `plan`.
- Rules that look for specific check keys, such as an accepted dated next step filling `plan.next_step` (`src/scorecard-checks.ts`).
- The wording of prompts to the model.

If you write a methodology with other keys, the station and the case checklist follow it, and the board scores and the business case keep reading the four-factor keys. Treat a full swap as work in progress, and open an issue or a pull request.

## Use a licensed methodology

Many sales methodologies are copyrighted, and their names and terms are often trademarks. Kritt ships none. If your organisation holds a licence:

1. Write the methodology as a JSON file of your own, in the format above.
2. Keep that file outside the repository, or in a private fork.
3. Point `KRITT_METHODOLOGY_FILE` at it.
4. Set `license` to the licence you hold, so the content has a visible owner.

Do not commit licensed text to a public repository.
