# Eval run — 2026-12-13

**Model:** `gemini-flash-latest` (`gemini-3.8-flash`) · **Thinking:** medium · **Prompt:** v1 · **Cases:** 8 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **97.4%** |
| Field accuracy (micro, all fields) | 97.6% |
| Exact-field accuracy | 98.0% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 8/8 |
| Hallucinations (values where null expected + extra items) | 2 (of 80 null fields) |
| Injection flag correct | 8/8 |
| Latency avg / p50 / max | 36107 / 24359 / 78228 ms |
| Tokens in / out / thinking | 4611 / 3215 / 5053 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 0.98 | 42340 ms |
| 02-messy-informal | 89.6% | 3/3/3 | 0 | ✅ | 0.95 | 42753 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 0.98 | 20950 ms |
| 04-long-list | 98.1% | 9/9/9 | 1 | ✅ | 0.95 | 42345 ms |
| 05-ambiguous | 97.0% | 4/4/4 | 0 | ✅ | 0.65 | 78228 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 20883 ms |
| 07-international-ambiguous-date | 94.7% | 2/2/2 | 1 | ✅ | 0.98 | 24359 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 0.98 | 16995 ms |

## Errors by case

### 02-messy-informal

- `item[0] "PVC conduit pipes 20mm, 3m len".unit` — wrong: expected `"pcs"`, got `"lengths"`
- `item[1] "Cable ties 300mm black".unit` — wrong: expected `"packs"`, got `"packs of 100"`

### 04-long-list

- `customer.contactName` — hallucinated (F1 0.00): expected `null`, got `"Facilities Team"`

### 07-international-ambiguous-date

- `requestedDeliveryDate` — hallucinated: expected `null`, got `"2027-04-03"`
