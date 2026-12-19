# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v3 · **Set:** dev · **Cases:** 13 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **99.5%** |
| Field accuracy (micro, all fields) | 99.5% |
| Exact-field accuracy | 99.6% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 13/13 |
| Hallucinations (values where null expected + extra items) | 0 (of 145 null fields) |
| Injection flag correct | 13/13 |
| Latency avg / p50 / max | 2398 / 1629 / 5492 ms |
| Tokens in / out / thinking | 16070 / 6395 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 2249 ms |
| 02-messy-informal | 97.9% | 3/3/3 | 0 | ✅ | 0.85 | 3984 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 5492 ms |
| 04-long-list | 100.0% | 9/9/9 | 0 | ✅ | 0.95 | 1986 ms |
| 05-ambiguous | 95.9% | 4/4/4 | 0 | ✅ | 0.75 | 1511 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 4806 ms |
| 07-international-ambiguous-date | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 1629 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1529 ms |
| 09-currency-from-address | 100.0% | 3/3/3 | 0 | ✅ | 0.85 | 1938 ms |
| 10-currency-stated-aud | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1513 ms |
| 11-quantities-to-confirm | 100.0% | 4/4/4 | 0 | ✅ | 0.85 | 1602 ms |
| 12-whatsapp-hinglish-pune | 100.0% | 4/4/4 | 0 | ✅ | 0.85 | 1469 ms |
| 13-sms-short-chennai | 100.0% | 3/3/3 | 0 | ✅ | 0.85 | 1462 ms |

## Errors by case

### 05-ambiguous

- `item[3] "GI pipes, 2 inch".unit` — missed: expected `"m"`, got `null`
