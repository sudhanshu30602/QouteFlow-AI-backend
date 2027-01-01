# QuoteFlow AI — Backend

API for QuoteFlow AI (B2B RFQ → quote workflow). Product overview, architecture and eval results: see the [web app README](https://github.com/sudhanshu30602/QouteFlow-AI#readme). Owns business rules, persistence and all AI calls; the Next.js frontend ([QouteFlow-AI](https://github.com/sudhanshu30602/QouteFlow-AI)) never sees provider keys.

**Stack:** Node 22 · TypeScript · Fastify 5 · zod · Drizzle ORM · Supabase Postgres + pgvector · Google Gemini · pdfkit · Vitest + PGlite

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
| `npm run eval:documents` | Document intake evals: PDFs and scans vs pasted text (see `evals/documents/README.md`) |
| `npm run eval:matching` | Product matching evals (see `evals/matching/README.md`; `-- --set holdout`) |
| `npm run eval:clarifications` | Wording of customer questions (see `evals/clarifications/README.md`; `-- holdout`) |
| `npm run demo:seed -- <email>` | Create the demo workspace for a confirmed account that has none yet. Writes to `DATABASE_URL`, uses the real AI, sends no email |
| `npm run typecheck` / `npm run lint` | Static checks |
| `npm run build` && `npm start` | Production build and run |

## AI extraction
`src/extraction/` turns raw RFQ text into a validated `RFQ` object (Gemini structured output + zod).
Defaults come from evals: `gemini-flash-lite-latest`, thinking `low`, prompt `v2` → **99.5%** field accuracy on the dev set, **98.8%** on the holdout set, ~2.5 s median latency. Full history: `evals/results/`.

Each Gemini call times out after 20 s and is retried, within 60 s per extraction. RFQs left `extracting` by a crash are marked `extraction_failed` automatically.

## Document intake
`src/extraction/transcribe.ts` turns a PDF or photo into plain text (Gemini reads the file; tables become ` | ` rows; injected text is kept word for word so extraction can flag it). The text then goes through normal extraction, so the extraction evals still apply. On 12 rendered PDFs and degraded scans, accuracy from documents matched pasted text (99.4–99.7% vs 99.3–99.5%, 3 runs); see `evals/documents/README.md` for the limits.

## API
Interactive docs (OpenAPI): **`/docs`** · spec: `/docs/json`

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/me` | Signed-in user, their organization, role and permissions (`membership: null` until they create or join one), and open invitations for their email |
| POST | `/v1/organizations` | Create an organization and become its owner (one per user for now) |
| POST | `/v1/invitations/:id/accept` | Join the organization that invited your email |
| GET | `/v1/team` | Members and open invitations |
| POST | `/v1/team/invitations` | Invite by email with a role (owners and admins; only an owner can invite an owner). No email is sent |
| POST | `/v1/team/invitations/:id/revoke` | Cancel an open invitation |
| PUT | `/v1/team/members/:userId` | Change a member's role or turn their access off/on. Not yourself; an active owner always remains |
| POST | `/v1/rfqs/extract` | Save RFQ text, run AI extraction, return structured RFQ (201). On AI failure: 502 with `rfqId`, RFQ kept as `extraction_failed` |
| POST | `/v1/rfqs/extract-document` | Same, from a PDF/PNG/JPEG/WebP up to 5 MB (base64). AI transcribes it to text first; the file is kept. Type checked from content |
| GET | `/v1/rfqs/:id/document` | Download the file an RFQ was created from |
| GET | `/v1/rfqs` | Search and filter RFQs: `q`, `status`, `state` open/closed/all, `outcome`, `owner` (user id, `me`, `none`), `priority`, `overdue`, `receivedFrom`/`receivedTo`; `sort` newest or due; `limit`, `cursor` |
| GET | `/v1/rfqs/:id` | RFQ with line items, latest extraction run (model, prompt, latency, tokens), where each value the AI read is written in the text (`evidence`), linked customer and suggested customers |
| PUT | `/v1/rfqs/:id/review` | Save corrected fields and items as a draft, or confirm them (`reviewed`). 422 if required details are missing, 409 if the RFQ changed since it was loaded |
| PUT | `/v1/rfqs/:id/plan` | Change owner, priority or due date; only the fields sent. Sales reps can only take unassigned RFQs or release their own |
| POST | `/v1/rfqs/:id/close` | Close as `won` (needs an issued quote), `lost`, `cancelled` or `closed` (these need a reason). Details, matches and quotes are then frozen: 409 `RFQ_CLOSED` |
| POST | `/v1/rfqs/:id/reopen` | Reopen a closed RFQ and clear its outcome |
| GET | `/v1/dashboard` | Open RFQs (new, unassigned, overdue, due soon, by status), follow-ups, your own work, quote values by status and currency, and results of the last 30 days. Each number is defined in `src/dashboard/schemas.ts` |
| GET | `/v1/rfqs/:id/activity` | An RFQ's history (details, matches, quotes, emails, follow-ups): who, what, when and safe before/after values. `limit`, `before` |
| GET | `/v1/activity` | The whole workspace's activity, including team and settings. Owners and admins only. `entity`, `actor`, `limit`, `before` |
| GET | `/v1/notifications` | Your own notifications, newest first, with the unread count. `unread`, `limit`, `before` |
| GET | `/v1/notifications/unread-count` | Only the count, for the menu |
| PUT | `/v1/notifications/:id` | Mark one read or unread |
| POST | `/v1/notifications/read-all` | Mark everything up to an id as read |
| GET, PUT | `/v1/notifications/preferences` | The kinds you turned off |
| GET | `/v1/follow-ups` | Follow-ups across RFQs: `state` open/done, `assignee` (user id or `me`), `due` overdue/today/upcoming, `limit`, `cursor`; with counts |
| POST | `/v1/rfqs/:id/follow-ups` | Plan a follow-up (`title`, `dueDate`, `assigneeId`). Sales reps can only give them to themselves |
| PUT | `/v1/follow-ups/:id` | Change an open follow-up |
| POST | `/v1/follow-ups/:id/complete`, `/cancel` | Finish it. Completing takes a `result` and can plan the `next` one. 409 `FOLLOW_UP_FINISHED` if already finished |
| GET | `/v1/rfqs/:id/timeline` | Open follow-ups, and notes, emails and completed follow-ups, newest first |
| POST | `/v1/rfqs/:id/notes` | Record a `note`, `call`, `meeting` or customer `message`. Can't be changed later |
| GET, POST | `/v1/rfqs/:id/clarifications` | Messages with questions sent to the customer, with answers; POST records one a person sent (QuoteFlow doesn't send it) |
| POST | `/v1/rfqs/:id/clarifications/draft` | Suggest a message for chosen open questions. Saves nothing; `wording` says whether the AI was used |
| POST | `/v1/rfqs/:id/clarifications/:clarificationId/answer` | Record the answer; `resolved` questions leave the RFQ's `missingInfo` |
| GET | `/v1/customers` | Search or list customers by name (`q`, `status` active/archived/all, `limit`, `after`) |
| POST | `/v1/customers` | Add a customer. 409 `DUPLICATE_CUSTOMER` (with the existing `customerId`) if the name matches one (see Customers) |
| GET, PUT | `/v1/customers/:id` | Read a customer with its RFQs and quotes, or replace its details |
| POST | `/v1/customers/:id/archive`, `/restore` | Archive or restore. Customers are never deleted |
| PUT | `/v1/rfqs/:id/customer` | Link an RFQ to a customer (`customerId`, or `null` to unlink). 409 `CUSTOMER_ARCHIVED` for an archived customer |
| POST | `/v1/rfqs/:id/customer` | Add a customer and link the RFQ to it in one step |
| GET | `/v1/products` | Search or list the catalogue (`q`, `active`, `limit`, `after`) |
| POST | `/v1/products` | Add a product. 409 if the SKU exists (case is ignored) |
| GET, PUT | `/v1/products/:id` | Read or replace a product. Deactivate with `active: false`; products are never deleted |
| POST | `/v1/products/import` | Add or update products from CSV, all or nothing |
| GET | `/v1/rfqs/:id/matches` | Product match of every item |
| POST | `/v1/rfqs/:id/matches` | Suggest products for undecided items of a confirmed RFQ |
| PUT | `/v1/rfqs/:id/matches/:itemId` | Choose a product, or `null` if nothing fits |
| GET | `/v1/ai-usage` | AI runs, failures, retries, p50/p95 latency, tokens, optional cost estimate, daily runs, review corrections and suggestion outcomes (`days`, default 30) |
| GET, PUT | `/v1/settings` | Workspace quote settings: currency, default tax, discount limit, approval threshold, validity, seller details. PUT: owners and admins |
| GET, PUT | `/v1/settings/logo` | Company logo printed on quotes, as PNG. PUT: owners and admins, PNG, JPEG or WebP up to 2 MB as base64; `null` removes it |
| GET | `/v1/quotes/:id/costs` | Costs and margins of a version. Only roles with `viewCosts`; never part of the quote, its PDF or emails |
| POST | `/v1/quotes/:id/submit` | Ask for approval; locks the draft. 409 `APPROVAL_NOT_NEEDED` if the rules don't apply |
| POST | `/v1/quotes/:id/decision` | `approve`, `reject` or `request_changes` (reason required) on the version waiting. Not on your own submission, unless you're an owner |
| POST | `/v1/quotes/:id/reopen` | Withdraw a request or reopen an approved version; the approval is dropped |
| GET | `/v1/approvals` | Versions waiting for a decision, oldest first |
| POST | `/v1/rfqs/:id/quotes` | Create the RFQ's quote (one per RFQ). 409 until the RFQ is confirmed and every item has a decision; 422 until a currency is set |
| GET | `/v1/quotes` | Quotes with their latest version (`rfqId` to filter) |
| GET | `/v1/quotes/:id` | Quote with one version (`version`, default latest), version list and the RFQ's open questions |
| GET | `/v1/quotes/:id/emails` | Emails of the quote, live or demo mode, and a suggested email for the latest version (or why it can't be sent) |
| POST | `/v1/quotes/:id/emails` | Email the latest issued version with its PDF. Always returns the record: check `status` (`sent`, `demo`, `failed`). The same `requestId` never sends twice |
| POST | `/v1/quotes/:id/emails/:emailId/retry` | Try a failed email again with the same content and idempotency key |
| POST | `/v1/quotes/:id/price` | Totals for unsaved edits, from the same code that saves them. Saves nothing |
| PUT | `/v1/quotes/:id/draft` | Replace the draft's lines, charges and terms. 409 if issued or changed since loaded; 422 for invalid numbers or a discount above the member limit |
| POST | `/v1/quotes/:id/issue` | Freeze the draft. 422 lists what's missing (prices, validity, customer, seller name) |
| POST | `/v1/quotes/:id/versions` | New draft version copied from the latest issued one |
| GET | `/v1/quotes/:id/versions/:n/pdf` | The version as PDF, drawn from stored values; drafts are marked DRAFT |

Errors: `{ "error": { "code": "VALIDATION_ERROR" \| "UNAUTHORIZED" \| "TOKEN_EXPIRED" \| "NO_ORGANIZATION" \| "NOT_FOUND" \| "EXTRACTION_FAILED" \| ..., "message": "..." } }`

**Auth:** send `Authorization: Bearer <Supabase access token>` on every `/v1` route. Tokens are verified locally with the project's public keys (ES256/RS256). The organization is looked up from the user's membership, never taken from the request; RFQ routes return 403 `NO_ORGANIZATION` until the user has one.

## Pricing (F12)
`src/quotes/pricing.ts` is the only code that calculates quote amounts. It uses integers (bigint), not floating point. For each line: gross = quantity × unit price, then discount, then net, then tax, each rounded half up to the currency's decimals (INR 2, JPY 0, KWD 3, from Node's ICU data). Totals are sums of the rounded lines, so the lines always add up. Limits: quantity 3 decimals, unit price 4, percentages 2. Unpriced lines are left out of the totals and block issuing. The rules are stored with every quote version.

Margin = net amount − cost, before tax and without extra charges; margin % = margin ÷ net. Unit costs come from the catalogue each time a draft is saved (never from the client) and then stay with the version. A cost is used only if the product's currency and unit match the line; otherwise the margin is "not known", never 0.

## Customers (F05)
A customer record is kept apart from what the RFQ says: an RFQ stores the customer details as written (and corrected in review) and, once a person links it, a `customer_id`. The link never changes those details.

- **Duplicate rule:** names are unique per organization after lower-casing, `&` → "and", dropping punctuation and squeezing spaces (`src/customers/text.ts`). "ACME Industries, Inc." is the same as "acme industries inc", but "Acme Ltd" and "Acme Inc" are different: legal suffixes are kept so a person decides. A duplicate is refused with the existing customer's id.
- **Suggestions:** an unlinked RFQ lists active customers with the same normalised name or the same email. Nothing is linked automatically.
- **Archiving:** archived customers are left out of the default list and suggestions and can't be linked to new RFQs; RFQs and quotes that use them keep them.
- **Quotes:** a new quote takes the RFQ's own contact, email and phone first, filled in from the customer record where the RFQ has none, plus the record's registered name, address (printed as the billing address) and tax ID. Delivery stays the RFQ's delivery location. Quotes already created keep their snapshot.
- **Roles:** owner, admin, sales manager and sales rep can add, edit and archive customers (`editCustomers`); linking needs `editRfqs`. Everyone in the organization can read them.

## Roles and approval
One role per member: owner, admin, sales manager, sales rep, procurement, approver, viewer. `src/auth/permissions.ts` maps roles to permissions (manage team, manage settings, edit RFQs, edit customers, edit catalogue, match products, edit quotes, approve quotes, view costs); every write route checks one, and a member whose access is turned off is refused on every request (403 `ACCESS_TURNED_OFF`).

A quote needs approval when a line discount is above the workspace limit or the grand total is at or above the approval threshold. If a minimum margin is set, lines below it need approval too, and so do priced lines whose cost isn't known, so changing a unit can't skip the check. These reasons are visible to everyone and name no cost, margin or minimum. The backend decides this from the saved version and current settings. A draft that needs approval can't be issued (409 `APPROVAL_REQUIRED`); it is submitted, locked, and approved or sent back. An approved version stays locked, so the approval covers exactly what is issued. Every step goes to `quote_approvals` with the actor, time, total and comment.

## Data model
`memberships` (Supabase user → organization, role, email, access) · `invitations` · `organizations` (with quote settings) → `customers` ← `rfqs` → `rfq_items` → `item_matches`, plus `extraction_runs` and `match_runs` (audit trail of every AI call) · `products` (with embeddings) · `quotes` → `quote_versions` → `quote_lines` and `quote_approvals`. Issued versions are never updated; products are deactivated and customers archived, never deleted. `audit_events` records who did what in the same transaction as the change; a trigger refuses updates and deletes. `notifications` are made from those events in the background (`notified_events` marks the ones handled). Row Level Security is enabled on all tables with no policies, so Supabase's public REST API cannot read them; the backend enforces tenant scoping itself.
