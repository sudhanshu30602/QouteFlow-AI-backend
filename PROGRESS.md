# QuoteFlow AI Backend — Progress

> Maintained by **Jr**. Updated after every task. Product spec lives in the frontend repo (`PROJECT_MASTER_QuoteFlow_AI.md`).

## Step 1 — Backend + database
| # | Task | Status | Output |
|---|------|--------|--------|
| B1 | Scaffold: Fastify 5 + TS + Node 22, env validation, /health, Vitest, ESLint | ✅ Done | `main` |
| B2 | Move extraction engine + evals from frontend | ✅ Done | `src/extraction`, `evals/` — dev set re-run 99.5% (parity) |
| B3 | Drizzle schema + migrations, RLS on all tables, wrong-DB guard | ✅ Code done · ⛔ **not applied to QuoteFlow DB** | `src/db`, `drizzle/` |
| B4 | RFQ API: extract / list / get, error envelope, CORS | ✅ Done | `src/routes/rfqs.ts`, `src/rfqs/` |
| B5 | OpenAPI (`/docs`) + 18 API tests on PGlite | ✅ Done | `test/` |
| B6 | Auth: Supabase JWT → organization membership, replace demo org | ⬜ Next (needs approval) | — |

**Branch:** `feat/rfq-api` (B2–B5) → PR to `main`.

## Decisions
- **TypeScript backend in its own repo** (Boss, 2026-12-14); Postgres on **Supabase**.
- Gemini SDK v3 pinned to `apiVersion: "v1beta"` (v1 lacks `-latest` aliases; evals were measured on v1beta).
- **RLS on, no policies**: Supabase REST must never expose RFQs; backend connects as owner and scopes by organization.
- Extraction is synchronous (~2 s) for now; move to a job queue when PDFs/OCR arrive.

## Known issues
- ⛔ 2026-12-14: `DATABASE_URL` pointed at an **older, unrelated Supabase project**; migrations 0000–0001 were applied there (4 empty tables, 2 enums, `drizzle` schema, 1 demo-org row; nothing existing touched). Awaiting Boss: correct connection string + OK to remove those objects. `db:migrate` now refuses databases with foreign tables.
- `drizzle-kit` pulls an old `esbuild` (4 moderate dev-only advisories); not shipped in production.
- No auth yet → do not deploy publicly before B6.
