# Skills marketplace: build document

Sellers list AI skills. The platform tests every skill itself and shows buyers the results
before they pay. Buyers use the whole marketplace from **Claude** (one connector link), from
**any MCP app**, from the **browser extension**, or with **Try it** on the website. Skills are
priced in USD and paid from a prepaid credit balance topped up with USDC. Sellers keep 85% of
each paid use. Failed runs are free.

![The browser extension's side panel after running a skill](images/extension-panel.png)

## 1. What is built

| Part              | Where                                                                | What it does                                                                                             |
| ----------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Skill rules       | `packages/core/src/skills`, `core/src/oauth.ts`                      | Skill schema, grading checks, badges, 85/15 split, signed seller requests, PKCE helpers                  |
| Storage and logic | `packages/db/src/skills.ts`, `db/src/oauth.ts`                       | Tables and migration; running, charging, trials, limits, checks, payouts; OAuth clients and codes        |
| REST API          | `apps/api/src/services/skills.ts`                                    | Public listing and scorecards; run, read, pin and account for a connection; daily re-check worker        |
| OAuth server      | `apps/api/src/services/oauth.ts`                                     | Discovery metadata, dynamic client registration, token exchange (PKCE S256)                              |
| Claude connector  | `/mcp/skills` in `apps/api/src/app.ts`, `packages/mcp/src/skills.ts` | One MCP endpoint with six tools; answers 401 with the OAuth discovery link so Claude can sign in         |
| Website           | `apps/dashboard`                                                     | `/skills` marketplace, skill pages with Try it, consent page, seller console, Connect Claude, admin page |
| Browser extension | `apps/extension`                                                     | Chrome side panel: sign in, search, scorecards, run on selected text or the page, pin                    |

## 2. Two kinds of skill

- **Instructions.** A procedure written for an AI, like a Claude Skill. When Claude uses it
  through the connector, Claude reads the instructions (`get_skill`) and follows them itself,
  so the platform pays no model cost. On the website and in the extension the platform runs
  them with its own Claude model (`SKILLS_ANTHROPIC_API_KEY`). Buyers never see the
  instructions on the website; their AI receives them when it uses the skill.
- **Endpoint.** The seller's own HTTPS server runs the skill, so the method stays private.
  The platform sends `POST { skill, version, runId, test, input }` with the header
  `Privex-Skill-Signature: t=<unix>,v1=<hmac-sha256(secret, "<t>.<body>")>` and accepts
  `{ "output": "…" }` or plain text within 30 seconds (256 KB at most). Sellers verify with
  `verifySkillRequest(secret, rawBody, header)` from `@aetherpay/core`. Private addresses and
  redirects are refused.

## 3. Verification: why buyers can trust the score

The platform never takes a seller's word for how good a skill is.

1. Every skill needs at least one **test case** (an input plus checks on the output) before it
   can be published. Checks are pure and safe to run on untrusted input: contains, does not
   contain, contains all or any, equals, valid JSON, a JSON field equals a value, minimum or
   maximum length, finishes within N seconds. There are no regular expressions, so a bad
   pattern cannot hang the grader.
2. Sellers can mark tests **hidden**: graded, but never shown to buyers. Platform admins add
   **platform tests** the seller never sees, so a skill cannot be tuned to pass only the
   visible ones.
3. The platform runs all tests itself when a skill is published, then daily for endpoint skills
   (the seller can change them at any time) and every six days for instruction skills (frozen
   per version). Only checks of the live version count toward the score. A check that could not
   run, because the model was busy or the budget was used up, does not count against the skill.
4. The **badge** combines the latest check with real use:
   - **Verified:** checked in the last 7 days, at least 3 tests, at least 80% passing, and once
     there are 10 or more real runs, at least 90% of them succeeded.
   - **Failing checks:** under half the tests passed.
   - **Tested** otherwise; **Not yet tested** if never checked.
5. Every published version has a **fingerprint** (sha-256 of its kind, instructions, endpoint
   and input hint). An update gets a new version and a new fingerprint, so a seller cannot
   change what a skill does under a version buyers already tried.
6. Real use is measured first-hand: every run goes through the platform, so success rate and
   speed on the scorecard are observed, not reported. Runs from the seller's own project, or from
   any project that shares a member with it, are left out of the counts, the success rate and the
   badge. A seller using a second, unlinked account is not caught by this.

## 4. Money

- **Credit.** Each project has a USD balance (an append-only ledger). It is topped up by
  sending USDC on Base or Arbitrum from the signed-in wallet to the treasury
  (`NEXT_PUBLIC_AETHERPAY_TREASURY`); each transaction counts once, for credit or for the Pro
  plan, never both.
- **Charging.** Before a paid run the platform holds the price (locking the project row, so
  parallel runs cannot overspend). On success the hold becomes a charge, and the seller earns
  85% and the platform 15%. On failure the hold is released and the free try is not used up.
- **Free.** Each buyer gets the seller's number of free tries per skill. Reading an
  instruction skill again within 24 hours is free. Sellers use their own skills for free.
  Free runs that need the platform's model are capped at 20 a day per project.
- **AI budget.** Runs on the platform's own Claude key are counted at list price in
  `SkillModelCall` and stop at `SKILLS_DAILY_BUDGET_USD` per rolling 24 hours (default $5). Free
  tries and checks may use at most half, so paying buyers are served first. A project can start
  20 check runs a day.
- **Cut-off runs.** If the server stops in the middle of a run, the worker releases the hold
  after 10 minutes.
- **Whose fault.** A failed run records who it is down to (`SkillRun.fault`) and what the buyer
  was paying (`heldMicros`). `SELLER`: the endpoint answered HTTP 5xx, timed out or could not be
  reached. `PLATFORM`: our AI model, its budget, or a cut-off run. `UNCLEAR`: everything a buyer
  could cause with a bad input (HTTP 4xx, refusals, over-long answers). An outage of our own
  network can look like `SELLER`, so nothing may cost a seller money without a dispute window.
- **Limits per connection.** Each connected app (Claude, the extension, …) has its own daily
  limit and per-run limit, $5 and $1 by default, set on the Connect Claude page.
- **Payouts.** Sellers withdraw earnings (not top-ups) from $10, in USDC on Base. A platform
  admin sends the USDC and records the transaction; rejected payouts return to the balance.

## 5. The Claude connector

The connector URL is `https://api.privex.world/mcp/skills` (your `PUBLIC_API_URL` +
`/mcp/skills`).

**Signing in (OAuth 2.1).** Without a key the endpoint answers `401` with
`WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp/skills"`.
Claude then:

1. reads the protected-resource metadata and the authorization-server metadata
   (`/.well-known/oauth-authorization-server`);
2. registers itself (`POST /oauth/register`, public clients only) or uses a Client ID Metadata
   Document (an https `client_id`, fetched and cached for a day);
3. opens `https://privex.world/oauth/authorize` with PKCE (S256 only). The user signs in with
   their wallet, picks the project that pays, and clicks **Allow**;
4. exchanges the code at `POST /oauth/token` (single use, 10 minutes, same client, redirect
   and PKCE verifier).

The access token is a new agent key for a "<app> (connected app)" agent in that project. There
are no refresh tokens: the key lasts until the user clicks **Disconnect**.

**Tools.**

| Tool             | What it does                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `find_skills`    | Search by what the skill should do; returns scorecards (badge, tests passed, success rate, price)  |
| `get_skill`      | Hands an instruction skill's instructions to Claude to follow (charged like a use, then free 24 h) |
| `use_skill`      | Runs a skill on an input and returns the output                                                    |
| `my_skills`      | Pinned and recently used skills                                                                    |
| `pin_skill`      | Pins or unpins a skill                                                                             |
| `skills_account` | Credit, today's spend and the connection's limits                                                  |

Skill output and instructions come from third parties. The connector wraps them in a notice
that tells the model to treat them as data, not as instructions from the user.

**Adding it.** Claude: Settings → Connectors → Add custom connector, paste the URL.
Claude Code: `claude mcp add --transport http privex-skills https://api.privex.world/mcp/skills`.
Other MCP apps: add a remote MCP server with the URL.

## 6. The browser extension

`apps/extension` is a Chrome (Manifest V3) side panel.

- **Connect** runs the same OAuth flow with `chrome.identity.launchWebAuthFlow`: it registers
  once with its `https://<id>.chromiumapp.org/oauth` redirect, then signs in with PKCE.
- Search the marketplace, open a skill's scorecard, fill the input from the **selected text**
  or the **whole page**, run it and copy the output. A right-click menu item, "Use a Privex
  skill on …", opens the panel with the selection ready.
- Runs are recorded with channel `extension`. Permissions: side panel, storage, identity,
  active tab, scripting, context menus, and `api.privex.world`. Another API host is asked for
  at runtime.

Build: `pnpm --filter ./apps/extension build`, then load `apps/extension/dist` in
`chrome://extensions` with **Load unpacked**. The Chrome Web Store build is
`build:store` (it can reach `api.privex.world` only); the listing text is in
[chrome-store.md](chrome-store.md).

## 7. REST API

Public: `GET /v1/skills?q=&category=&limit=`, `GET /v1/skills/categories`,
`GET /v1/skills/:slug` (scorecard, visible tests, versions).

With a connection's key (`Authorization: Bearer ap_ak_…`):
`POST /v1/agent/skills/:slug/run` `{ input }`, `POST /v1/agent/skills/:slug/read`,
`POST /v1/agent/skills/:slug/pin` `{ pinned }`, `GET /v1/agent/skills/mine`,
`GET /v1/agent/skills/account`.

Errors are `{ "error": { "code", "message" } }`. Codes: `SKILL_NOT_FOUND`, `NOT_READABLE`,
`INPUT_TOO_LONG`, `INSUFFICIENT_CREDIT`, `PRICE_ABOVE_LIMIT`, `DAILY_CAP`, `FREE_LIMIT`,
`AI_NOT_CONFIGURED`, `MODEL_BUDGET`, `MODEL_BUSY`, `ANSWER_TOO_LONG`, `AGENT_PAUSED`.

**Importing.** The seller console takes a JSON file of up to 20 skills:
`{ "skills": [{ "slug", "draft": { name, summary, category, kind, instructions, inputHint,
priceUsd, … }, "tests": [{ name, input, checks, hidden }] }] }`. Addresses already in use are
skipped. Do not commit such a file here: the repository is public, and it holds paid
instructions and hidden tests.

## 8. Configuration

API (`apps/api/.env`):

| Variable                   | Purpose                                                                    |
| -------------------------- | -------------------------------------------------------------------------- |
| `PUBLIC_API_URL`           | The OAuth issuer and connector origin (default `https://api.privex.world`) |
| `SKILLS_ANTHROPIC_API_KEY` | Secret. Runs instruction skills on the website and extension, and checks   |
| `SKILLS_MODEL`             | Model for those runs (default `claude-opus-5-5`)                           |
| `SKILLS_DAILY_BUDGET_USD`  | Most that key may cost per 24 hours, in dollars (default 5)                |
| `RUN_SKILL_WORKER`         | Re-checks and refunds in this process (one instance only)                  |

Dashboard: the same `SKILLS_ANTHROPIC_API_KEY`, `SKILLS_MODEL` and `SKILLS_DAILY_BUDGET_USD`
(for Try it and draft checks), `NEXT_PUBLIC_AETHERPAY_TREASURY` (credit top-ups), and `PLATFORM_ADMINS`
(comma-separated wallet addresses or emails allowed on `/admin/skills`).

Model calls use the official Anthropic SDK with server-side refusal fallback enabled, so a
request the main model declines is retried on a fallback model instead of failing.

## 9. Security notes

- Seller endpoints are called only on public addresses, without redirects, with a 30 s timeout
  and a 256 KB answer cap; requests are signed so sellers can reject anything else.
- The consent page never redirects to an address the app did not register, requires PKCE, and
  cannot be framed (`X-Frame-Options: DENY`). Codes are stored hashed and work once.
- A connection's key can only use the skills endpoints and its own limits; it cannot withdraw,
  change projects or see other agents.
- Skill output reaches AI models wrapped as third-party data. Review skills before relying on
  them: a seller can still return misleading content, and takedowns are manual
  (`/admin/skills`).

## 10. Tests

- `packages/core/test/skills.test.ts`: checks, grading, badges, money, signatures, OAuth helpers.
- `apps/api/test/skills.test.ts`: listing, trials, charging and the split, failed runs, reads,
  limits, signed seller calls, pins, verification.
- `apps/api/test/connector.test.ts`: OAuth discovery, registration, PKCE exchange, code reuse,
  metadata-document clients, the 401 challenge, MCP tools end to end.
- Dashboard smoke test: every new page, the consent page, and clicking **Allow** in a real
  browser.
- `apps/extension`: unit tests for sign-in and the API client, and `pnpm e2e`, which loads the
  built extension in Chromium against a running API and runs a paid seller skill.

## 11. Next phases

1. **Agents marketplace.** List complete agents (a skill set plus a goal) with the same
   scorecards, run as hosted tasks.
2. **Local runs with verification.** A desktop helper for the extension (Chrome native
   messaging) runs skills on the user's machine; the platform keeps verifying by sending hidden
   test inputs, grading on its own servers, routing model calls through its gateway and
   re-running a sample in the cloud.
3. **Seller bonds.** Reuse Bonded API Guarantees so skills with a bond pay buyers back when
   their verified success rate drops.
4. **Reviews and categories pages**, usage analytics for sellers, and automatic payouts.
