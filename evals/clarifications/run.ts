/**
 * Checks the AI's wording of open questions on the extraction eval cases (synthetic RFQs).
 * Usage: npm run eval:clarifications -- [expected|holdout|holdout2]
 * Automatic checks only: every note got a question, it is a question, and it contains no number that isn't in its input.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { geminiClarifier } from "../../src/clarifications/draft.js";
import { RFQSchema } from "../../src/extraction/schema.js";

const set = process.argv[2] ?? "expected";
const dir = [`evals/${set}/expected`, `evals/${set}`].find((d) => existsSync(d) && readdirSync(d).some((f) => f.endsWith(".json")));
if (!dir) throw new Error(`No cases in evals/${set}`);
const cases = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ name: f.replace(".json", ""), rfq: RFQSchema.parse(JSON.parse(readFileSync(`${dir}/${f}`, "utf8"))) }))
  .filter((c) => c.rfq.missingInfo.length);

const clarifier = geminiClarifier();
const numbers = (s: string) => new Set(s.replace(/(?<=\d),(?=\d)/g, "").match(/\d+(?:\.\d+)?/g) ?? []);
const total = { notes: 0, worded: 0, question: 0, invented: 0, failed: 0 };
const latencies: number[] = [];

const queue = [...cases];
async function worker() {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const notes = c.rfq.missingInfo;
    const items = c.rfq.lineItems.map(({ description, quantity, unit }) => ({ description, quantity, unit }));
    const known = numbers(JSON.stringify([notes, items]));
    const started = Date.now();
    total.notes += notes.length;
    try {
      const { questions } = await clarifier.word({ notes, items }, { apiRetries: 2, callTimeoutMs: 20_000, totalTimeoutMs: 45_000 });
      latencies.push(Date.now() - started);
      questions.forEach((q, i) => {
        const invented = q ? [...numbers(q)].filter((n) => !known.has(n)) : [];
        if (q) total.worded++;
        if (q?.includes("?")) total.question++;
        if (invented.length) total.invented++;
        console.log(`[${c.name}] ${notes[i]}\n   → ${q ?? "(none)"}${invented.length ? `   !! new numbers: ${invented.join(", ")}` : ""}`);
      });
    } catch (err) {
      total.failed++;
      console.log(`[${c.name}] FAILED: ${String(err)}`);
    }
  }
}
await Promise.all([worker(), worker(), worker()]);
latencies.sort((a, b) => a - b);
console.log(JSON.stringify({ set, cases: cases.length, ...total, p50Ms: latencies[Math.floor(latencies.length / 2)] ?? null }));
