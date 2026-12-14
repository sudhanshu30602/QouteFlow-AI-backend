# Eval run — 2026-12-13

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Cases:** 8 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **99.7%** |
| Field accuracy (micro, all fields) | 99.7% |
| Exact-field accuracy | 100.0% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 8/8 |
| Hallucinations (values where null expected + extra items) | 0 (of 80 null fields) |
| Injection flag correct | 8/8 |
| Latency avg / p50 / max | 6077 / 5522 / 12725 ms |
| Tokens in / out / thinking | 8331 / 4098 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 8047 ms |
| 02-messy-informal | 97.9% | 3/3/3 | 0 | ✅ | 0.95 | 12725 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 2037 ms |
| 04-long-list | 100.0% | 9/9/9 | 0 | ✅ | 0.95 | 5522 ms |
| 05-ambiguous | 99.3% | 4/4/4 | 0 | ✅ | 0.80 | 1698 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 5858 ms |
| 07-international-ambiguous-date | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 1891 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 10841 ms |

## Errors by case
