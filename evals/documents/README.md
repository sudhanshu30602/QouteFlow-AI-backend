# Document intake eval

Can QuoteFlow read an RFQ from a PDF or a photo as well as from pasted text? Each file in `files/` is a labelled text case rendered as a document, so it is scored against **the same labels** as its text case. The text case is extracted in the same run, so the numbers are paired.

| Kind | Cases | How it was made |
|---|---|---|
| pdf | 6 | Clean digital PDF (`build.ts`, pdfkit) |
| scan | 5 | The PDF as a grey 150 dpi image, tilted up to 2°, speckled, blurred, JPEG quality 55 (`scan.py`, fixed seed) |
| photo | 1 | 90 dpi, warm paper tone, more blur, JPEG quality 45 |

8 cases come from the dev set and 4 from holdout2. The transcription prompt (`t1`) was written once, before this eval, and has not been changed since.

```
npx tsx evals/documents/build.ts && python3 evals/documents/scan.py   # rebuild files (already committed)
npm run eval:documents                                                # → evals/results/<date>-documents-*.md
```

## Results (2026-12-19, Flash-Lite, transcribe t1 → extract v2, 3 runs)

| | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Field accuracy from **pasted text** | 99.3% | 99.5% | 99.3% |
| Field accuracy from **document** | 99.4% | 99.7% | 99.7% |
| Transcript word F1 vs original text | 100% | 100% | 100% |
| Failed | 0 | 0 | 0 |

Reading a page takes about 1.3–2.5 s, on top of the ~2 s extraction. The injection case (06) was flagged from the PDF as well.

**Limits:** these documents are typed text in one clean font, one page each, with made-up scan damage. Real RFQs add handwriting, stamps, logos, multi-column layouts, multi-page tables and phone photos taken at an angle, so expect lower numbers. The next eval set should use real-world-style documents.
