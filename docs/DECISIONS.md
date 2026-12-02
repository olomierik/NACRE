# Decisions log

Record every decision and every verified Pearl fact here, with a source link.
Format: date — decision — why — source (if any).

## Repo foundation (M1)

- **2026-12-02 — Node 22 locally (`.nvmrc`), `engines.node >=20.12`.** 20.12 is the
  minimum for `process.loadEnvFile`, which we use to load the repo-root `.env` in dev.
- **2026-12-02 — TypeScript 6.0.x, not 7.x.** `typescript-eslint` 8.x supports
  `typescript >=4.8.4 <6.1.0`, so TS 7 would break type-aware linting.
- **2026-12-02 — ESLint 9.39 (maintenance line), not 10.** `eslint-config-next` pulls in
  `eslint-plugin-react`/`eslint-plugin-import`, which are not yet validated on ESLint 10.
  Revisit when they are.
- **2026-12-02 — Shared lint/TS config lives at the repo root** (`eslint.config.mjs`,
  `tsconfig.base.json`) instead of a `packages/config` package: fewer moving parts, same
  effect. `apps/web/eslint.config.mjs` extends the root config with Next.js rules.
- **2026-12-02 — Internal packages are compiled** (`tsc` → `dist`, `exports` points at
  `dist`). Turbo runs `^build` before `dev`/`typecheck`/`lint`/`test`. This works the same
  under Node, Vitest and Next without bundler-specific path tricks. In `pnpm dev` each
  package runs `tsc --watch`.
- **2026-12-02 — One error shape everywhere.** Every HTTP error from the API (both `/v1`
  and `/api`) uses the OpenAI error body `{error:{message,type,param,code}}`
  (`packages/shared/src/errors.ts`). Unknown errors become a generic 500; details are
  only logged.
- **2026-12-02 — Request ids are always server-generated** (`req_<uuid hex>`), and
  client-supplied `x-request-id` is ignored, because request ids later become
  idempotency keys for usage events and ledger debits.
- **2026-12-02 — `pnpm dev` starts Postgres + Redis via `docker compose` when Docker is
  available, otherwise assumes they're already running** (`scripts/dev.mjs`).
- **2026-12-02 — Prettier does not touch the hand-written docs** (`CLAUDE.md`,
  `README.md`, `docs/`).

## Auth & accounts (M2)

- **2026-12-02 — Supabase for database + auth (founder decision).** Supabase hosts
  Postgres and runs user auth (signup, email verification, password reset, TOTP 2FA,
  later Google login). Fastify keeps the inference API, API keys, billing and ledger. This
  replaces the ARCHITECTURE plan of our own Argon2id passwords, session cookies and CSRF;
  `User` no longer stores a password hash or TOTP secret.
- **2026-12-02 — Access tokens verified locally via JWKS (ES256/RS256 only), issuer
  `<SUPABASE_URL>/auth/v1`, audience `authenticated`; anonymous users rejected.**
  JWKS cache ≤ 10 min to match Supabase's edge cache. Sources: Supabase docs
  guides/auth/jwts.mdx ("Verifying a JWT from Supabase"), guides/auth/signing-keys.mdx,
  guides/auth/jwt-fields.mdx.
- **2026-12-02 — Server-side 2FA enforcement.** A password-only session (`aal1`) can't use
  protected routes if the user has a verified factor in `auth.mfa_factors` → 403
  `mfa_required`. Mirrors Supabase's documented restrictive-RLS pattern
  (guides/auth/auth-mfa.mdx). Fails closed if the lookup errors.
- **2026-12-02 — No CSRF tokens.** The dashboard calls the API with
  `Authorization: Bearer <access token>`, never cookies, so cross-site requests can't
  carry credentials. CORS allows only `WEB_ORIGIN`.
- **2026-12-02 — Personal account id = user id**, so concurrent first requests provision
  idempotently via upsert.
- **2026-12-02 — RLS on every table, no policies, client grants revoked.** Supabase exposes
  `public` through its Data API; only our API (table owner) may touch Nacre tables
  (guides/database/postgres/row-level-security.mdx). Enforced by `test/rls.test.ts`.
- **2026-12-02 — Prisma 7.10 (stable), not the 8.0 release candidate on npm `latest`.**
  `prisma-client` generator + `@prisma/adapter-pg`; runtime on the transaction pooler,
  migrations on `DIRECT_URL` (guides/database/prisma.mdx).
- **2026-12-02 — Tests never reset databases.** Prisma blocks `migrate reset` when run by
  an AI agent; integration tests use `migrate deploy` + per-test `TRUNCATE`, and refuse
  any database whose name doesn't end in `_test`.
- **2026-12-02 — Turborepo strict env:** runtime vars are listed in
  `globalPassThroughEnv`, `NEXT_PUBLIC_*` in `globalEnv` (they're inlined into builds).
- **2026-12-02 — Email-link redirects are relative-only** (`safeNextPath`) to prevent open
  redirects; the official Supabase sample redirects to any `next` value.
- **2026-12-02 — TOTP QR data URL is re-encoded.** supabase-js prefixes the raw SVG with
  `data:image/svg+xml;utf-8,` without URL-encoding (auth-js `mfa.enroll`).

## Verified Pearl facts

_None yet. Each entry must cite the file/URL in the official Pearl repo or docs._
