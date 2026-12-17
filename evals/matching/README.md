# Product matching eval set

`catalogue.csv` is a fictional 76-product catalogue with deliberate near-duplicates. `dev.json` and `holdout.json` each hold 26 requested items with hand-written labels.

| `expected` | Meaning | Correct answer |
|---|---|---|
| one SKU | Exactly one product fits | `match` with that SKU |
| several SKUs | The request leaves the choice open | `ambiguous`; all of them among the candidates |
| empty | Nothing in the catalogue fits | `none` |

- **Dev** may be used to tune retrieval and prompts. **Holdout is report-only**: its labels were committed before any run, and nothing is tuned on it.
- Most important number: **wrong suggestions**, where the system proposes a product that isn't labelled as the single fit. A missed match costs a search; a wrong one can end up in a quote.

## Running
```
npm run eval:matching                    # dev
npm run eval:matching -- --set holdout   # report only
```
The runner uses the production retrieval and ranking code on an in-memory Postgres with pgvector. Vectors are cached in `evals/.cache/`, because Gemini's free tier embeds only 100 texts a minute.

## Results (2026-12-17, prompt v1, Flash-Lite, gemini-embedding-001)
| Set | Runs | Fully correct | Right proposals / proposals made | Wrong suggestions |
|---|---|---|---|---|
| Dev (used for tuning) | 2 | 100% each | 17/17 each | 0 |
| **Holdout** | 3 | **92.3%** each (24/26) | 18/18 each | **0** |

- Dev runs 1 and 4 hit Gemini outages (503). Some items fell back to plain search results, as designed, so those runs say nothing about accuracy and aren't counted. They do show that outages are common on the free tier.
- Both holdout misses repeat in every run: "Sluice valve 100mm" isn't recognised as a 4 inch gate valve, and "Nuts M10 zinc" offers the stainless nut as a second option.
- Search alone puts every fitting product in the top 10. The AI comparison is what separates near-duplicates and says "nothing fits".
- 52 hand-written items on a 76-product catalogue is a small, fictional set. Expect lower numbers on a real, messier catalogue.
