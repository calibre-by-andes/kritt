# Contributing to Kritt

Thank you for helping. This page tells you how to set up, what a good change looks like, and what never belongs in a commit.

## Set up

You need Node 22 or newer.

```bash
npm ci
npm run typecheck
npm test
```

The tests run on mocks and a temporary database. They need no network and no API key. Run them before you open a pull request.

## What a good change looks like

1. Keep it small. One idea per pull request.
2. Add or update a test. A bug fix starts with a test that fails.
3. Keep `npm run typecheck` and `npm test` green.
4. Keep files under 500 lines when you add new ones.
5. Validate input at the edge of the system (routes, files, environment). Do not trust a client, a bot or a model.
6. Write comments for the reason, not the line.

### Workspace walls

A request must never read or write data of a workspace the caller is not bound to. If you add a route, add it to `src/space-policy.ts` with the narrowest scope that works, and add it to the sweep in `tests/space-wall.test.ts`. The suite fails when a route has no policy.

### Methodologies

A methodology change that only edits data belongs in a file under `config/methodologies/`. See `docs/methodology.md`. Do not add content you do not have the right to publish. Sales methodologies are often copyrighted or trademarked.

## What never belongs in a commit

- Secrets: API keys, tokens, passwords, `.env` files.
- Real people, real companies, real deals, real recordings or real email addresses. Use fictional names and `example.com` addresses.
- Internal hostnames, cloud resource names or account ids.

A secret scan runs in the pre-commit hook (`.pre-commit-config.yaml`). Install it once with `pip install pre-commit && pre-commit install`.

## Reporting a security problem

Do not open a public issue. Follow `SECURITY.md`.

## Sign-off

By contributing you agree that you wrote the change or have the right to submit it, and that it is released under the project's licence. Add a `Signed-off-by` line to your commits (`git commit -s`).
