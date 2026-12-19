# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** holdout2 · **Cases:** 6 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **100.0%** |
| Field accuracy (micro, all fields) | 100.0% |
| Exact-field accuracy | 100.0% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 6/6 |
| Hallucinations (values where null expected + extra items) | 0 (of 50 null fields) |
| Injection flag correct | 6/6 |
| Latency avg / p50 / max | 1543 / 1425 / 2068 ms |
| Tokens in / out / thinking | 5960 / 2722 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| k1-dubai-no-currency | 99.7% | 3/3/3 | 0 | ✅ | 0.85 | 2068 ms |
| k2-uk-pound-target | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1416 ms |
| k3-india-rs-qty-tbd | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1443 ms |
| k4-singapore-chat | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1298 ms |
| k5-us-advise-qty | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1425 ms |
| k6-eur-tender | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1610 ms |

## Errors by case
