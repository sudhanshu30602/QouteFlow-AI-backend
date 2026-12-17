# Product matching eval set

`catalogue.csv` is a fictional 76-product catalogue with deliberate near-duplicates. `dev.json` and `holdout.json` each hold 26 requested items with hand-written labels.

| `expected` | Meaning | Correct answer |
|---|---|---|
| one SKU | Exactly one product fits | `match` with that SKU |
| several SKUs | The request leaves the choice open | `ambiguous`; all of them among the candidates |
| empty | Nothing in the catalogue fits | `none` |

- **Dev** may be used to tune retrieval and prompts. **Holdout is report-only**: its labels were committed before any run, and nothing is tuned on it.
- Most important number: **wrong suggestions**, where the system proposes a product that isn't labelled as the single fit. A missed match costs a search; a wrong one can end up in a quote.
