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

## Verified Pearl facts

_None yet. Each entry must cite the file/URL in the official Pearl repo or docs._
