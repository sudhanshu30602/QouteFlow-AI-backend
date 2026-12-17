# Product matching: holdout

## Search only

| Search | First result is right (single-fit items) | All fitting products in top 10 |
|---|---|---|
| Words | 95.0% | 100.0% |
| Vectors | 95.0% | 100.0% |
| Both (used) | 95.0% | 100.0% |

## With AI comparison (gemini-flash-lite-latest, prompt v1, gemini-embedding-001)

| Metric | Result |
|---|---|
| Fully correct (right product, right set of options, or rightly nothing) | 92.3% (24/26) |
| Precision: proposed products that are right | 100.0% (18/18) |
| Recall: single-fit items with the right proposal | 90.0% (18/20) |
| **Wrong suggestions** | **0** |
| High-confidence answers that are correct | 20/22 |
| Time for all 26 items | 5999 ms |
| Tokens in / out | 14011 / 1393 |

## Misses

| Case | Request | Expected | Got | Confidence | Reason given |
|---|---|---|---|---|---|
| h03 | Sluice valve 100mm flanged PN16 (synonym and mm to inch) | GV-400-CI | none | high | None of the candidates match a 100mm flanged PN16 sluice valve. |
| h05 | Nuts M10 zinc (near duplicates) | HN-M10-ZP | HN-M10-ZP, HN-M10-A2 | high | Candidates 1 and 5 are M10 zinc-plated and stainless steel nuts respectively. |
