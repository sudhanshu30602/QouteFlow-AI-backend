# QuoteFlow AI Backend — Progress

> Maintained by **Jr**. Updated after every task. Product spec lives in the frontend repo (`PROJECT_MASTER_QuoteFlow_AI.md`).

## Step 1 — Backend + database
| # | Task | Status | Output |
|---|------|--------|--------|
| B1 | Scaffold: Fastify 5 + TS + Node 22, env validation, /health, Vitest, ESLint | ✅ Done | `main` |
| B2 | Move extraction engine + evals from frontend | ✅ Done | `src/extraction`, `evals/` — dev set re-run 99.5% (parity) |
| B3 | Drizzle schema + migrations, RLS on all tables, wrong-DB guard | ✅ Done — applied to QuoteFlow DB 2026-12-15 | `src/db`, `drizzle/` |
| B4 | RFQ API: extract / list / get, error envelope, CORS | ✅ Done | `src/routes/rfqs.ts`, `src/rfqs/` |
| B5 | OpenAPI (`/docs`) + 18 API tests on PGlite | ✅ Done | `test/` |
| B5.1 | Gemini call timeout + recovery of RFQs stuck in `extracting` | ✅ Done | `src/extraction/extract.ts`, `failStaleExtractions` in `src/rfqs/service.ts`, 4 new tests |
| B6 | Auth: Supabase JWT → organization membership, replaces demo org | ✅ Done · real sign-in not yet tested (needs a user) | `src/auth/`, `src/organizations/`, migration `0002`, branch `feat/auth` |
| B7 | RFQ review: edit, confirm, reopen; AI values kept for comparison; version check | ✅ Done · migration `0003` applied to the QuoteFlow DB 2026-12-15 | `src/rfqs/review.ts`, 12 tests, branch `feat/rfq-review` |
| B8 | Product catalogue: CRUD, search, CSV import, embeddings (F06) | ✅ Done · migration `0004` applied to the QuoteFlow DB 2026-12-19 | `src/products/`, branch `feat/catalogue-matching` |
| B9 | Product matching: exact SKU, hybrid search, AI comparison, human decision, evals (F11) | ✅ Done · holdout 92.3% fully correct, 0 wrong suggestions | `src/matching/`, `evals/matching/`, branch `feat/catalogue-matching` |
| B10 | Pricing engine + workspace quote settings (F12) | ✅ Done · 13 engine tests | `src/quotes/pricing.ts`, `GET/PUT /v1/settings`, migration `0005`, branch `feat/pricing-quotes` |
| B11 | Quotes: create from confirmed RFQ, edit draft, price preview, issue, new version (F13) | ✅ Done · 13 API tests | `src/quotes/service.ts`, `src/routes/quotes.ts`, branch `feat/pricing-quotes` |
| B12 | Quote PDF from the stored version (F15) | ✅ Done | `src/quotes/pdf.ts`, `GET /v1/quotes/:id/versions/:n/pdf`, branch `feat/pricing-quotes` |
| B13 | Prompt v3 trial: 5 new dev cases, fresh holdout2 labelled first | ✅ Done · **not adopted**: dev 99.5% vs 99.0%, but unseen holdout2 98.5% vs v2's 99.9%. v2 stays default | `evals/holdout2/`, `evals/README.md`, branch `feat/ai-intake` |
| B14 | Document intake: PDF/image upload → AI transcription → extraction; file kept; transcription runs audited (F07/F09) | ✅ Done · 7 tests · document eval 99.4–99.7% vs text 99.3–99.5% (3 runs) · migration `0006` | `src/extraction/transcribe.ts`, `evals/documents/`, branch `feat/ai-intake` |
| B15 | AI usage API: volume, failures, retries, latency, tokens, optional cost, corrections made in review, suggestion outcomes | ✅ Done · 3 tests | `src/usage/`, `GET /v1/ai-usage`, branch `feat/ai-intake` |
| B16 | Roles and team: 7 roles, permission checks on every write route, invitations by email, role changes, turning access off (F03) | ✅ Done · 4 tests | `src/auth/permissions.ts`, `src/organizations/`, `src/routes/team.ts`, migration 0007 (branch `feat/roles-approval`) |
| B17 | Approval: rules (discount limit, total threshold), submit, approve / reject / request changes, reopen, queue, recorded history (F14) | ✅ Done · 5 tests | `src/quotes/service.ts`, `quote_approvals` |
| B18 | Customers: CRUD, search, archive/restore, documented duplicate rule, link RFQs (suggested by same name or email), customer history with quotes; quotes use the linked record's name, address and tax ID (F05) | ✅ Done · 11 tests · migration `0008` applied to the QuoteFlow DB 2026-12-27 | `src/customers/`, `src/routes/customers.ts`, branch `feat/customers` |
| B19 | RFQ pipeline: owner, priority, due date, close as won/lost/cancelled/closed, reopen; list search, filters and due-date sort (F08) | ✅ Done, screens in the web app · 8 tests · migration `0009` applied to the QuoteFlow DB 2026-12-27 | `src/rfqs/pipeline.ts`, `test/pipeline.test.ts`, branch `feat/rfq-pipeline` (on top of `feat/customers`) |
| B20 | Sending quotes by email: suggested email, PDF attached and kept, live (Resend) or demo mode, failed sends with safe retry, full record per quote (F16) | ✅ Done, with screens in the frontend repo · 15 tests · no real email sent yet (needs a Resend key) · migration `0010` applied to the QuoteFlow DB 2026-12-27 | `src/email/mailer.ts`, `src/quotes/emails.ts`, branch `feat/send-quotes` |
| B21 | Follow-ups and customer timeline: plan, change, complete with a result and the next step, cancel; list with overdue/today/upcoming counts; notes, calls, meetings and messages; timeline with emails (F17) | ✅ Done, with screens in the frontend repo · 6 tests · migration `0011` applied to the QuoteFlow DB 2026-12-27 | `src/followups/`, `test/followups.test.ts`, branch `feat/follow-ups` (on top of `feat/send-quotes`) |
| B22 | Activity history (audit trail): every critical change to RFQs, matches, quotes, approvals, emails, follow-ups, customers, products, settings and the team, with actor, time and safe before/after; per RFQ and for the workspace (F20) | ✅ Backend done, screens not started · 5 tests · migration `0012` **not yet applied** to the QuoteFlow DB | `src/audit/`, `test/activity.test.ts`, branch `feat/activity-history` (on top of `feat/follow-ups`) |

**Branches:** `feat/rfq-api` (B2–B5.1) merged. `feat/rfq-review` (B6, B7) merged. `feat/catalogue-matching` (B8, B9) → PR to `main`. `feat/pricing-quotes` (B10–B12) is stacked on it: merge `feat/catalogue-matching` first.

## Decisions
- **TypeScript backend in its own repo** (Boss, 2026-12-14); Postgres on **Supabase**.
- Gemini SDK v3 pinned to `apiVersion: "v1beta"` (v1 lacks `-latest` aliases; evals were measured on v1beta).
- **RLS on, no policies**: Supabase REST must never expose RFQs; backend connects as owner and scopes by organization.
- Extraction is synchronous (~2 s) for now; move to a job queue when PDFs/OCR arrive.
- **Extraction timeouts** (2026-12-15): 20 s per Gemini call, 60 s total including retries. The SDK has no client timeout by default, and 1 of the first 3 live extractions hung for over 90 s. RFQs left `extracting` for 5+ minutes are marked `extraction_failed` at startup and every minute. Evals use longer limits because they also measure slow models.
- **Auth** (2026-12-15): tokens verified locally with Supabase's public keys (ES256), no shared secret. Organization comes from `memberships`, never from the client. One organization per user and roles `owner`/`member` until F03.

- **Activity history** (2026-12-27): events are written in the same transaction as the change, so neither exists without the other. Contact details, addresses, tax IDs and free text are recorded as "changed" without their values, because events can never be corrected. Names are looked up when reading. Any member can read an RFQ's history; only owners and admins see the whole workspace. Nothing from before this feature is recorded.
- **Follow-ups** (2026-12-27): linked to the RFQ, which leads to its quote and customer. Closing an RFQ hides its open follow-ups and locks them; reopening brings them back. Everyone who can edit RFQs can change or complete any follow-up, but sales reps only assign themselves. Notes can be added to closed RFQs and never change. Reminders are the overdue list for now; notifications come with F18.
- **Sending quotes** (2026-12-27): only the latest issued, still valid version of an open RFQ. Without RESEND_API_KEY and EMAIL_FROM the app is in demo mode: the email is recorded as `demo`, never `sent`. `sent` means the email service accepted it, not that it was delivered or read. The exact PDF is stored, and a retry reuses the same key, content and file, so the customer can't get it twice; retries stop after 23 hours because Resend forgets keys after 24. No per-workspace sending limit and no editable templates yet.
- **RFQ pipeline** (2026-12-27): the outcome is separate from the extraction status. Won needs an issued quote; lost, cancelled and closed need a reason. A closed RFQ is frozen (details, matches, quotes) until reopened; reopening clears the outcome. New RFQs start unassigned. Overdue = open and past the due date, in UTC. Everyone in a workspace can still see all its RFQs.
- **Matching** (2026-12-17): exact SKU wins without AI; otherwise word + vector search finds 10 candidates and Gemini says which ones fit: one, several or none. A suggestion is never final, a person accepts it. If the AI is down, items get plain search results. Rewording an item drops its match.
- **Embeddings** are filled in by a background job, 50 products a minute, because the free tier allows 100 texts a minute and matching needs some of them. Until then word search finds new products.
- **Pricing** (2026-12-19): only backend code calculates totals, using integers (no floating point). Order per line: gross, then discount, then net, then tax, each rounded half up to the currency's decimals (from Node's ICU data: INR 2, JPY 0, KWD 3). Totals are sums of the rounded lines. Unpriced lines are left out of the totals and block issuing. Limits: quantity 3 decimals, unit price 4, percentages 2, total below 1 trillion. The AI never sets prices or totals.
- **Settings per workspace** (Boss, 2026-12-19): currency, default tax %, member discount limit, validity days and seller details. Only the owner edits them. A quote version keeps its currency and rules even if the settings change later.
- **Quotes** (2026-12-19): one quote per RFQ, changes become versions. Creating one needs a confirmed RFQ and a decision on every item. Catalogue prices are filled in only when the currency and unit match the RFQ; otherwise a person prices the line. Issued versions are frozen, including the seller details copied at issue. Members can't give more than the discount limit; owners can. Draft saves use the same `updatedAt` check as reviews.
- **PDF** is drawn by the backend (pdfkit) from the stored version, so preview and download are the same file. Drafts say DRAFT. Amounts use the currency code because the built-in fonts have no ₹ glyph. No signatures or approval marks.
- **No cost or margin field yet:** F06 hides those from roles without permission, and roles arrive with F03.

## Known issues
- AI usage cost leaves out embedding calls: their tokens aren't logged yet.
- 2026-12-14: `DATABASE_URL` pointed at an **older, unrelated Supabase project**; migrations 0000–0001 were applied there (4 empty tables, 2 enums, `drizzle` schema, 1 demo-org row; nothing existing touched). 2026-12-15: `DATABASE_URL` corrected and connection verified and migrations applied to the QuoteFlow DB. Cleanup SQL written for Boss to run in the old project. `db:migrate` now refuses databases with foreign tables.
- `drizzle-kit` pulls an old `esbuild` (4 moderate dev-only advisories); not shipped in production.
- A real Supabase sign-in has not been tested against the API yet (no user exists for it). Covered so far: signed test tokens, and forged/missing tokens on the live server.
- The demo organization and its 7 test RFQs remain in the DB; no user belongs to it.
