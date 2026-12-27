/**
 * Product matching eval. Runs the production retrieval and ranking code on an
 * in-memory Postgres with pgvector; only Gemini is remote.
 *
 *   npm run eval:matching                     # dev set
 *   npm run eval:matching -- --set holdout    # report-only, never tune on it
 *   npm run eval:matching -- --label run2     # suffix for the report name
 *   npm run eval:matching -- --no-save
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { EMBEDDING_MODEL, embedTexts } from "../../src/ai/embed.js";
import { organizations } from "../../src/db/schema.js";
import { geminiRanker } from "../../src/matching/rank.js";
import { queryText, retrieve, type RequestedItem } from "../../src/matching/retrieve.js";
import { suggest } from "../../src/matching/suggest.js";
import { parseProductCsv } from "../../src/products/import.js";
import { embedPending, importProducts, type Embed } from "../../src/products/service.js";
import { createTestDb } from "../../test/helpers/db.js";

interface Case extends RequestedItem {
  id: string;
  expected: string[];
  why: string;
}

const { values: args } = parseArgs({
  options: {
    set: { type: "string", default: "dev" },
    label: { type: "string" },
    "no-save": { type: "boolean", default: false },
  },
});
if (args.set !== "dev" && args.set !== "holdout") throw new Error("--set must be dev or holdout");

/** Keeps vectors on disk: they never change for the same text, and the free tier embeds only 100 texts a minute. */
const CACHE = "evals/.cache/embeddings.json";
const cache: Record<string, number[]> = JSON.parse(await readFile(CACHE, "utf8").catch(() => "{}"));
const embed: Embed = async (texts, task) => {
  const key = (text: string) => createHash("sha256").update(`${EMBEDDING_MODEL}|${task}|${text}`).digest("hex");
  const missing = [...new Set(texts)].filter((t) => !cache[key(t)]);
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    const vectors = await embedTexts(batch, task).catch(async () => {
      console.error("Embedding failed, probably the per-minute limit. Waiting 65 s...");
      await new Promise((r) => setTimeout(r, 65_000));
      return embedTexts(batch, task);
    });
    batch.forEach((t, n) => (cache[key(t)] = vectors[n]!));
    await mkdir("evals/.cache", { recursive: true });
    await writeFile(CACHE, JSON.stringify(cache));
  }
  return texts.map((t) => cache[key(t)]!);
};

const cases: Case[] = JSON.parse(await readFile(`evals/matching/${args.set}.json`, "utf8"));
const { db, close } = await createTestDb();
const [org] = await db.insert(organizations).values({ name: "Eval" }).returning();
const orgId = org!.id;
await importProducts(db, orgId, null, parseProductCsv(await readFile("evals/matching/catalogue.csv", "utf8")));
while (await embedPending(db, embed, { organizationId: orgId }));

const pct = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)}%` : "–");
const fitting = cases.filter((c) => c.expected.length);
const vectors = await embed(cases.map(queryText), "RETRIEVAL_QUERY");

const lines = [`# Product matching: ${args.set}`, ""];
lines.push("## Search only", "", "| Search | First result is right (single-fit items) | All fitting products in top 10 |", "|---|---|---|");
for (const [name, v, words] of [["Words", null, true], ["Vectors", vectors, false], ["Both (used)", vectors, true]] as const) {
  const found = await retrieve(db, orgId, cases, v, { words });
  const skus = new Map(cases.map((c, i) => [c.id, found[i]!.candidates.map((p) => p.sku)]));
  const single = fitting.filter((c) => c.expected.length === 1);
  const top1 = single.filter((c) => skus.get(c.id)![0] === c.expected[0]).length;
  const recalled = fitting.filter((c) => c.expected.every((s) => skus.get(c.id)!.includes(s))).length;
  lines.push(`| ${name} | ${pct(top1, single.length)} | ${pct(recalled, fitting.length)} |`);
}

const ranker = geminiRanker();
const started = Date.now();
const { suggestions, usage, error } = await suggest(db, { embed, ranker }, orgId, cases);
const latency = Date.now() - started;

const results = cases.map((c, i) => {
  const s = suggestions[i]!;
  const got = s.outcome === "match" ? [s.product!.sku] : s.outcome === "ambiguous" ? s.candidates.map((p) => p.sku) : [];
  const correct = s.outcome !== "unranked" && JSON.stringify([...got].sort()) === JSON.stringify([...c.expected].sort());
  const wrongSuggestion = s.outcome === "match" && !(c.expected.length === 1 && c.expected[0] === got[0]);
  return { id: c.id, description: c.description, why: c.why, expected: c.expected, got, correct, wrongSuggestion, ...{
    outcome: s.outcome, source: s.source, confidence: s.confidence, reason: s.reason } };
});
const count = (f: (r: (typeof results)[number]) => boolean) => results.filter(f).length;
const suggested = count((r) => r.outcome === "match");
const singles = count((r) => r.expected.length === 1);
const rightSingles = count((r) => r.outcome === "match" && r.correct);
lines.push("", `## With AI comparison (${ranker.info.model}, prompt ${ranker.info.promptVersion}, ${EMBEDDING_MODEL})`, "",
  "| Metric | Result |", "|---|---|",
  `| Fully correct (right product, right set of options, or rightly nothing) | ${pct(count((r) => r.correct), results.length)} (${count((r) => r.correct)}/${results.length}) |`,
  `| Precision: proposed products that are right | ${pct(rightSingles, suggested)} (${rightSingles}/${suggested}) |`,
  `| Recall: single-fit items with the right proposal | ${pct(rightSingles, singles)} (${rightSingles}/${singles}) |`,
  `| **Wrong suggestions** | **${count((r) => r.wrongSuggestion)}** |`,
  `| High-confidence answers that are correct | ${count((r) => r.confidence === "high" && r.correct)}/${count((r) => r.confidence === "high")} |`,
  `| Time for all ${results.length} items | ${latency} ms |`,
  `| Tokens in / out | ${usage.inputTokens} / ${usage.outputTokens} |`);
if (error) lines.push(`| AI error | ${error} |`);
const misses = results.filter((r) => !r.correct);
if (misses.length) {
  lines.push("", "## Misses", "", "| Case | Request | Expected | Got | Confidence | Reason given |", "|---|---|---|---|---|---|");
  for (const r of misses) {
    lines.push(`| ${r.id} | ${r.description} (${r.why}) | ${r.expected.join(", ") || "nothing"} | ${r.got.join(", ") || r.outcome} | ${r.confidence} | ${r.reason} |`);
  }
}
const report = lines.join("\n") + "\n";
console.log(report);
if (!args["no-save"]) {
  const base = `evals/results/${new Date().toISOString().slice(0, 10)}-matching-${ranker.info.promptVersion}-${args.set}${args.label ? `-${args.label}` : ""}`;
  await writeFile(`${base}.md`, report);
  await writeFile(`${base}.json`, JSON.stringify(results, null, 2) + "\n");
}
await close();
