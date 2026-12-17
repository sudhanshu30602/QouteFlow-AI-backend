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
| Fully correct (right product, right set of options, or rightly nothing) | 61.5% (16/26) |
| Precision: proposed products that are right | 100.0% (10/10) |
| Recall: single-fit items with the right proposal | 58.8% (10/17) |
| **Wrong suggestions** | **0** |
| High-confidence answers that are correct | 15/15 |
| Time for all 26 items | 12461 ms |
| Tokens in / out | 8457 / 814 |
| AI error | {"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}} |

## Misses

| Case | Request | Expected | Got | Confidence | Reason given |
|---|---|---|---|---|---|
| d12 | Safety helmets (colour not stated) | HLM-YEL, HLM-WHT | unranked | null | null |
| d13 | Allen bolts M6x20 high tensile (trade name) | SC-M6-20-129 | unranked | null | null |
| d14 | 2x2 feet LED panel lights, 40W (wattage decides) | LED-P22-40 | unranked | null | null |
| d15 | Non-return valve 6 inch flanged (type stocked, size is not) | nothing | unranked | null | null |
| d16 | 2.5 sqmm wire, black, FRLS (colour decides) | FRLS-25-B | unranked | null | null |
| d17 | 6205 bearing rubber sealed (suffix meaning) | BRG-6205-2RS | unranked | null | null |
| d18 | 6205 bearings (seal type not stated) | BRG-6205-2RS, BRG-6205-ZZ | unranked | null | null |
| d19 | Network cable Cat6, 305 m box (synonym) | CAT6-305 | unranked | null | null |
| d20 | Sariya 12mm Fe500 (Hindi trade word for rebar) | TMT-12 | unranked | null | null |
| d21 | Thin cutting wheels 4.5 inch for angle grinder, stainless (inch to mm) | CD-115-1 | unranked | null | null |
