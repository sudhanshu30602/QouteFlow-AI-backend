# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** dev · **Cases:** 13 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **98.4%** |
| Field accuracy (micro, all fields) | 98.4% |
| Exact-field accuracy | 98.3% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 13/13 |
| Hallucinations (values where null expected + extra items) | 1 (of 145 null fields) |
| Injection flag correct | 13/13 |
| Latency avg / p50 / max | 1530 / 1476 / 2038 ms |
| Tokens in / out / thinking | 13093 / 6393 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1476 ms |
| 02-messy-informal | 96.3% | 3/3/3 | 0 | ✅ | 0.95 | 1352 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1998 ms |
| 04-long-list | 100.0% | 9/9/9 | 0 | ✅ | 0.95 | 2038 ms |
| 05-ambiguous | 99.3% | 4/4/4 | 0 | ✅ | 0.75 | 1553 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 1419 ms |
| 07-international-ambiguous-date | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 1692 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1444 ms |
| 09-currency-from-address | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1431 ms |
| 10-currency-stated-aud | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1522 ms |
| 11-quantities-to-confirm | 100.0% | 4/4/4 | 0 | ✅ | 0.95 | 1566 ms |
| 12-whatsapp-hinglish-pune | 84.1% | 4/4/4 | 1 | ✅ | 0.85 | 1281 ms |
| 13-sms-short-chennai | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1116 ms |

## Errors by case

### 12-whatsapp-hinglish-pune

- `currency` — hallucinated: expected `null`, got `"INR"`
- `paymentTerms` — partial (F1 0.40): expected `"15 days"`, got `"15 din me"`
- `item[0] "PVC pipe 4 inch 6kg".unit` — wrong: expected `"pcs"`, got `"nag"`
- `item[1] "Elbow 4 inch".unit` — wrong: expected `"pcs"`, got `"nag"`
- `item[2] "Solvent cement 1 litre".unit` — wrong: expected `"pcs"`, got `"nag"`
