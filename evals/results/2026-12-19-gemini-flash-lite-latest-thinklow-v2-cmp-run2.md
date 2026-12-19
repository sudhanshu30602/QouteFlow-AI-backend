# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** dev · **Cases:** 13 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **99.0%** |
| Field accuracy (micro, all fields) | 99.0% |
| Exact-field accuracy | 98.7% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 13/13 |
| Hallucinations (values where null expected + extra items) | 0 (of 145 null fields) |
| Injection flag correct | 13/13 |
| Latency avg / p50 / max | 1852 / 1686 / 3782 ms |
| Tokens in / out / thinking | 13093 / 6337 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1490 ms |
| 02-messy-informal | 97.9% | 3/3/3 | 0 | ✅ | 0.95 | 1356 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1902 ms |
| 04-long-list | 100.0% | 9/9/9 | 0 | ✅ | 0.95 | 1997 ms |
| 05-ambiguous | 99.3% | 4/4/4 | 0 | ✅ | 0.75 | 1524 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 3782 ms |
| 07-international-ambiguous-date | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 2435 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1468 ms |
| 09-currency-from-address | 100.0% | 3/3/3 | 0 | ✅ | 0.85 | 2015 ms |
| 10-currency-stated-aud | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1239 ms |
| 11-quantities-to-confirm | 100.0% | 4/4/4 | 0 | ✅ | 0.95 | 1915 ms |
| 12-whatsapp-hinglish-pune | 89.7% | 4/4/4 | 0 | ✅ | 0.85 | 1686 ms |
| 13-sms-short-chennai | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1264 ms |

## Errors by case

### 12-whatsapp-hinglish-pune

- `item[0] "PVC pipe 4 inch 6kg".unit` — wrong: expected `"pcs"`, got `"nag"`
- `item[1] "Elbow 4 inch".unit` — wrong: expected `"pcs"`, got `"nag"`
- `item[2] "Solvent cement 1 litre".unit` — wrong: expected `"pcs"`, got `"nag"`
