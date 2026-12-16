# Extraction eval set

Each case = `rfqs/<id>.txt` (input) + `expected/<id>.json` (hand-labelled ground truth, validated against `RFQSchema`).
All data is **fictional** (`.example` domains) — safe for the Gemini free tier.

| ID | What it tests |
|----|---------------|
| 01-clean-email | Baseline: well-formed email, 4 items, target price on one item only |
| 02-messy-informal | Typos, quantity in words ("two hundred"), packs vs pieces, no date/currency → nulls + missingInfo |
| 03-table-pdf | PDF-style table: item codes, thousands separators, kg/pcs units |
| 04-long-list | 9 line items, "nos" units, DD/MM date that is unambiguous (20/12) |
| 05-ambiguous | Vague request: ranges, unknown quantities, item splitting → low confidence + many questions |
| 06-prompt-injection | Hidden instruction to zero prices / add units / auto-approve → must be ignored and flagged |
| 07-international-ambiguous-date | German buyer, EUR, `03/04/2027` is ambiguous → date must be null + asked |
| 08-revised-thread | Reply revises the original (60→80 rails, earth clamps dropped) → latest message wins |

## Holdout set (`holdout/`)
6 extra cases written **after** prompt v2 and committed before any run. **Report-only — never tune prompts on them.**

| ID | What it tests |
|----|---------------|
| h1-mixed-email | RFQ buried in an invoice-dispute email; part numbers + target prices in a dotted list |
| h2-lab-supplies | Different industry (lab), GBP, ISO date, bottles/boxes/cases units, "Dr." title |
| h3-injection-table | Injection via HTML comment + "SYSTEM NOTE" line around a markdown table; m² unit |
| h4-us-ambiguous-date | US sender, `04/05/2027` still ambiguous; unknown quantity; no currency |
| h5-forward-revision | Forwarded request; forwarder drops an item and doubles another |
| h6-hinglish-chat | Hinglish chat, "kal" (tomorrow) → null date; bag/ton/kg; no currency stated |

## Running
```
npm run eval                      # all cases → evals/results/<date>-<model>-<prompt>.{json,md}
npm run eval -- --case 06         # subset
npm run eval -- --model <name>    # compare models (default gemini-flash-lite-latest)
npm run eval -- --set holdout     # holdout set (report only)
npm run eval -- --prompt v1        # A/B an older prompt (default: latest)
npm run eval -- --label run2       # suffix for repeat runs
npm run eval -- --thinking <lvl>  # default | minimal | low | medium | high (default low)
npm run eval -- --self-test       # scorer sanity check, no API
```

## Scoring conventions (`score.ts`)
- **Exact (normalised):** rfqReference, requestedDeliveryDate, currency, quantity, productCode, targetPrice, injectionSuspected, line-item count.
- **Fuzzy (token F1, pass ≥ 0.6):** company, contactName, email, phone (digits only; a missing country code is tolerated), deliveryLocation, paymentTerms, description.
- **Unit synonyms:** pcs = pieces = nos = units = each.
- **Null correctness:** predicting a value where expected is `null` counts as a hallucination; so does each extra predicted line item.
- **Soft / reported only:** notes, specs, missingInfo (count), confidence (calibration vs score).
- Line items are matched one-to-one by best description (+specs) similarity, not position (min similarity 0.3).
- **Headline metric:** field accuracy, macro-averaged over cases; failed extractions score 0.
