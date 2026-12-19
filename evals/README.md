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

**Status (2026-12-19):** v2's holdout errors were read to plan prompt v3, so `holdout/` now counts as *seen*. Results for v3 on it are reported but are no longer a clean test.

## Holdout set 2 (`holdout2/`)
6 cases written on 2026-12-19 **before prompt v3 existed**, labels committed before any run. **Report-only.** Mixes currency stated by symbol or code (£, Rs., S$, "in EUR") with currency only hinted by an address, and items that have no quantity yet.

| ID | What it tests |
|----|---------------|
| k1-dubai-no-currency | Dubai address but no currency stated → null; gaskets with no quantity → quantity and unit null; "4 weeks from PO" → null date |
| k2-uk-pound-target | Target price with £ → GBP; "12th March 2027"; "12 x" counts |
| k3-india-rs-qty-tbd | "Rs." → INR; one item "qty TBD" → quantity and unit null; rolls |
| k4-singapore-chat | Chat style; "S$" in a note → SGD; box / packs of 100 |
| k5-us-advise-qty | US address, no currency → null; table with part numbers; "please advise quantity" → null |
| k6-eur-tender | Formal RFQ, "prices in EUR" → EUR; coils; "8 sets of 2" |

## Prompt v3 trial (2026-12-19), not adopted
Flash-Lite, thinking low, 3 runs each, all on the same day. Dev now has 13 cases: 09–13 were added for currency, missing quantities and chat-style text.

| Set | v2 | v3 |
|---|---|---|
| Dev, 13 cases (v3 written on these) | 99.0% (99.7 / 99.0 / 98.4), 1 invented value | 99.5% (99.5 / 99.4 / 99.5), 0 invented |
| holdout (seen) | 98.8% on 2026-12-13, 1–2 invented per run | 99.1% (all 3 runs), 0 invented |
| **holdout2 (unseen)** | **99.9%** (100 / 99.8 / 100), 0 invented | **98.5%** (98.4 / 98.4 / 98.6), 0 invented |

v3 fixed what it targeted, but lost on the only clean test, so **v2 stays the default**. Both v3 misses repeat in every run and come from its own rules: "x" listed as a count word overrode the container unit ("Cat6 cable 305m box x 8" → `pcs` instead of `box`), and the contact "Suresh Patil" was dropped because the signature line also says "Purchase Dept". Fixing either would mean tuning on holdout2, so a v4 needs new dev cases for these and a fresh holdout3.

What v2 still gets wrong on dev: Hindi count words ("60 nag" → `nag` instead of `pcs`) and untranslated terms ("15 din me").

## Running
```
npm run eval                      # all cases → evals/results/<date>-<model>-<prompt>.{json,md}
npm run eval -- --case 06         # subset
npm run eval -- --model <name>    # compare models (default gemini-flash-lite-latest)
npm run eval -- --set holdout     # holdout set (report only; seen since 2026-12-19)
npm run eval -- --set holdout2    # holdout set 2 (report only)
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
