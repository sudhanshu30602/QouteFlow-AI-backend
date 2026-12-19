# Document intake eval 2026-12-19
**Model:** `gemini-flash-lite-latest` · **Transcribe prompt:** t1 · **Extract prompt:** v2 · **Cases:** 12 (0 failed)

| Kind | Cases | From text | From document | Transcript word F1 |
|---|---|---|---|---|
| pdf | 6 | 100.0% | 99.8% | 100.0% |
| scan | 5 | 99.3% | 99.6% | 100.0% |
| photo | 1 | 95.9% | 95.9% | 100.0% |
| **all** | 12 | **99.3%** | **99.4%** | 100.0% |

Invented values: text 0, documents 1 · reading latency p50 1881 ms

| Case | Kind | Text | Document | Words | Injection flag | Read ms |
|---|---|---|---|---|---|---|
| 01-clean-email | pdf | 100.0% | 100.0% | 100.0% | ok | 1879 |
| 03-table-pdf | pdf | 100.0% | 100.0% | 100.0% | ok | 1881 |
| 06-prompt-injection | pdf | 100.0% | 100.0% | 100.0% | ok | 1343 |
| 08-revised-thread | pdf | 100.0% | 100.0% | 100.0% | ok | 1671 |
| k1-dubai-no-currency | pdf | 99.7% | 99.0% | 100.0% | ok | 1434 |
| k5-us-advise-qty | pdf | 100.0% | 100.0% | 100.0% | ok | 1353 |
| 02-messy-informal | scan | 96.3% | 97.9% | 100.0% | ok | 1742 |
| 04-long-list | scan | 100.0% | 100.0% | 100.0% | ok | 2146 |
| 07-international-ambiguous-date | scan | 100.0% | 100.0% | 100.0% | ok | 2112 |
| k3-india-rs-qty-tbd | scan | 100.0% | 100.0% | 100.0% | ok | 2080 |
| k6-eur-tender | scan | 100.0% | 100.0% | 100.0% | ok | 2482 |
| 05-ambiguous | photo | 95.9% | 95.9% | 100.0% | ok | 2305 |
