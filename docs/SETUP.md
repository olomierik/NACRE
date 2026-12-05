# Setup — Supabase (database + auth)

Nacre uses **Supabase** for Postgres and for user authentication (signup, email
verification, password reset, TOTP 2FA). The Fastify API verifies Supabase access tokens
itself and owns everything else (API keys, billing, ledger, routing).
Sources for every step are the Supabase docs in
[supabase/supabase `apps/docs/content/guides`](https://github.com/supabase/supabase/tree/master/apps/docs/content/guides).

## 1. Create the project
1. Create a Supabase project (choose the region closest to the API servers).
2. **JWT signing keys:** Project Settings → JWT Keys. New projects use asymmetric keys
   (ES256) by default. If yours still uses the legacy shared secret, migrate to an ES256
   signing key — the API only accepts ES256/RS256 tokens verified against
   `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (guides/auth/signing-keys).
3. **API keys:** copy the *publishable* key (`sb_publishable_…`) for the web app. Nacre
   never needs the secret/service-role key in M2.

## 2. Auth settings
- **Email confirmations: ON** (Authentication → Sign In / Providers → Email → *Confirm
  email*). The API treats any valid token as a verified email address.
- **Anonymous sign-ins: OFF.** (The API rejects anonymous tokens anyway.)
- **MFA:** TOTP enrolment and verification enabled (Authentication → Multi-Factor).
- **Minimum password length:** 12 (matches the web form).
- **URL configuration:** Site URL = the web app URL (e.g. `http://localhost:3000` in dev);
  add `<site>/dashboard` and `<site>/reset-password` to the redirect allow-list.
- **Email templates** (guides/auth/passwords.mdx — server-side token exchange). Point the
  links at our handler:
  - *Confirm signup:* `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next={{ .RedirectTo }}`
  - *Reset password:* `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password`
  - *Change email:* `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email_change&next=/dashboard`
- Configure a custom SMTP sender before launch (Supabase's default sender is rate limited).

## 3. Database user for Prisma
Follow guides/database/prisma.mdx: create a dedicated `prisma` user (with `bypassrls`)
and grant it the `public` schema. Then let it read MFA status, which the API needs to
block password-only sessions for users with 2FA enabled.

The `auth` schema belongs to `supabase_admin`, and `postgres` holds `USAGE` on it without
grant option, so `grant usage on schema auth to prisma` silently does nothing and the API
fails with "permission denied for schema auth". Instead, run this once in the SQL Editor
(as `postgres`): a function owned by `postgres` (which has `bypassrls`) reads the table,
and `prisma` may only call it. `nacre_private` is not in the Data API's exposed schemas.

```sql
create schema if not exists nacre_private;
revoke all on schema nacre_private from public;

create or replace function nacre_private.has_verified_mfa(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.mfa_factors
    where user_id = uid and status = 'verified'
  );
$$;

revoke all on function nacre_private.has_verified_mfa(uuid) from public, anon, authenticated;
grant usage on schema nacre_private to prisma;
grant execute on function nacre_private.has_verified_mfa(uuid) to prisma;
```

## 4. Environment variables
| Variable | Where | Value |
| --- | --- | --- |
| `DATABASE_URL` | api | Transaction pooler, port **6543**, append `?pgbouncer=true` |
| `DIRECT_URL` | api (migrations) | Session pooler / direct, port **5432** |
| `SUPABASE_URL` | api | `https://<ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_URL` | web | same as above |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | web | `sb_publishable_…` |

Then run `pnpm db:deploy` (or `pnpm db:migrate` in dev) to create Nacre's tables.

## 5. Security notes
- Every Nacre table lives in `public` with **row level security enabled and no policies**,
  and `anon`/`authenticated` grants revoked, so the Supabase Data API exposes nothing.
  `apps/api/test/rls.test.ts` fails if a new table forgets this.
- Optionally remove `public` from *Exposed schemas* (Project Settings → Data API) as a
  second layer.

## 6. Stripe (credits and plans)
Billing endpoints return 503 until these are set. Use **test mode** keys outside production.

1. **API key:** Dashboard → Developers → API keys → secret key → `STRIPE_SECRET_KEY`
   (`sk_test_…` / `sk_live_…`). A restricted key also works if it can write Customers,
   Checkout Sessions and Billing Portal sessions and read Subscriptions.
2. **Plans (optional):** create a Product per plan with a recurring Price; put the Price ids
   in `STRIPE_PRICE_PRO` / `STRIPE_PRICE_TEAM`. A plan without a Price id shows as *Soon*.
   Prices are managed in Stripe only.
3. **Billing Portal:** Settings → Billing → Customer portal → activate it, and allow
   cancellation / payment-method updates as you prefer.
4. **Webhook:** add an endpoint `https://<api-host>/api/stripe/webhook` with these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `charge.refunded`. Copy its signing secret to
   `STRIPE_WEBHOOK_SECRET` (`whsec_…`).
5. **Locally:** `stripe listen --forward-to localhost:4000/api/stripe/webhook` prints a
   `whsec_…` secret for `.env`; pay with test card `4242 4242 4242 4242`.

Optional: `TOPUP_MIN_CENTS` (default 500) and `TOPUP_MAX_CENTS` (default 100000).

## 7. Admins, monitoring and backups

- **Admin console** (`/dashboard/admin`): an admin is a user with role `admin`, granted only
  by the seed: `SEED_ADMIN_EMAILS=you@example.com pnpm db:seed` (the user must have signed up
  first). Admins must turn on 2FA; the console refuses sessions that haven't passed it.
- **Error reporting:** set `SENTRY_DSN` (and optionally `SENTRY_ENVIRONMENT`). Request data,
  user identity, breadcrumbs, keys, tokens and prompts are never sent.
- **Product emails:** set `RESEND_API_KEY` (Resend → API Keys, "Sending access" for the
  ericacfo.com domain) on the API. It emails miners when their payout address changes and
  developers when a provider rejects their saved key. `EMAIL_FROM` defaults to
  `Erica CFO Labs <no-reply@ericacfo.com>`. Without the key these emails are only logged.
- **Tracing:** set `OTEL_EXPORTER_OTLP_ENDPOINT` (any OTLP collector; standard `OTEL_*`
  variables apply). Start the API with `pnpm --filter @nacre/api start`, which loads the
  instrumentation first.
- **Backups:** see [BACKUPS.md](BACKUPS.md) — use a paid Supabase plan with PITR, plus daily
  `pnpm db:backup` dumps stored off-site.
- **Status page:** set `NEXT_PUBLIC_STATUS_URL` to your hosted status page to link it from the
  site footer and dashboard.
- **Load test:** see [loadtest/README.md](../loadtest/README.md).

## 8. Pearl regtest (wallet API development)

With Docker: `docker compose --profile chain up -d pearld` builds `pearld` from the official
Pearl source (pinned commit) and runs it on regtest with `--txindex`. Then set:

```
PEARL_NETWORK=regtest
PEARL_RPC_URL=http://127.0.0.1:18334
PEARL_RPC_USER=nacre
PEARL_RPC_PASS=nacre-regtest
```

The API indexes the chain in the background and serves `/wallet/*`. Mine blocks with
`prlctl --regtest --notls --rpcuser=nacre --rpcpass=nacre-regtest generate 1` (about a minute
per block on CPU; coins are spendable after 100 confirmations). Don't use `setgenerate true`:
pearld's CPU miner waits for peers, so on a lone regtest node it never mines. pearld wipes
its regtest chain every time it starts, so after a restart you mine from block 0 again. The default mining address
comes from the **public** BIP-39 test mnemonic `abandon … about`; use it on regtest only. To
mine to your own wallet, set `PEARL_MINING_ADDRESS`.

Without Docker, build the binaries from the Pearl repo (`task build:blockchain`, needs Rust
and Go) and run `pearld --regtest --notls --txindex --addrindex --rpcuser=… --rpcpass=…
--miningaddr=…`. The real-node test is `test/regtest.live.test.ts` (see its header for the
env vars); it needs the node mining to the default address past 101 blocks and an `oyster`
wallet created from the same test mnemonic (it receives the test payment).

## 9. Miner payouts (payout signer)

Payouts are prepared by the API and paid by `apps/payout-signer`, a separate process that
holds the hot wallet. Run it on its own host or container with **no inbound ports**. It
only calls the API.

1. Generate two secrets and put them in the API's environment:

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"  # PAYOUT_BATCH_SIGNING_KEY
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"     # PAYOUT_SIGNER_TOKEN
   ```

   The API's **Admin → Payouts** page then shows the batch-signing public key.
2. Create the hot wallet's mnemonic on a trusted machine. The Nacre web wallet works: it
   creates the mnemonic in the browser. Write it into a file readable only by the signer
   (`chmod 600`). Keep only what a week of payouts needs in it.
3. Configure the signer from `apps/payout-signer/.env.example`:
   - `SIGNER_API_URL`
   - `SIGNER_API_TOKEN` (the same value as `PAYOUT_SIGNER_TOKEN`)
   - `SIGNER_BATCH_PUBLIC_KEY`
   - `PEARL_NETWORK`
   - `SIGNER_MNEMONIC_FILE`
   - the caps
   - `SIGNER_STATE_DIR` on a persistent volume. It holds the journal that stops a batch
     being paid twice. Back it up.
4. Build and start it: `pnpm --filter @nacre/payout-signer build && pnpm --filter
   @nacre/payout-signer start`. Its first log line shows `fundAddress` and `changeAddress`.
   Send PRL to `fundAddress`. Set `PAYOUT_HOT_WALLET_ADDRESSES=<fundAddress>,<changeAddress>`
   on the API so it can show the hot-wallet balance and check change outputs.
5. Each Monday (UTC) a draft batch appears on **Admin → Payouts**. Review it, enter the PRL
   price, and approve. The signer pays it within `SIGNER_POLL_MS`, and the batch is
   confirmed after `PAYOUT_CONFIRMATIONS` blocks.

To turn payouts off, set `PAYOUTS=off`: no batches are prepared, and confirmations stop
being tracked until it is turned back on. Rotating the batch key: set a new
`PAYOUT_BATCH_SIGNING_KEY`, then update `SIGNER_BATCH_PUBLIC_KEY`. Batches approved with
the old key are refused, and their payouts return to the miners' balances. Rotating the
token: change both sides together.

## 10. Miner agent

Miners connect GPUs with **Miner → Add GPU → Nacre agent**: the console shows a one-line
command (`curl -fsSL <api>/agent/install.sh | sudo NACRE_TOKEN='nat_…' bash`) for the GPU
box. For that to work in production:

1. Set `API_PUBLIC_URL` to the API's public HTTPS URL. The command and the agent's
   `wss://` URL are built from it. Without it they come from each request's host, which is
   wrong behind some proxies.
2. Make sure the proxy in front of the API passes WebSocket upgrades on `/agent/v1/connect`
   and does not cut idle connections in under 60 s (agents send a heartbeat every 15 s).
3. Deploy the API with `apps/agent/install.sh` next to it (the API serves it from the
   repository checkout; `GET /agent/install.sh` returns 404 `installer_missing` otherwise).
4. Publish the agent image: bump `apps/agent/nacre_agent/__init__.py`'s `__version__`, then
   push the tag `agent-v<version>`. The **Agent image** workflow tests the agent and pushes
   `ghcr.io/<owner>/nacre-agent:<version>` and `:latest`. Make the package public in
   GitHub (Packages → nacre-agent → settings) so boxes can pull it without logging in.
   `AGENT_IMAGE`, `AGENT_MINER_IMAGE` and `AGENT_NODE_IMAGE` choose what boxes run.

Local development: `cd apps/agent && uv sync && uv run pytest`. To run the agent against a
local API without a GPU, create an agent endpoint in the console, then run
`NACRE_CONNECT_URL=ws://localhost:4000/agent/v1/connect NACRE_TOKEN=nat_… VLLM_API_KEY=x
uv run nacre-agent`. It connects and reports vLLM as down until something serves
127.0.0.1:8000.

## 11. GPU marketplace listing fee (Robinhood Chain)

Off until you set `LISTING_FEE_ADDRESS`. When on, a GPU listing gets traffic only while its
monthly fee (5 USD in ETH) is paid.

1. Create an ETH wallet **offline** for the fees (hardware wallet recommended). Put only its
   public `0x…` address in `LISTING_FEE_ADDRESS` on the API. Its keys never go on a server.
2. Set `ROBINHOOD_RPC_URL` to a provider endpoint (e.g. Alchemy's Robinhood Chain URL with
   your key). The public RPC works but is rate-limited. Treat the URL as a secret if it has a key.
3. Optional: `LISTING_FEE_USD_MICROS` (default 5000000 = $5), `LISTING_FEE_PERIOD_DAYS` (30),
   `LISTING_FEE_QUOTE_MINUTES` (30), `LISTING_FEE_MIN_AGE_SECONDS` (1200),
   `ROBINHOOD_CHAIN_ID` (4663; 46630 for testnet with the testnet RPC).
4. Refunds appear under **Admin → Listing fees**. Send each from the fee wallet on Robinhood
   Chain, then paste the transaction hash there.

## 12. Mobile wallet (Expo)

The phone app (`apps/mobile`) talks only to the public `/wallet` endpoints; it has no
Nacre login and holds no Nacre secrets.

1. `cp apps/mobile/.env.example apps/mobile/.env` and set `EXPO_PUBLIC_API_URL`. A phone
   cannot reach `localhost`: use your computer's LAN address (for example
   `http://192.168.1.10:4000`; the API listens on all interfaces by default). The value is
   built into the app, so it is public.
2. Build the shared packages once: `pnpm build` (or `pnpm --filter @nacre/wallet-app build`).
3. Biometric unlock needs a development build, not Expo Go (Expo Go lacks the Face ID
   permission text): `cd apps/mobile && npx expo run:ios` or `npx expo run:android` with
   Xcode / Android Studio installed, or an EAS build. Simulators don't ask for biometrics
   when reading secrets, so check biometric unlock on real devices.
4. Checks: `pnpm --filter @nacre/mobile test` (logic) and
   `pnpm --filter @nacre/mobile bundle:check` (bundles for both platforms, as CI does).

Before a store build, set `ios.bundleIdentifier` and `android.package` in `app.json`
(not set yet: they depend on the published domain). Things to try on a device before
release: create, lock, unlock with password and with biometrics, change the enrolled
biometrics (the app should turn biometric unlock off and ask for the password), send on
regtest, background the app for over a minute (it should lock), and how long unlocking
takes (scrypt N=2^17 runs in JavaScript).

## 13. Mining pool (`apps/pool`)

Off until you deploy it and set `POOL_STRATUM_URL` on the API. The pool holds no keys:
each block's coinbase pays the miners and the fee address directly.

1. **Mainnet pearld.** The node from §14, fully synced. The pool uses
   `PEARL_RPC_URL=http://pearld.railway.internal:44107` and the node's user and password
   as references (`${{pearld.PEARL_RPC_USER}}`, `${{pearld.PEARL_RPC_PASS}}`).
2. **Fee address.** Create a Pearl Taproot address **offline** for the pool fee. Only the
   address goes on the server.
3. **Railway service** from this repo, root `apps/pool`, Dockerfile `apps/pool/Dockerfile`
   (it builds Pearl's zk-pow library; the first build is slow). Variables:
   - `DATABASE_URL` (same database as the API), `PEARL_NETWORK=mainnet`,
     `PEARL_RPC_URL`, `PEARL_RPC_USER`, `PEARL_RPC_PASS` (`PEARL_RPC_CERT` if pearld uses TLS),
     `POOL_FEE_ADDRESS`.
   - Optional: `POOL_FEE_BPS` (1000 = 10 %), `POOL_SHARE_SECONDS` (180),
     `POOL_START_DIFFICULTY` (1024), `POOL_WINDOW_FACTOR` (8), `POOL_MIN_PAYOUT_GRAINS`
     (10000), `POOL_MAX_OUTPUTS` (200), `POOL_JOB_REFRESH_SECONDS` (600),
     `POOL_SHARE_RETENTION_DAYS` (30), `POOL_MAX_CONNECTIONS` (1000), `POOL_MAX_PER_IP`
     (32), `POOL_COINBASE_TAG` (`/ericacfo/`), `POOL_TLS_LISTEN` + `POOL_TLS_CERT` +
     `POOL_TLS_KEY` for `stratum+ssl`.
   - Health check path `/health` on port 8080 (`POOL_HEALTH_LISTEN`).
4. **Public TCP port.** In Railway, add a TCP proxy to port 3333. Point a DNS name at it
   (e.g. a CNAME `pool.ericacfo.com`) and use the proxy's port.
5. **API.** Set `POOL_STRATUM_URL=stratum+tcp://<host>:<port>` and the same `POOL_FEE_BPS`
   on the API. The `/pool` page and the miner console then show the pool.
6. **Miners** add `NACRE_POOL_URL=<that URL>` (and optionally `NACRE_POOL_WORKER`) to the
   agent installer line.

Check before opening it to the public: a legal review of operating a pool, and a first
block found on mainnet with the split as expected (`pool_blocks`, `pool_payouts`).

## 14. Pearl node for the wallet and the pool (`infra/pearld`)

Without a node the web wallet shows "The Pearl node is not available right now" and the
pool cannot start. One mainnet node serves both, over Railway's private network.

1. **Railway service** `pearld` (the name matters: others reach it at
   `pearld.railway.internal`) from this repo, root directory `infra/pearld`. It runs Pearl's
   official image, pinned by digest, with a start script that writes the config.
2. **Volume** mounted at `/root/.pearld`. Every block carries its ZK certificate (about
   60 KB), so the full mainnet chain was about 9 GB at height 152,800 (December 2026) and
   grows about 30 MB a day. The Hobby plan allows volumes up to 5 GB, Pro up to 1000 GB
   (https://railway.com/pricing).
   - **Hobby (what we run): pruned node.** Set `PEARL_PRUNE_MIB=2560`. The node keeps about
     2.5 GB of recent blocks (some 40,000 blocks, about 80 days) and deletes older ones; disk
     use stays near 3.2 GB. The API's indexer reads blocks in batches of 100 and catches up
     faster than the node syncs, so it reads each block before the node deletes it. If the
     indexer is ever stopped for longer than the pruned window, its log says the node no
     longer has a block: empty the volume and let the node resync.
   - **Pro:** leave `PEARL_PRUNE_MIB` unset and use a volume of 50 GB or more.
3. **Variables:** `PEARL_RPC_USER` (e.g. `nacre`), `PEARL_RPC_PASS` (24+ random
   letters and digits; paste it yourself, keep it nowhere else) and, on Hobby,
   `PEARL_PRUNE_MIB=2560`. Optional `PEARL_NETWORK` (`mainnet` default, or `testnet` /
   `testnet2`).
4. **No public networking.** RPC listens on port 44107 inside the private network only
   (WireGuard-encrypted between services, so TLS is off); the node makes outbound
   connections to peers and accepts none.
5. **API variables:** `PEARL_NETWORK=mainnet`,
   `PEARL_RPC_URL=http://pearld.railway.internal:44107`,
   `PEARL_RPC_USER=${{pearld.PEARL_RPC_USER}}`, `PEARL_RPC_PASS=${{pearld.PEARL_RPC_PASS}}`.
   The API's indexer then copies every output into `chain_tx_outs`, from the first block.
   Early blocks hold only the coinbase; recent ones carry up to a dozen or so transactions
   (sampled December 2026), so expect hundreds of thousands of rows. Check the table size
   after the first sync and keep watching it against your Supabase plan (500 MB on free).
6. **Sync.** The node first downloads the whole chain, then the indexer catches up. Until
   both finish, wallet balances and history are incomplete. `GET /wallet/tip` on the API
   shows the indexed height.

## Local development without a Supabase project
Plain Postgres works for the API and tests. The API's 2FA check calls
`nacre_private.has_verified_mfa`, which reads `auth.mfa_factors`, so create stand-ins once
in your local database (the tests do this themselves, in `apps/api/test/global-setup.ts`):

```sql
create schema if not exists auth;
create table if not exists auth.mfa_factors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  status text not null
);
create schema if not exists nacre_private;
create or replace function nacre_private.has_verified_mfa(uid uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from auth.mfa_factors where user_id = uid and status = 'verified');
$$;
```

To sign in locally you still need a Supabase project (or the Supabase CLI's local stack,
`supabase start`, which needs Docker).
