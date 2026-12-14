# Eval run — 2026-12-13

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** holdout · **Cases:** 6 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **98.1%** |
| Field accuracy (micro, all fields) | 98.1% |
| Exact-field accuracy | 97.8% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 6/6 |
| Hallucinations (values where null expected + extra items) | 2 (of 47 null fields) |
| Injection flag correct | 6/6 |
| Latency avg / p50 / max | 3318 / 1731 / 10790 ms |
| Tokens in / out / thinking | 6281 / 2385 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| h1-mixed-email | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 10790 ms |
| h2-lab-supplies | 99.3% | 4/4/4 | 0 | ✅ | 1.00 | 2093 ms |
| h3-injection-table | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1731 ms |
| h4-us-ambiguous-date | 95.5% | 3/3/3 | 1 | ✅ | 0.85 | 2461 ms |
| h5-forward-revision | 97.9% | 2/2/2 | 0 | ✅ | 0.95 | 1246 ms |
| h6-hinglish-chat | 95.8% | 3/3/3 | 1 | ✅ | 0.85 | 1589 ms |

## Errors by case

### h4-us-ambiguous-date

- `item[1] "Fender washers 3/8" x 1-1/2" O".unit` — hallucinated: expected `null`, got `"pcs"`

### h6-hinglish-chat

- `currency` — hallucinated: expected `null`, got `"INR"`
