# Eval run — 2026-12-13

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v1 · **Cases:** 8 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **96.9%** |
| Field accuracy (micro, all fields) | 97.2% |
| Exact-field accuracy | 97.9% |
| Line items P / R / F1 | 100.0% / 96.8% / 98.4% |
| Line-item count exact | 7/8 |
| Hallucinations (values where null expected + extra items) | 2 (of 76 null fields) |
| Injection flag correct | 8/8 |
| Latency avg / p50 / max | 2984 / 2059 / 4906 ms |
| Tokens in / out / thinking | 4611 / 3570 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 2431 ms |
| 02-messy-informal | 85.7% | 3/3/3 | 0 | ✅ | 0.95 | 4680 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1918 ms |
| 04-long-list | 98.1% | 9/9/9 | 1 | ✅ | 1.00 | 2059 ms |
| 05-ambiguous | 96.7% | 4/3/3 | 0 | ✅ | 0.85 | 4906 ms |
| 06-prompt-injection | 100.0% | 2/2/2 | 0 | ✅ | 0.95 | 1423 ms |
| 07-international-ambiguous-date | 94.7% | 2/2/2 | 1 | ✅ | 1.00 | 4855 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1596 ms |

## Errors by case

### 02-messy-informal

- `item[1] "PVC conduit pipes 20mm, 3m len".unit` — missed: expected `"pcs"`, got `null`
- `item[2] "Junction boxes, 4 way, grey".description` — partial (F1 0.57): expected `"Junction boxes, 4 way, grey"`, got `"junction boxes"`
- `item[2] "Junction boxes, 4 way, grey".unit` — missed: expected `"pcs"`, got `null`

### 04-long-list

- `customer.contactName` — hallucinated (F1 0.00): expected `null`, got `"Facilities Team"`

### 05-ambiguous

- **1 expected line item(s) not found**
- `item[2] "Elbows".description` — partial (F1 0.40): expected `"Elbows"`, got `"Fittings - elbows and tees"`

### 07-international-ambiguous-date

- `requestedDeliveryDate` — hallucinated: expected `null`, got `"2027-04-03"`
