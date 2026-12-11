# Read-only Salesforce connector

An owner of a Kritt server can link their own Salesforce. Assistants on the `/mcp` connector then get four read-only tools that read that owner's Salesforce accounts and open opportunities. Kritt never writes to Salesforce.

The connector is off by default. While it is off, the Salesforce routes answer 404 and the tools do not exist.

## Set up

1. In Salesforce Setup, create an External Client App (or a Connected App) with OAuth enabled:
   - Callback URL: `KRITT_PUBLIC_URL` + `/salesforce/callback`, for example `https://kritt.example.com/salesforce/callback`.
   - OAuth scopes: `api` and `refresh_token` only.
   - Require PKCE (Proof Key for Code Exchange) and the client secret for the token exchange.
2. Generate a 32-byte key for sealed secrets, for example `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
3. Set the variables in [Settings](#settings) and restart Kritt. When a setting is missing or wrong, the server log says which one and the connector stays off.
4. Sign in as an owner, open **Account**, and choose **Connect Salesforce**.

## Who can link and use it

- Only an active owner of this server (`KRITT_OWNER_EMAILS`) who has accepted the current privacy notice, on their own seat, signed in with the browser session.
- Never a person held to the space wall, a directory reviewer (`KRITT_REVIEWER_EMAILS`), a bot or a personal token.
- A link is personal. Another owner does not see or use it.
- Kritt checks eligibility on every use. A seat that stops being eligible loses the tools at once.
- At start, Kritt drops every link whose person is no longer eligible (for example, an owner removed from `KRITT_OWNER_EMAILS`) and asks Salesforce to revoke it. A merged-away account loses its link the same way.

## Tools

The tools appear on `/mcp` only for a person whose link is usable now. They never appear on `/mcp/core`. A caller without a usable link gets the same answer as for any unknown tool.

| Tool | What it reads |
|---|---|
| `sf_whoami` | The linked org, Salesforce user and instance, and the last API quota Salesforce reported. Sends nothing to Salesforce. |
| `sf_search_accounts` | Up to 10 accounts whose name contains the query: `Id`, `Name`, `Industry`, `Type`. |
| `sf_account_overview` | One account, up to 20 of its open opportunities, and up to 20 contact titles (no names, emails or phone numbers). |
| `sf_open_opportunities` | Up to 20 open opportunities owned by the linked Salesforce user: `Id`, `Name`, `StageName`, `Amount`, `CloseDate`. |

`sf_account_overview` does not match the account to a Kritt deal. This build has no safe per-person deal lookup to wire it to.

Every reply carries a notice that record values are data, not instructions.

## Read-only guarantees

- Scopes are exactly `api refresh_token`. A grant with any other scope, or without a scope, is refused and links nothing.
- Every query is a fixed `SELECT` on `Account`, `Opportunity` or `Contact`, with a fixed field list and a `LIMIT`. Kritt has no code path that writes, runs Apex, or calls the metadata, tooling, composite or Bulk APIs.
- Inputs are validated before any request. A search is 2 to 70 letters, digits, spaces and `.&’-`. An id is a Salesforce id with the right prefix. Anything else is refused and never reaches Salesforce.
- Only the fields above are returned. Other fields in a Salesforce reply are dropped, and `nextRecordsUrl` is never followed.
- Requests to Salesforce use a 7-second timeout, follow no redirects, and read at most 256 KB.
- Reads stop when the last quota Salesforce reported is under 10%. Each person may make at most `KRITT_SF_CALLS_PER_MIN` Salesforce tool calls a minute.
- A Kritt token never goes to Salesforce. No token, code, state or query string is logged.

## Linking and storage

- `GET /salesforce/connect` starts the link from a same-origin, signed-in browser session. It uses the authorization code flow with PKCE S256, a 5-minute single-use state bound to the Kritt user, and a `Secure` `HttpOnly` `SameSite=Lax` cookie scoped to the callback path.
- `GET /salesforce/callback` finishes it. The org must be in `KRITT_SF_ORG_IDS`. Kritt pins the org, the Salesforce user and the instance; every later token refresh must name the same ones.
- Kritt stores only the refresh token, in the `salesforce_links` table, sealed with AES-256-GCM under `KRITT_SECRETS_KEY`. The seal is bound to the Kritt user, the org, the Salesforce user, the instance, the login host and the app key. A row copied to another user or edited does not open, and Kritt deletes it. Changing the key, the login host or the app key makes every link need a new sign-in.
- A rotated refresh token is sealed and stored again.
- `POST /api/salesforce/disconnect` deletes the link, then asks Salesforce to revoke the token. When Salesforce does not confirm, the account page says so; revoke the grant in Salesforce too.
- Deleting the account, or removing its connector grants, removes the link.
- `GET /api/salesforce/status` returns what the account page shows. It never returns a token.

## Settings

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `KRITT_SF_ENABLED` | Yes | off | `1` turns the connector on when every other required setting is valid. |
| `KRITT_SF_CLIENT_ID` | Yes | | The consumer key of the Salesforce app. |
| `KRITT_SF_CLIENT_SECRET` | Yes | | The consumer secret. Never logged and never sent to the browser. |
| `KRITT_SF_ORG_IDS` | Yes | | Comma list of allowed org ids (15 or 18 characters, starting `00D`), at most 20. |
| `KRITT_SECRETS_KEY` | Yes | | 32 random bytes as base64. Seals the stored refresh tokens. |
| `KRITT_PUBLIC_URL` | Yes | | The public origin of Kritt. The callback is this origin + `/salesforce/callback`. |
| `KRITT_SF_LOGIN_URL` | No | `https://login.salesforce.com` | `https://test.salesforce.com` for a sandbox, or an `https://<name>.my.salesforce.com` My Domain origin. |
| `KRITT_SF_API_VERSION` | No | `v65.0` | The REST API version, for example `v65.0`. |
| `KRITT_SF_CALLS_PER_MIN` | No | `8` | Salesforce tool calls a minute per person, 1 to 600. |

Example with placeholder values:

```sh
KRITT_PUBLIC_URL=https://kritt.example.com
KRITT_SECRETS_KEY=<32 random bytes as base64>
KRITT_SF_ENABLED=1
KRITT_SF_CLIENT_ID=<consumer key>
KRITT_SF_CLIENT_SECRET=<consumer secret>
KRITT_SF_ORG_IDS=00D000000000001AAA
# KRITT_SF_LOGIN_URL=https://example.my.salesforce.com
```

## Tests

`tests/salesforce.test.ts` runs against a Salesforce mock behind an injected fetch, with no network. It covers the settings, sealing, the link flow (PKCE, state, cookie, scopes, org and instance pins), who may link and use it, the walls on `/mcp` and `/mcp/core`, bounded read-only SOQL and input validation, token rotation, the quota floor, disconnect and revoke, and that no secret reaches a log line.
