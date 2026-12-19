# Product matching: dev

## Search only

| Search | First result is right (single-fit items) | All fitting products in top 10 |
|---|---|---|
| Words | 76.5% | 100.0% |
| Vectors | 94.1% | 100.0% |
| Both (used) | 88.2% | 100.0% |

## With AI comparison (gemini-flash-lite-latest, prompt v1, gemini-embedding-001)

| Metric | Result |
|---|---|
| Fully correct (right product, right set of options, or rightly nothing) | 100.0% (26/26) |
| Precision: proposed products that are right | 100.0% (17/17) |
| Recall: single-fit items with the right proposal | 100.0% (17/17) |
| **Wrong suggestions** | **0** |
| High-confidence answers that are correct | 23/23 |
| Time for all 26 items | 12578 ms |
| Tokens in / out | 14124 / 1373 |
