# QuoteFlow AI — Backend

API for QuoteFlow AI (B2B RFQ → quote workflow). Owns business rules, persistence and all AI calls; the Next.js frontend ([QouteFlow-AI](https://github.com/sudhanshu30602/QouteFlow-AI)) never sees provider keys.

**Stack:** Node 22 · TypeScript · Fastify 5 · zod · Drizzle ORM · Supabase Postgres · Google Gemini · Vitest + PGlite

## Setup
```bash
nvm use            # Node 22
npm install
cp .env.example .env   # fill in DATABASE_URL, SUPABASE_URL and GEMINI_API_KEY
npm run db:migrate # create tables (refuses a database with foreign tables)
npm run dev        # http://127.0.0.1:4000/docs
```

## Scripts
| Command | What it does |
|---|---|
| `npm run dev` | Dev server with reload |
| `npm test` | Unit + API tests (in-memory Postgres via PGlite, fake AI; no network) |
| `npm run db:generate` / `npm run db:migrate` | Create / apply migrations from `src/db/schema.ts` |
| `npm run eval` | Extraction accuracy evals (see `evals/README.md`; `-- --set holdout`, `-- --self-test`) |
| `npm run typecheck` / `npm run lint` | Static checks |
| `npm run build` && `npm start` | Production build and run |

## AI extraction
`src/extraction/` turns raw RFQ text into a validated `RFQ` object (Gemini structured output + zod).
Defaults come from evals: `gemini-flash-lite-latest`, thinking `low`, prompt `v2` → **99.5%** field accuracy on the dev set, **98.8%** on the holdout set, ~2.5 s median latency. Full history: `evals/results/`.

Each Gemini call times out after 20 s and is retried, within 60 s per extraction. RFQs left `extracting` by a crash are marked `extraction_failed` automatically.

## API
Interactive docs (OpenAPI): **`/docs`** · spec: `/docs/json`

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/me` | Signed-in user and their organization (`membership: null` until they create one) |
| POST | `/v1/organizations` | Create an organization and become its owner (one per user for now) |
| POST | `/v1/rfqs/extract` | Save RFQ text, run AI extraction, return structured RFQ (201). On AI failure: 502 with `rfqId`, RFQ kept as `extraction_failed` |
| GET | `/v1/rfqs` | List RFQs, newest first (`limit`, `cursor`) |
| GET | `/v1/rfqs/:id` | RFQ with line items and latest extraction run (model, prompt, latency, tokens) |
| PUT | `/v1/rfqs/:id/review` | Save corrected fields and items as a draft, or confirm them (`reviewed`). 422 if required details are missing, 409 if the RFQ changed since it was loaded |
| GET | `/v1/products` | Search or list the catalogue (`q`, `active`, `limit`, `after`) |
| POST | `/v1/products` | Add a product. 409 if the SKU exists (case is ignored) |
| GET, PUT | `/v1/products/:id` | Read or replace a product. Deactivate with `active: false`; products are never deleted |
| POST | `/v1/products/import` | Add or update products from CSV, all or nothing |
| GET | `/v1/rfqs/:id/matches` | Product match of every item |
| POST | `/v1/rfqs/:id/matches` | Suggest products for undecided items of a confirmed RFQ |
| PUT | `/v1/rfqs/:id/matches/:itemId` | Choose a product, or `null` if nothing fits |

Errors: `{ "error": { "code": "VALIDATION_ERROR" \| "UNAUTHORIZED" \| "TOKEN_EXPIRED" \| "NO_ORGANIZATION" \| "NOT_FOUND" \| "EXTRACTION_FAILED" \| ..., "message": "..." } }`

**Auth:** send `Authorization: Bearer <Supabase access token>` on every `/v1` route. Tokens are verified locally with the project's public keys (ES256/RS256). The organization is looked up from the user's membership, never taken from the request; RFQ routes return 403 `NO_ORGANIZATION` until the user has one.

## Data model
`memberships` (Supabase user → organization, role) · `organizations` → `rfqs` → `rfq_items`, plus `extraction_runs` (audit trail of every AI call). Row Level Security is enabled on all tables with no policies, so Supabase's public REST API cannot read them; the backend enforces tenant scoping itself.
