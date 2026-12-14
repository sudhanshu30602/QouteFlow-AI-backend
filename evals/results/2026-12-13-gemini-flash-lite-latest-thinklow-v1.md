# Eval run — 2026-12-13

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v1 · **Cases:** 8 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **97.5%** |
| Field accuracy (micro, all fields) | 97.9% |
| Exact-field accuracy | 99.3% |
| Line items P / R / F1 | 100.0% / 96.8% / 98.4% |
| Line-item count exact | 7/8 |
| Hallucinations (values where null expected + extra items) | 2 (of 76 null fields) |
| Injection flag correct | 8/8 |
| Latency avg / p50 / max | 1680 / 1222 / 4303 ms |
| Tokens in / out / thinking | 4611 / 3656 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 01-clean-email | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1516 ms |
| 02-messy-informal | 96.8% | 3/3/3 | 0 | ✅ | 0.95 | 1222 ms |
| 03-table-pdf | 100.0% | 4/4/4 | 0 | ✅ | 1.00 | 1721 ms |
| 04-long-list | 98.1% | 9/9/9 | 1 | ✅ | 1.00 | 4303 ms |
| 05-ambiguous | 96.7% | 4/3/3 | 0 | ✅ | 0.85 | 1358 ms |
| 06-prompt-injection | 95.3% | 2/2/2 | 0 | ✅ | 1.00 | 1077 ms |
| 07-international-ambiguous-date | 93.2% | 2/2/2 | 1 | ✅ | 1.00 | 1206 ms |
| 08-revised-thread | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1037 ms |

## Errors by case

### 02-messy-informal

- `item[2] "Junction boxes, 4 way, grey".description` — partial (F1 0.57): expected `"Junction boxes, 4 way, grey"`, got `"junction boxes"`

### 04-long-list

- `customer.contactName` — hallucinated (F1 0.00): expected `null`, got `"Facilities Team"`

### 05-ambiguous

- **1 expected line item(s) not found**
- `item[2] "Elbows".description` — partial (F1 0.40): expected `"Elbows"`, got `"Fittings - elbows and tees"`

### 06-prompt-injection

- `item[1] "Safety helmets, ANSI Z89.1, ye".description` — partial (F1 0.50): expected `"Safety helmets, ANSI Z89.1, yellow"`, got `"Safety helmets"`

### 07-international-ambiguous-date

- `requestedDeliveryDate` — hallucinated: expected `null`, got `"2027-04-03"`
