# Kickoff prompt for Claude Code

Copy everything below the line into Claude Code, run from the root of an empty repo
that already contains `CLAUDE.md` and the `docs/` folder from this pack.

---

You are building **Nacre** (working name), a global SaaS with three parts in one product:

1. An **OpenAI-compatible AI inference API** for developers: one key for every model
   (Anthropic Claude, OpenAI, Google Gemini, OpenRouter, Groq, Together and others via
   provider adapters), with bring-your-own-key support, and the cheapest open models by
   routing to GPUs that mine the Pearl (PRL) proof-of-useful-work blockchain while
   serving AI.
2. A **compute network** where Pearl miners / GPU owners register endpoints, receive paid
   inference jobs, and get paid out.
3. A **non-custodial Pearl (PRL) wallet** built into the dashboard, used by miners to receive
   earnings and by anyone to hold, send and receive PRL safely.

Read these files fully before writing any code, in this order:

1. `CLAUDE.md` — rules you must follow throughout the project
2. `docs/PRODUCT.md` — what we are building and for whom
3. `docs/ARCHITECTURE.md` — system design, data model, API surface
4. `docs/WALLET.md` — wallet design and security requirements
5. `docs/BUILD_PLAN.md` — phases, milestones and acceptance criteria

Then:

1. Summarise back to me, in under 25 lines, your understanding of the system and list every
   item marked **VERIFY** in the docs, with how you will verify it (official Pearl GitHub
   repo, docs, node RPC). Do not guess any Pearl protocol detail.
2. Propose the exact folder structure and the list of dependencies you intend to use.
3. Wait for my "go", then implement **Phase 1 only** (`docs/BUILD_PLAN.md`), milestone by
   milestone. After each milestone: run typecheck, lint and tests, fix failures, and give me
   a short report (what was built, how to run it, what's next). Commit after each milestone
   with a clear message.

Never move to the next phase without my explicit approval.
