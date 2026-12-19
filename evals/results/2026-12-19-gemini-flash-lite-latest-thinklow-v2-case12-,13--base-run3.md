# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** dev · **Cases:** 2 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **94.9%** |
| Field accuracy (micro, all fields) | 94.4% |
| Exact-field accuracy | 94.1% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 2/2 |
| Hallucinations (values where null expected + extra items) | 0 (of 28 null fields) |
| Injection flag correct | 2/2 |
| Latency avg / p50 / max | 1391 / 1337 / 1445 ms |
| Tokens in / out / thinking | 1819 / 815 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 12-whatsapp-hinglish-pune | 89.9% | 4/4/4 | 0 | ✅ | 0.85 | 1445 ms |
| 13-sms-short-chennai | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1337 ms |

## Errors by case

### 12-whatsapp-hinglish-pune

- `paymentTerms` — partial (F1 0.40): expected `"15 days"`, got `"15 din me"`
- `item[0] "PVC pipe 4 inch 6kg".unit` — wrong: expected `"pcs"`, got `"nag"`
- `item[1] "Elbow 4 inch".unit` — wrong: expected `"pcs"`, got `"nag"`
