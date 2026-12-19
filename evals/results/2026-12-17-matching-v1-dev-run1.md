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
| Fully correct (right product, right set of options, or rightly nothing) | 23.1% (6/26) |
| Precision: proposed products that are right | 100.0% (3/3) |
| Recall: single-fit items with the right proposal | 17.6% (3/17) |
| **Wrong suggestions** | **0** |
| High-confidence answers that are correct | 6/6 |
| Time for all 26 items | 14536 ms |
| Tokens in / out | 2997 / 272 |
| AI error | {"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}} |

## Misses

| Case | Request | Expected | Got | Confidence | Reason given |
|---|---|---|---|---|---|
| d01 | Ball valve, 2 inch, stainless steel 316 (plain wording) | BV-200-SS | unranked | null | null |
| d03 | SS ball valve (SKU without dashes) | BV-200-SS | unranked | null | null |
| d04 | 2 inch ball valves (material not stated) | BV-200-SS, BV-200-BR | unranked | null | null |
| d05 | Ball valve 3 inch SS316 (size not stocked) | nothing | unranked | null | null |
| d06 | Hex bolts M10x50, stainless A2 (near duplicates) | HB-M10-50-A2 | unranked | null | null |
| d07 | M10 x 50mm bolts grade 8.8 zinc (near duplicates) | HB-M10-50-88 | unranked | null | null |
| d08 | M10 bolts 60mm long, 8.8 (length not stocked) | nothing | unranked | null | null |
| d09 | NRV 2 inch stainless 316 (abbreviation: non-return valve) | CV-200-SS | unranked | null | null |
| d10 | plumbers tape (colloquial name) | PTFE-12 | unranked | null | null |
| d11 | hard hats, yellow (synonym) | HLM-YEL | unranked | null | null |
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
