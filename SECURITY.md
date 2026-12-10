# Security policy

## Report a vulnerability

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue or pull request for a vulnerability.

Include what you found, how to reproduce it, and which version or commit you tested. You can expect an answer within 5 working days. Please give the maintainers reasonable time to fix the problem before you publish details.

## Supported versions

Kritt is pre-1.0. Only the latest commit on the default branch gets fixes.

## What Kritt protects, and what it does not

Kritt is designed around these rules. A report that shows one of them broken is in scope:

- **Workspace walls.** A person or bot bound to one workspace never reads or writes another workspace's deals, people, cases, boards or bots. Routes are listed in `src/space-policy.ts`; a test sweeps every route.
- **Bot lanes.** A bot token writes only through the routes in `src/lane-guard.ts`, only in the workspaces its locked lane names, and only for the actions that lane allows. What the floor reserves for the owner is never approved by a bot.
- **Client privacy.** The client page and the share link carry no scores, no method terms and no private notes. The payload is built and checked on the server.
- **Tokens.** Bot and personal tokens and OAuth grants are stored as hashes. Secrets are not logged.
- **Input.** Quotes the model returns must be verbatim spans of the transcript. Paths, URLs and filters are validated before use. The signal fetcher refuses private addresses.

Out of scope: a host you run without HTTPS, a weak owner password, secrets you commit yourself, and the security of the services Kritt talks to (Twenty, your model provider, your speech provider).

## Before you host Kritt for other people

1. Serve it over HTTPS and set `KRITT_PUBLIC_URL` (the cookie is then `Secure`).
2. Set `KRITT_REGISTRATION=closed` or `request`. Do not leave self-registration open.
3. Turn off the demo seller (`KRITT_SEED_DEMO=0`) and never keep the placeholder demo password.
4. Keep `KRITT_PASSWORD_LOGIN=0` unless you need break-glass sign-in. Prefer OpenID Connect.
5. Set `KRITT_PERSONAL_TOKENS=refuse` if every agent should work inside a lane.
6. Keep `.env` out of git and out of the container image.
7. Read `web/privacy.html`. It is a template. State where you host the data and who the operator is.
8. Send audio and transcripts only to providers you have checked for residency and retention.
