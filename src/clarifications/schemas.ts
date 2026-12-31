import { z } from "zod";

/** API contract for asking the customer about an RFQ's open questions (F10). */

const questions = z.array(z.string().min(1).max(1000)).max(100);

export const DraftBody = z.object({
  questions: questions.min(1, "Choose at least one question").describe("Which of the RFQ's missingInfo to ask, exactly as they are there"),
});

export const Draft = z.object({
  subject: z.string(),
  message: z.string(),
  wording: z.enum(["ai", "mixed", "original"]).describe("original: the AI wasn't available, so the questions are as they stand on the RFQ. mixed: some are"),
});

export const SentBody = DraftBody.extend({
  subject: z.string().trim().min(1, "Subject is missing").max(200),
  message: z.string().trim().min(1, "Message is missing").max(10_000),
});

export const AnswerBody = z.object({
  answer: z.string().trim().min(1, "Write what the customer answered").max(10_000),
  resolved: questions.default([]).describe("Which of its questions are settled; they are removed from the RFQ's missingInfo"),
});

export const Clarification = z.object({
  id: z.uuid(),
  questions: z.array(z.string()),
  subject: z.string(),
  message: z.string(),
  sentAt: z.string().describe("When a person recorded it as sent. QuoteFlow doesn't send it"),
  sentBy: z.string().nullable().describe("Email of the person"),
  answer: z.object({ text: z.string(), resolved: z.array(z.string()), at: z.string(), by: z.string().nullable() }).nullable(),
});

export const ClarificationList = z.object({ items: z.array(Clarification).describe("Newest first") });

export const AnswerParams = z.object({ id: z.uuid(), clarificationId: z.uuid() });

export type ClarificationListDto = z.infer<typeof ClarificationList>;
export type DraftDto = z.infer<typeof Draft>;
