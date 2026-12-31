# Wording of customer questions

`npm run eval:clarifications -- [expected|holdout|holdout2]` rewords the open questions of the extraction eval cases (fictional RFQs) with prompt `v1`.

One run per set, 2026-12-31, `gemini-flash-lite-latest`, thinking `low`:

| Set | RFQs | Questions | Worded | Is a question | With a number not in the input | Median time |
|---|---|---|---|---|---|---|
| expected | 9 | 24 | 24 | 24 | 0 | 4.1 s |
| holdout | 4 | 8 | 8 | 8 | 0 | 1.2 s |
| holdout2 | 5 | 11 | 11 | 11 | 0 | 1.4 s |

**Limits:** the checks are automatic and don't judge meaning. Reading the output showed one miss: in `k5-us-advise-qty` the note says a quantity should be *recommended* (by us), and the AI asked the customer which quantity they want. A person edits every draft before sending. No case contains an injection attempt in the notes.
