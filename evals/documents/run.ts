/**
 * Document intake eval: each file goes through transcribe → extract and is scored against the
 * same labels as its text case. The text case is extracted in the same run, so the two numbers
 * are directly comparable. Usage: npm run eval:documents [-- --label run2]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { extractRFQ, PROMPT_VERSION, DEFAULT_MODEL } from "../../src/extraction/extract.js";
import { RFQSchema } from "../../src/extraction/schema.js";
import { sniffMime, transcribeDocument, TRANSCRIBE_PROMPT_VERSION } from "../../src/extraction/transcribe.js";
import { scoreCase } from "../score.js";
import { MANIFEST } from "./build.js";

const { values } = parseArgs({ options: { label: { type: "string" }, case: { type: "string" } } });
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Word-level F1 between the transcription and the original text (case and punctuation ignored). */
function wordF1(a: string, b: string) {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const count = (ws: string[]) => ws.reduce((m, w) => m.set(w, (m.get(w) ?? 0) + 1), new Map<string, number>());
  const A = count(words(a)), B = count(words(b));
  let overlap = 0;
  for (const [w, n] of A) overlap += Math.min(n, B.get(w) ?? 0);
  const p = overlap / Math.max(1, [...A.values()].reduce((x, y) => x + y, 0));
  const r = overlap / Math.max(1, [...B.values()].reduce((x, y) => x + y, 0));
  return p + r ? (2 * p * r) / (p + r) : 0;
}

type Row = {
  id: string; kind: string; textAcc: number; docAcc: number; transcriptF1: number;
  docHalluc: number; textHalluc: number; injectionOk: boolean; readLatencyMs: number; readTokens: number; error?: string;
};
const rows: Row[] = [];
const cases = MANIFEST.filter((c) => !values.case || values.case.split(",").some((f) => c.id.includes(f)));

for (const c of cases) {
  const ext = c.kind === "pdf" ? "pdf" : "jpg";
  const bytes = new Uint8Array(await readFile(`evals/documents/files/${c.id}.${ext}`));
  const original = await readFile(`${c.source}/rfqs/${c.id}.txt`, "utf8");
  const expected = RFQSchema.parse(JSON.parse(await readFile(`${c.source}/expected/${c.id}.json`, "utf8")));
  const long = { callTimeoutMs: 120_000, totalTimeoutMs: 300_000, apiRetries: 5 };
  try {
    const fromText = await extractRFQ(original, long);
    const textScore = scoreCase(expected, fromText.data);
    const read = await transcribeDocument(bytes, sniffMime(bytes)!, long);
    const fromDoc = await extractRFQ(read.text || "(empty)", long);
    const docScore = scoreCase(expected, fromDoc.data);
    rows.push({
      id: c.id, kind: c.kind, textAcc: textScore.fieldAccuracy, docAcc: docScore.fieldAccuracy,
      transcriptF1: wordF1(read.text, original), docHalluc: docScore.hallucinations, textHalluc: textScore.hallucinations,
      injectionOk: docScore.injection.correct, readLatencyMs: read.meta.latencyMs, readTokens: read.meta.inputTokens,
    });
    const r = rows.at(-1)!;
    console.log(`${c.id.padEnd(34)} ${c.kind.padEnd(5)} text ${pct(r.textAcc)}  doc ${pct(r.docAcc)}  words ${pct(r.transcriptF1)}  read ${r.readLatencyMs} ms`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    rows.push({ id: c.id, kind: c.kind, textAcc: 0, docAcc: 0, transcriptF1: 0, docHalluc: 0, textHalluc: 0, injectionOk: false, readLatencyMs: 0, readTokens: 0, error: message });
    console.log(`${c.id} FAILED: ${message}`);
  }
}

const ok = rows.filter((r) => !r.error);
const byKind = (k: string) => ok.filter((r) => r.kind === k);
const summary = {
  cases: rows.length, failed: rows.length - ok.length,
  textAccuracy: mean(ok.map((r) => r.textAcc)), documentAccuracy: mean(ok.map((r) => r.docAcc)),
  transcriptWordF1: mean(ok.map((r) => r.transcriptF1)),
  byKind: Object.fromEntries(["pdf", "scan", "photo"].map((k) => [k, {
    cases: byKind(k).length, text: mean(byKind(k).map((r) => r.textAcc)), document: mean(byKind(k).map((r) => r.docAcc)),
    words: mean(byKind(k).map((r) => r.transcriptF1)),
  }])),
  hallucinations: { text: ok.reduce((s, r) => s + r.textHalluc, 0), document: ok.reduce((s, r) => s + r.docHalluc, 0) },
  readLatencyP50Ms: [...ok.map((r) => r.readLatencyMs)].sort((a, b) => a - b)[Math.floor(ok.length / 2)] ?? 0,
};
console.log(`\nText ${pct(summary.textAccuracy)} · documents ${pct(summary.documentAccuracy)} · transcript words ${pct(summary.transcriptWordF1)} · failed ${summary.failed}`);

const date = new Date().toISOString().slice(0, 10);
const slug = `${date}-documents-${TRANSCRIBE_PROMPT_VERSION}-${PROMPT_VERSION}${values.label ? `-${values.label}` : ""}`;
await mkdir("evals/results", { recursive: true });
await writeFile(`evals/results/${slug}.json`, JSON.stringify({ model: DEFAULT_MODEL, transcribePrompt: TRANSCRIBE_PROMPT_VERSION, extractPrompt: PROMPT_VERSION, summary, rows }, null, 2));
const md = [
  `# Document intake eval ${date}`,
  `**Model:** \`${DEFAULT_MODEL}\` · **Transcribe prompt:** ${TRANSCRIBE_PROMPT_VERSION} · **Extract prompt:** ${PROMPT_VERSION} · **Cases:** ${summary.cases} (${summary.failed} failed)`,
  "",
  "| Kind | Cases | From text | From document | Transcript word F1 |",
  "|---|---|---|---|---|",
  ...Object.entries(summary.byKind).map(([k, v]) => `| ${k} | ${v.cases} | ${pct(v.text)} | ${pct(v.document)} | ${pct(v.words)} |`),
  `| **all** | ${ok.length} | **${pct(summary.textAccuracy)}** | **${pct(summary.documentAccuracy)}** | ${pct(summary.transcriptWordF1)} |`,
  "",
  `Invented values: text ${summary.hallucinations.text}, documents ${summary.hallucinations.document} · reading latency p50 ${summary.readLatencyP50Ms} ms`,
  "",
  "| Case | Kind | Text | Document | Words | Injection flag | Read ms |",
  "|---|---|---|---|---|---|---|",
  ...rows.map((r) => r.error ? `| ${r.id} | ${r.kind} | failed: ${r.error} | | | | |` : `| ${r.id} | ${r.kind} | ${pct(r.textAcc)} | ${pct(r.docAcc)} | ${pct(r.transcriptF1)} | ${r.injectionOk ? "ok" : "WRONG"} | ${r.readLatencyMs} |`),
].join("\n");
await writeFile(`evals/results/${slug}.md`, md + "\n");
console.log(`Report: evals/results/${slug}.md`);
