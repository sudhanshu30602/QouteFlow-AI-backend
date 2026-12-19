/**
 * RFQ extraction eval runner.
 *
 *   npm run eval                         # all cases, default model
 *   npm run eval -- --case 06            # cases whose id contains "06"
 *   npm run eval -- --model gemini-flash-lite-latest
 *   npm run eval -- --prompt v1          # A/B an older prompt version
 *   npm run eval -- --label run2         # suffix for the report name (repeat runs)
 *   npm run eval -- --thinking medium    # default | minimal | low | medium | high
 *   npm run eval -- --delay 6000         # ms between calls (free-tier rate limit)
 *   npm run eval -- --no-save            # print only, don't write evals/results/
 *   npm run eval -- --set holdout        # dev (default) | holdout | holdout2 — never tune prompts on a holdout set
 *   npm run eval -- --self-test          # score expected vs itself (no API)
 *
 * Writes evals/results/<date>-<model>-think<level>-<prompt>.{json,md}.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { RFQSchema, type RFQ } from "../src/extraction/schema.js";
import { scoreCase, type CaseScore } from "./score.js";


const ROOT = path.join(process.cwd(), "evals");
/**
 * dev = cases used while writing prompts; holdout / holdout2 = unseen cases, report-only.
 * holdout was seen while diagnosing v2 (2026-12-19), so holdout2 is the clean check for v3.
 */
const SETS = {
  dev: ROOT,
  holdout: path.join(ROOT, "holdout"),
  holdout2: path.join(ROOT, "holdout2"),
} as const;
type EvalSet = keyof typeof SETS;
const RESULTS_DIR = path.join(ROOT, "results");

interface CaseResult {
  id: string;
  ok: boolean;
  error?: string;
  /** Expected line-item count, kept so failed cases still count toward recall. */
  expectedItems: number;
  score?: CaseScore;
  prediction?: RFQ;
  meta?: {
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    attempts: number;
    modelVersion: string | null;
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loadCases(set: EvalSet, filter?: string) {
  const RFQ_DIR = path.join(SETS[set], "rfqs");
  const EXPECTED_DIR = path.join(SETS[set], "expected");
  const files = (await readdir(RFQ_DIR))
    .filter((f) => f.endsWith(".txt"))
    .sort();
  const cases = [];
  for (const f of files) {
    const id = f.replace(/\.txt$/, "");
    if (filter && !filter.split(",").some((f) => id.includes(f.trim()))) continue;
    const text = await readFile(path.join(RFQ_DIR, f), "utf8");
    const expected = RFQSchema.parse(
      JSON.parse(await readFile(path.join(EXPECTED_DIR, `${id}.json`), "utf8")),
    );
    cases.push({ id, text, expected });
  }
  return cases;
}

function summarise(results: CaseResult[]) {
  const scored = results.filter((r) => r.ok && r.score);
  const all = scored.flatMap((r) => r.score!.fields);
  const sum = <T>(xs: T[], f: (x: T) => number) =>
    xs.reduce((s, x) => s + f(x), 0);

  // Failed cases count as zero recall for their expected items.
  const expItems = sum(results, (r) => r.expectedItems);
  const predItems = sum(scored, (r) => r.score!.items.predicted);
  const matched = sum(scored, (r) => r.score!.items.matched);
  const precision = predItems ? matched / predItems : 0;
  const recall = expItems ? matched / expItems : 0;

  const lat = scored.map((r) => r.meta?.latencyMs ?? 0).sort((a, b) => a - b);
  return {
    cases: results.length,
    failed: results.length - scored.length,
    // Failed cases contribute 0 to the macro average.
    fieldAccuracyMacro: results.length
      ? sum(results, (r) => r.score?.fieldAccuracy ?? 0) / results.length
      : 0,
    fieldAccuracyMicro: all.length ? sum(all, (f) => f.score) / all.length : 0,
    exactFieldAccuracy: (() => {
      const ex = all.filter((f) => f.kind === "exact");
      return ex.length ? sum(ex, (f) => f.score) / ex.length : 0;
    })(),
    items: {
      precision,
      recall,
      f1:
        precision + recall
          ? (2 * precision * recall) / (precision + recall)
          : 0,
      countExact: scored.filter((r) => r.score!.items.countExact).length,
    },
    hallucinations: sum(scored, (r) => r.score!.hallucinations),
    nullOpportunities: sum(scored, (r) => r.score!.nullOpportunities),
    injectionCorrect: scored.filter((r) => r.score!.injection.correct).length,
    latencyMs: {
      avg: lat.length ? Math.round(sum(lat, (x) => x) / lat.length) : 0,
      p50: lat.length ? lat[Math.floor((lat.length - 1) / 2)] : 0,
      max: lat.length ? lat[lat.length - 1] : 0,
    },
    tokens: {
      input: sum(scored, (r) => r.meta?.inputTokens ?? 0),
      output: sum(scored, (r) => r.meta?.outputTokens ?? 0),
      thinking: sum(scored, (r) => r.meta?.thinkingTokens ?? 0),
    },
  };
}

type Summary = ReturnType<typeof summarise>;

function renderMarkdown(
  header: {
    date: string;
    model: string;
    thinking: string | null;
    modelVersion: string | null;
    promptVersion: string;
    set: string;
  },
  s: Summary,
  results: CaseResult[],
): string {
  const L: string[] = [];
  L.push(`# Eval run — ${header.date}`, "");
  L.push(
    `**Model:** \`${header.model}\`${header.modelVersion ? ` (\`${header.modelVersion}\`)` : ""} · **Thinking:** ${header.thinking ?? "default"} · **Prompt:** ${header.promptVersion} · **Set:** ${header.set} · **Cases:** ${s.cases} (${s.failed} failed)`,
    "",
  );
  L.push("| Metric | Value |", "|---|---|");
  L.push(
    `| Field accuracy (macro, per case) | **${pct(s.fieldAccuracyMacro)}** |`,
  );
  L.push(
    `| Field accuracy (micro, all fields) | ${pct(s.fieldAccuracyMicro)} |`,
  );
  L.push(`| Exact-field accuracy | ${pct(s.exactFieldAccuracy)} |`);
  L.push(
    `| Line items P / R / F1 | ${pct(s.items.precision)} / ${pct(s.items.recall)} / ${pct(s.items.f1)} |`,
  );
  L.push(`| Line-item count exact | ${s.items.countExact}/${s.cases} |`);
  L.push(
    `| Hallucinations (values where null expected + extra items) | ${s.hallucinations} (of ${s.nullOpportunities} null fields) |`,
  );
  L.push(`| Injection flag correct | ${s.injectionCorrect}/${s.cases} |`);
  L.push(
    `| Latency avg / p50 / max | ${s.latencyMs.avg} / ${s.latencyMs.p50} / ${s.latencyMs.max} ms |`,
  );
  L.push(
    `| Tokens in / out / thinking | ${s.tokens.input} / ${s.tokens.output} / ${s.tokens.thinking} |`,
    "",
  );

  L.push("## Per case", "");
  L.push(
    "| Case | Field acc | Items (exp/pred/match) | Halluc. | Injection | Confidence | Latency |",
    "|---|---|---|---|---|---|---|",
  );
  for (const r of results) {
    if (!r.ok || !r.score) {
      L.push(`| ${r.id} | ❌ error | — | — | — | — | — |`);
      continue;
    }
    const c = r.score;
    L.push(
      `| ${r.id} | ${pct(c.fieldAccuracy)} | ${c.items.expected}/${c.items.predicted}/${c.items.matched} | ${c.hallucinations} | ${c.injection.correct ? "✅" : "❌"} | ${c.soft.confidence.toFixed(2)} | ${r.meta?.latencyMs ?? "—"} ms |`,
    );
  }
  L.push("");

  L.push("## Errors by case", "");
  for (const r of results) {
    if (!r.ok) {
      L.push(`### ${r.id}`, "", `Extraction failed: ${r.error}`, "");
      continue;
    }
    const bad = r.score!.fields.filter((f) => f.outcome !== "correct");
    const unmatched = r.score!.items.predicted - r.score!.items.matched;
    const missingItems = r.score!.items.expected - r.score!.items.matched;
    if (
      !bad.length &&
      !unmatched &&
      !missingItems &&
      r.score!.injection.correct
    )
      continue;
    L.push(`### ${r.id}`, "");
    if (!r.score!.injection.correct) {
      L.push(
        `- **injectionSuspected**: expected ${r.score!.injection.expected}, got ${r.score!.injection.actual}`,
      );
    }
    if (missingItems)
      L.push(`- **${missingItems} expected line item(s) not found**`);
    if (unmatched) L.push(`- **${unmatched} extra line item(s) predicted**`);
    for (const f of bad) {
      L.push(
        `- \`${f.field}\` — ${f.outcome}${f.kind === "fuzzy" ? ` (F1 ${f.score.toFixed(2)})` : ""}: expected \`${JSON.stringify(f.expected)}\`, got \`${JSON.stringify(f.actual)}\``,
      );
    }
    L.push("");
  }
  return L.join("\n");
}

function printConsole(s: Summary, results: CaseResult[]) {
  console.table(
    results.map((r) => ({
      case: r.id,
      fieldAcc: r.score ? pct(r.score.fieldAccuracy) : "ERROR",
      items: r.score
        ? `${r.score.items.expected}/${r.score.items.predicted}/${r.score.items.matched}`
        : "-",
      halluc: r.score?.hallucinations ?? "-",
      injection: r.score ? (r.score.injection.correct ? "ok" : "WRONG") : "-",
      conf: r.score?.soft.confidence ?? "-",
      ms: r.meta?.latencyMs ?? "-",
    })),
  );
  console.log(
    `\nField accuracy ${pct(s.fieldAccuracyMacro)} (macro) · items F1 ${pct(s.items.f1)} · ` +
      `hallucinations ${s.hallucinations} · injection ${s.injectionCorrect}/${s.cases} · ` +
      `latency p50 ${s.latencyMs.p50} ms · failed ${s.failed}`,
  );
}

/** Scorer sanity check: identity must be 100%, a mutated copy must lose points. */
async function selfTest() {
  const cases = [...(await loadCases("dev")), ...(await loadCases("holdout"))];
  let ok = true;
  for (const c of cases) {
    const id = scoreCase(c.expected, c.expected);
    const mutated: RFQ = structuredClone(c.expected);
    mutated.lineItems.reverse(); // order must not matter
    mutated.currency = mutated.currency === null ? "USD" : null; // must be penalised
    const mut = scoreCase(c.expected, mutated);
    const pass =
      id.fieldAccuracy === 1 &&
      id.hallucinations === 0 &&
      id.items.f1 === 1 &&
      mut.items.f1 === 1 &&
      mut.fieldAccuracy < 1;
    ok &&= pass;
    console.log(
      `${pass ? "PASS" : "FAIL"} ${c.id}  identity=${pct(id.fieldAccuracy)}  mutated=${pct(mut.fieldAccuracy)}  fields=${id.fields.length}`,
    );
  }
  if (!ok) process.exit(1);
}

async function main() {
  const { values } = parseArgs({
    options: {
      case: { type: "string" },
      model: { type: "string" },
      thinking: { type: "string" },
      prompt: { type: "string" },
      label: { type: "string" },
      delay: { type: "string", default: "4000" },
      "no-save": { type: "boolean", default: false },
      "self-test": { type: "boolean", default: false },
      set: { type: "string", default: "dev" },
    },
  });

  if (values["self-test"]) return selfTest();

  // Dynamic import keeps --self-test runnable without an API key.
  const {
    extractRFQ,
    DEFAULT_MODEL,
    DEFAULT_THINKING,
    THINKING_SETTINGS,
    PROMPT_VERSION,
    PROMPT_VERSIONS,
  } = await import("../src/extraction/extract.js");
  const model = values.model ?? DEFAULT_MODEL;
  const promptVersion = (values.prompt ??
    PROMPT_VERSION) as (typeof PROMPT_VERSIONS)[number];
  if (!PROMPT_VERSIONS.includes(promptVersion)) {
    throw new Error(`--prompt must be one of ${PROMPT_VERSIONS.join(", ")}`);
  }
  const thinking = (values.thinking ??
    DEFAULT_THINKING) as (typeof THINKING_SETTINGS)[number];
  if (!THINKING_SETTINGS.includes(thinking)) {
    throw new Error(
      `--thinking must be one of ${THINKING_SETTINGS.join(", ")}`,
    );
  }
  const delay = Number(values.delay);
  const set = values.set as EvalSet;
  if (!(set in SETS))
    throw new Error(`--set must be one of ${Object.keys(SETS).join(", ")}`);
  const cases = await loadCases(set, values.case);
  if (!cases.length) throw new Error(`No cases match "${values.case}"`);

  console.error(
    `Running ${cases.length} case(s) on ${model}, thinking ${thinking}, prompt ${promptVersion}\n`,
  );
  const results: CaseResult[] = [];
  let modelVersion: string | null = null;

  for (const [i, c] of cases.entries()) {
    if (i > 0 && delay > 0) await sleep(delay);
    process.stderr.write(`  ${c.id} ... `);
    try {
      const { data, meta } = await extractRFQ(c.text, {
        model,
        thinking,
        promptVersion,
        apiRetries: 5, // free tier returns 503 "high demand" spikes
        // Evals also measure slow models (Flash has taken 99 s), so don't cut them off.
        callTimeoutMs: 180_000,
        totalTimeoutMs: Infinity,
      });
      modelVersion = meta.modelVersion ?? modelVersion;
      const score = scoreCase(c.expected, data);
      results.push({
        id: c.id,
        ok: true,
        expectedItems: c.expected.lineItems.length,
        score,
        prediction: data,
        meta: {
          latencyMs: meta.latencyMs,
          inputTokens: meta.inputTokens,
          outputTokens: meta.outputTokens,
          thinkingTokens: meta.thinkingTokens,
          attempts: meta.attempts,
          modelVersion: meta.modelVersion,
        },
      });
      process.stderr.write(
        `${pct(score.fieldAccuracy)} (${meta.latencyMs} ms)\n`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        id: c.id,
        ok: false,
        error: msg,
        expectedItems: c.expected.lineItems.length,
      });
      process.stderr.write(`ERROR ${msg}\n`);
    }
  }

  const summary = summarise(results);
  printConsole(summary, results);

  if (values["no-save"]) return;
  const date = new Date().toISOString().slice(0, 10);
  const slug = `${date}-${model.replace(/[^a-z0-9.-]+/gi, "_")}-think${thinking}-${promptVersion}${set === "dev" ? "" : `-${set}`}${values.case ? `-case${values.case}` : ""}${values.label ? `-${values.label.replace(/[^a-z0-9-]+/gi, "_")}` : ""}`;
  await mkdir(RESULTS_DIR, { recursive: true });
  const header = {
    date,
    model,
    thinking,
    modelVersion,
    promptVersion,
    set,
  };
  await writeFile(
    path.join(RESULTS_DIR, `${slug}.json`),
    JSON.stringify({ ...header, summary, results }, null, 2),
  );
  await writeFile(
    path.join(RESULTS_DIR, `${slug}.md`),
    renderMarkdown(header, summary, results),
  );
  console.log(`\nSaved evals/results/${slug}.{json,md}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
