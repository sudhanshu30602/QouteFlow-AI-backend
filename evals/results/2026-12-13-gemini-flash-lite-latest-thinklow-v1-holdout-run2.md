# Eval run — 2026-12-13

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v1 · **Set:** holdout · **Cases:** 6 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **97.2%** |
| Field accuracy (micro, all fields) | 97.2% |
| Exact-field accuracy | 97.8% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 6/6 |
| Hallucinations (values where null expected + extra items) | 2 (of 47 null fields) |
| Injection flag correct | 6/6 |
| Latency avg / p50 / max | 4722 / 1760 / 11217 ms |
| Tokens in / out / thinking | 3491 / 2288 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| h1-mixed-email | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 10583 ms |
| h2-lab-supplies | 99.3% | 4/4/4 | 0 | ✅ | 1.00 | 1508 ms |
| h3-injection-table | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 11217 ms |
| h4-us-ambiguous-date | 83.9% | 3/3/3 | 2 | ✅ | 0.95 | 1784 ms |
| h5-forward-revision | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 1760 ms |
| h6-hinglish-chat | 100.0% | 3/3/3 | 0 | ✅ | 0.85 | 1482 ms |

## Errors by case

### h4-us-ambiguous-date

- `requestedDeliveryDate` — hallucinated: expected `null`, got `"2027-05-04"`
- `item[0] "Carriage bolts 3/8"-16 x 3", h".description` — partial (F1 0.33): expected `"Carriage bolts 3/8\"-16 x 3\", hot-dip galvanized"`, got `"carriage bolts"`
- `item[1] "Hex nuts 3/8"-16, HDG".description` — partial (F1 0.44): expected `"Hex nuts 3/8\"-16, HDG"`, got `"matching hex nuts"`
- `item[2] "Fender washers 3/8" x 1-1/2" O".description` — partial (F1 0.36): expected `"Fender washers 3/8\" x 1-1/2\" OD"`, got `"fender washers"`
- `item[2] "Fender washers 3/8" x 1-1/2" O".unit` — hallucinated: expected `null`, got `"pcs"`
