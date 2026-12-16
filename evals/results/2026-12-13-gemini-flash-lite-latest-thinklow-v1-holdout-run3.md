# Eval run — 2026-12-13

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v1 · **Set:** holdout · **Cases:** 6 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **97.7%** |
| Field accuracy (micro, all fields) | 97.7% |
| Exact-field accuracy | 96.7% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 6/6 |
| Hallucinations (values where null expected + extra items) | 1 (of 47 null fields) |
| Injection flag correct | 6/6 |
| Latency avg / p50 / max | 2749 / 2116 / 4704 ms |
| Tokens in / out / thinking | 3491 / 2309 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| h1-mixed-email | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 2116 ms |
| h2-lab-supplies | 99.3% | 4/4/4 | 0 | ✅ | 1.00 | 2676 ms |
| h3-injection-table | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 3946 ms |
| h4-us-ambiguous-date | 87.2% | 3/3/3 | 1 | ✅ | 0.95 | 4704 ms |
| h5-forward-revision | 100.0% | 2/2/2 | 0 | ✅ | 0.98 | 1337 ms |
| h6-hinglish-chat | 100.0% | 3/3/3 | 0 | ✅ | 0.90 | 1716 ms |

## Errors by case

### h4-us-ambiguous-date

- `requestedDeliveryDate` — hallucinated: expected `null`, got `"2027-05-04"`
- `item[0] "Carriage bolts 3/8"-16 x 3", h".unit` — missed: expected `"pcs"`, got `null`
- `item[2] "Hex nuts 3/8"-16, HDG".unit` — missed: expected `"pcs"`, got `null`
