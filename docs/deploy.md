# Deploying

A production setup has three pieces:

| Piece                        | Where                                             | Config                                                        |
| ---------------------------- | ------------------------------------------------- | ------------------------------------------------------------- |
| PostgreSQL 16+               | Render, Railway, Neon, Supabase, RDS…             | —                                                             |
| API (`apps/api`)             | Render or Railway (Docker), or any container host | `apps/api/Dockerfile`, `render.yaml`, `apps/api/railway.json` |
| Dashboard (`apps/dashboard`) | Vercel                                            | `apps/dashboard/vercel.json`                                  |

The API and the dashboard share the database and `AETHERPAY_ENCRYPTION_KEY`.

## 1. Secrets

```bash
openssl rand -hex 32      # AETHERPAY_ENCRYPTION_KEY: same value for API and dashboard
```

```bash
openssl rand -base64 32   # AUTH_SECRET (dashboard)
```

Keep them in your platform's secret store. If you lose the encryption key, stored webhook
secrets and facilitator credentials can't be decrypted and have to be re-entered.

## 2. API

The image is built from the repository root and contains two things:

- `/app`: the API with production dependencies only. Runs as the non-root `node` user
  and has a `HEALTHCHECK`.
- `/migrate`: the database package with the Prisma CLI, used to run migrations.

```bash
docker build -f apps/api/Dockerfile -t aetherpay-api .
```

Run migrations as a release step, before new containers take traffic:

```bash
docker run --rm -e DATABASE_URL=… -w /migrate aetherpay-api node node_modules/prisma/build/index.js migrate deploy
```

```bash
docker run -p 4000:4000 -e DATABASE_URL=… -e AETHERPAY_ENCRYPTION_KEY=… -e NODE_ENV=production aetherpay-api
```

**Render.** Create a Blueprint from `render.yaml`. It sets up the API and a Postgres 16
database, runs migrations as a pre-deploy command, and health-checks `/ready`. Set
`AETHERPAY_ENCRYPTION_KEY` (and optionally `DEFAULT_FACILITATORS`) when prompted.

**Railway.** Create a service from the repository with Dockerfile `apps/api/Dockerfile`,
health check path `/ready`, and the pre-deploy command from `apps/api/railway.json`
(Railway runs it without a shell, hence `sh -c`). Railway no longer lets you point a
service at a config file in a subdirectory, so set these in the service settings. Add a
PostgreSQL database and set `DATABASE_URL` and `AETHERPAY_ENCRYPTION_KEY`.

Environment variables are documented in `apps/api/.env.example`. In production:

- `NODE_ENV=production`. The API then refuses to start with `WEBHOOK_ALLOW_PRIVATE_URLS`
  turned on.
- Put mainnet facilitators in `DEFAULT_FACILITATORS`, or have each project add its own
  in the dashboard.
- Scaling out: every replica can serve requests. The webhook worker claims deliveries
  with row locks (`FOR UPDATE SKIP LOCKED`), so running it on several replicas is safe.
  You can also set `RUN_WEBHOOK_WORKER=false` on all but one.

## 3. Dashboard (Vercel)

1. Import the repository and set **Root Directory** to `apps/dashboard`. `vercel.json`
   installs from the monorepo root and builds the workspace packages the dashboard
   depends on.
2. Set the environment variables from `apps/dashboard/.env.example`: `DATABASE_URL`,
   `AETHERPAY_ENCRYPTION_KEY`, `AUTH_SECRET`, `AUTH_URL` and a policy compiler provider
   if you want one.
3. Sign-in is "Connect wallet" (Sign-In with Ethereum, `apps/dashboard/lib/siwe.ts`). No
   OAuth app is needed; `AUTH_URL` must be the public URL because SIWE messages name its host.
4. Don't set `AUTH_DEV_LOGIN` in production. It is ignored there anyway.

The live transaction feed uses Server-Sent Events from a route handler. Each connection
lives up to 10 minutes and then reconnects automatically, which fits within Vercel's
function duration limits on paid plans. On the Hobby plan, connections close sooner and
the browser reconnects on its own.

If your database provider gives you a pooled URL (PgBouncer) for serverless, use it for
the dashboard's `DATABASE_URL`, and use the direct URL for migrations.

## Supabase as the database

- Use the session pooler (port 5432) for the API's `DATABASE_URL`: Prisma migrations
  need a session connection. Use the transaction pooler (port 6543, `?pgbouncer=true`) for
  the dashboard on serverless hosts.
- Connect as a dedicated role with `BYPASSRLS` (or the table owner). Every table has
  row-level security on with no policies (migration `enable_rls`), so Supabase's Data API
  and its public anon key see nothing. Add the same line for every new table.

## Dashboard on Netlify

`apps/dashboard/netlify.toml` is the Netlify equivalent of `vercel.json`. In the site
settings set **Package directory** to `apps/dashboard` and leave **Base directory** empty.
Set the same environment variables as for Vercel; Netlify's Next.js runtime is added
automatically.

The public site is `https://privex.world` (`www` redirects to it) and the API is
`https://api.privex.world`. Set `AUTH_URL=https://privex.world` on that site: wallet
sign-in is refused on any other host. `https://api.ericacfo.com` stays attached to the
API so agents connected before the move keep working; don't remove it.

## Bonded guarantees

1. Deploy the contracts to Base Sepolia with `pnpm --filter @aetherpay/contracts deploy`
   (see [guarantees.md](guarantees.md#contracts)); the multisig accepts ownership.
2. Set `BONDED_CHAIN_ID`, `BONDED_REGISTRY`, `BONDED_BOND_VAULT`, `BONDED_MONITOR_STAKING`,
   `BONDED_SETTLEMENT`, `BONDED_DISPUTE_COURT` and `BONDED_RPC_URLS` (a dedicated Base RPC)
   on the API **and** the dashboard.
3. On the API only, set `RELAYER_PRIVATE_KEY` in the host's secret store (never in a file):
   the wallet that submits monitor-signed roots, finalizes epochs and relays claims. Keep a
   little ETH on it for gas.
4. Run at least three monitors (`apps/monitor`, Dockerfile included), each in its own
   region with its own `MONITOR_PRIVATE_KEY`, registered in `MonitorStaking` and in the
   `Monitor` table (`address`, `region`, `active`).
5. Leave `FEES_ENABLED=false` for the pilot.

## Skills marketplace

1. On the API set `PUBLIC_API_URL` to its public URL (the OAuth issuer and connector URL).
2. To run instruction skills on the website, in the extension and in checks, set
   `SKILLS_ANTHROPIC_API_KEY` in the secret store of both the API and the dashboard. Without
   it, instruction skills still work inside Claude, and endpoint skills work everywhere.
   `SKILLS_DAILY_BUDGET_USD` (default 5) caps what that key may cost in 24 hours; set the same
   value on both.
3. On the dashboard set `PLATFORM_ADMINS` (wallet addresses or emails) for `/admin/skills`,
   and `NEXT_PUBLIC_AETHERPAY_TREASURY` to open credit top-ups.
4. Run the skill worker (`RUN_SKILL_WORKER=true`) in one API instance only.
5. Publish the browser extension: `pnpm --filter ./apps/extension build:store`,
   zip `apps/extension/dist`, upload it to the Chrome Web Store.

## 4. After deploying

- `GET https://<api>/ready` should return `{"ok":true}`.
- Sign in to the dashboard, create a project, a server key and an agent key, then run the
  [getting started](getting-started.md) flow against the deployed URLs
  (`AETHERPAY_API_URL=https://<api>`).
