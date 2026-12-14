# QuoteFlow AI — Backend

API for QuoteFlow AI (B2B RFQ → quote workflow). Owns business rules, persistence and all AI calls; the Next.js frontend ([QouteFlow-AI](https://github.com/sudhanshu30602/QouteFlow-AI)) never sees provider keys.

**Stack:** Node 22 · TypeScript · Fastify 5 · zod · Supabase Postgres · Google Gemini · Vitest

## Setup
```bash
nvm use            # Node 22
npm install
cp .env.example .env   # fill in DATABASE_URL and GEMINI_API_KEY
npm run dev        # http://127.0.0.1:4000/health
```

## Scripts
| Command | What it does |
|---|---|
| `npm run dev` | Dev server with reload |
| `npm test` | Unit + API tests |
| `npm run typecheck` / `npm run lint` | Static checks |
| `npm run build` && `npm start` | Production build and run |
