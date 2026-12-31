import { expect, it } from "vitest";
import { buildLetter, readQuestions } from "../src/clarifications/draft.js";

it("reads only clear answers from the model", () => {
  const raw = (results: object[]) => JSON.stringify({ results });
  expect(readQuestions(["a", "b"], raw([{ note: 2, question: " B\n? " }, { note: 9, question: "?" }]))).toEqual([null, "B ?"]);
  expect(readQuestions(["a"], raw([{ note: 1, question: "x?" }, { note: 1, question: "y?" }]))).toEqual([null]);
  expect(readQuestions(["a"], raw([{ note: 1, question: "x".repeat(501) }]))).toEqual([null]);
  for (const bad of [undefined, "", "nope", "{}"]) expect(readQuestions(["a"], bad)).toEqual([null]);
  expect(buildLetter({ customer: null, reference: null, seller: "Acme", questions: ["Q?"] }).message).toMatch(/^Dear customer,/);
});
