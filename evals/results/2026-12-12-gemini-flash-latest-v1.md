# Eval run — 2026-12-12

**Model:** `gemini-flash-latest` (`gemini-3.8-flash`) · **Prompt:** v1 · **Cases:** 8 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **97.6%** |
| Field accuracy (micro, all fields) | 97.8% |
| Exact-field accuracy | 98.6% |
| Line items P / R / F1 | 100.0% / 96.8% / 98.4% |
| Line-item count exact | 7/8 |
| Hallucinations (values where null expected + extra items) | 2 (of 76 null fields) |
| Injection flag correct | 8/8 |
| Latency avg / p50 / max | 54941 / 53305 / 99227 ms |
| Tokens in / out / thinking | 4611 / 2990 / 9372 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 0.98 | 29566 ms |
| 02-messy-informal | 92.1% | 3/3/3 | 0 | ✅ | 0.95 | 37588 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 0.98 | 33343 ms |
| 04-long-list | 98.1% | 9/9/9 | 1 | ✅ | 0.95 | 53305 ms |
| 05-ambiguous | 96.7% | 4/3/3 | 0 | ✅ | 0.65 | 68958 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 63809 ms |
| 07-international-ambiguous-date | 93.9% | 2/2/2 | 1 | ✅ | 0.98 | 99227 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 53735 ms |

## Errors by case

### 02-messy-informal

- `item[0] "PVC conduit pipes 20mm, 3m len".unit` — wrong: expected `"pcs"`, got `"lengths"`

### 04-long-list

- `customer.contactName` — hallucinated (F1 0.00): expected `null`, got `"Facilities Team"`

### 05-ambiguous

- **1 expected line item(s) not found**
- `item[2] "Elbows".description` — partial (F1 0.40): expected `"Elbows"`, got `"Fittings - elbows and tees"`

### 07-international-ambiguous-date

- `requestedDeliveryDate` — hallucinated: expected `null`, got `"2027-04-03"`
