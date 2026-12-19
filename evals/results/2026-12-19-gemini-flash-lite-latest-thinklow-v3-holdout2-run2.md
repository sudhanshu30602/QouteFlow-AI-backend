# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v3 · **Set:** holdout2 · **Cases:** 6 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **98.4%** |
| Field accuracy (micro, all fields) | 98.4% |
| Exact-field accuracy | 98.9% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 6/6 |
| Hallucinations (values where null expected + extra items) | 0 (of 50 null fields) |
| Injection flag correct | 6/6 |
| Latency avg / p50 / max | 1445 / 1383 / 1761 ms |
| Tokens in / out / thinking | 7334 / 2747 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| k1-dubai-no-currency | 99.0% | 3/3/3 | 0 | ✅ | 0.85 | 1761 ms |
| k2-uk-pound-target | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1383 ms |
| k3-india-rs-qty-tbd | 95.8% | 3/3/3 | 0 | ✅ | 0.95 | 1455 ms |
| k4-singapore-chat | 95.8% | 3/3/3 | 0 | ✅ | 0.95 | 1321 ms |
| k5-us-advise-qty | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1445 ms |
| k6-eur-tender | 100.0% | 3/3/3 | 0 | ✅ | 1.00 | 1303 ms |

## Errors by case

### k3-india-rs-qty-tbd

- `customer.contactName` — missed (F1 0.00): expected `"Suresh Patil"`, got `null`

### k4-singapore-chat

- `item[0] "Cat6 cable 305m box".unit` — wrong: expected `"box"`, got `"pcs"`
