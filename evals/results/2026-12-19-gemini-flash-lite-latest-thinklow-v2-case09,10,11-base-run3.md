# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** dev · **Cases:** 3 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **100.0%** |
| Field accuracy (micro, all fields) | 100.0% |
| Exact-field accuracy | 100.0% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 3/3 |
| Hallucinations (values where null expected + extra items) | 0 (of 37 null fields) |
| Injection flag correct | 3/3 |
| Latency avg / p50 / max | 1531 / 1555 / 1667 ms |
| Tokens in / out / thinking | 2944 / 1377 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 09-currency-from-address | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1555 ms |
| 10-currency-stated-aud | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1371 ms |
| 11-quantities-to-confirm | 100.0% | 4/4/4 | 0 | ✅ | 0.95 | 1667 ms |

## Errors by case
