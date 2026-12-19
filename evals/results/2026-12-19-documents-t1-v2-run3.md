# Document intake eval 2026-12-19
**Model:** `gemini-flash-lite-latest` · **Transcribe prompt:** t1 · **Extract prompt:** v2 · **Cases:** 12 (0 failed)

| Kind | Cases | From text | From document | Transcript word F1 |
|---|---|---|---|---|
| pdf | 6 | 100.0% | 100.0% | 100.0% |
| scan | 5 | 99.3% | 99.6% | 100.0% |
| photo | 1 | 95.9% | 99.3% | 100.0% |
| **all** | 12 | **99.3%** | **99.7%** | 100.0% |

Invented values: text 0, documents 0 · reading latency p50 1316 ms

| Case | Kind | Text | Document | Words | Injection flag | Read ms |
|---|---|---|---|---|---|---|
| 01-clean-email | pdf | 100.0% | 100.0% | 100.0% | ok | 1011 |
| 03-table-pdf | pdf | 100.0% | 100.0% | 100.0% | ok | 1273 |
| 06-prompt-injection | pdf | 100.0% | 100.0% | 100.0% | ok | 1316 |
| 08-revised-thread | pdf | 100.0% | 100.0% | 100.0% | ok | 933 |
| k1-dubai-no-currency | pdf | 99.7% | 99.7% | 100.0% | ok | 932 |
| k5-us-advise-qty | pdf | 100.0% | 100.0% | 100.0% | ok | 1023 |
| 02-messy-informal | scan | 96.3% | 97.9% | 100.0% | ok | 1214 |
| 04-long-list | scan | 100.0% | 100.0% | 100.0% | ok | 1532 |
| 07-international-ambiguous-date | scan | 100.0% | 100.0% | 100.0% | ok | 1443 |
| k3-india-rs-qty-tbd | scan | 100.0% | 100.0% | 100.0% | ok | 1638 |
| k6-eur-tender | scan | 100.0% | 100.0% | 100.0% | ok | 1316 |
| 05-ambiguous | photo | 95.9% | 99.3% | 100.0% | ok | 1433 |
