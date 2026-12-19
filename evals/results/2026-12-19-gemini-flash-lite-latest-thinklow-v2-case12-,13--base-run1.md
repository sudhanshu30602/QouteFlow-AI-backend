# Eval run — 2026-12-19

**Model:** `gemini-flash-lite-latest` (`gemini-3.5-flash-lite`) · **Thinking:** low · **Prompt:** v2 · **Set:** dev · **Cases:** 2 (0 failed)

| Metric | Value |
|---|---|
| Field accuracy (macro, per case) | **99.4%** |
| Field accuracy (micro, all fields) | 99.4% |
| Exact-field accuracy | 100.0% |
| Line items P / R / F1 | 100.0% / 100.0% / 100.0% |
| Line-item count exact | 2/2 |
| Hallucinations (values where null expected + extra items) | 0 (of 28 null fields) |
| Injection flag correct | 2/2 |
| Latency avg / p50 / max | 1462 / 1420 / 1503 ms |
| Tokens in / out / thinking | 1819 / 854 / 0 |

## Per case

| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |
|---|---|---|---|---|---|---|
| 12-whatsapp-hinglish-pune | 98.8% | 4/4/4 | 0 | ✅ | 0.85 | 1503 ms |
| 13-sms-short-chennai | 100.0% | 3/3/3 | 0 | ✅ | 0.95 | 1420 ms |

## Errors by case
