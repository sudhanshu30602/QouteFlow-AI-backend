import { z } from "zod";
import { text } from "../rfqs/schemas.js";

/** API contract for follow-ups and the customer timeline (F17). */

const title = z.string().trim().min(1, "Say what has to be done").max(300);
const dueDate = z.iso.date("Due date is not a valid date");

export const FollowUpBody = z.object({
  title,
  dueDate,
  assigneeId: z.uuid().optional().describe("Defaults to you. Assigning others needs the assignRfqs permission"),
});

export const FollowUpChange = FollowUpBody.partial().refine(
  (b) => Object.values(b).some((v) => v !== undefined),
  "Send at least one field to change",
);

export const CompleteBody = z.object({
  result: text("Result", 5000).default(null).describe("What came out of it; shown on the timeline"),
  next: FollowUpBody.optional().describe("Creates the next follow-up in the same step"),
});

export const NoteBody = z.object({
  kind: z.enum(["note", "call", "meeting", "message"]).describe("message: the customer wrote, e.g. by email or chat"),
  body: z.string().trim().min(1, "Write something first").max(10_000),
});

export const FollowUp = z.object({
  id: z.uuid(),
  title: z.string(),
  dueDate: z.string().describe("YYYY-MM-DD"),
  status: z.enum(["open", "done", "cancelled"]),
  overdue: z.boolean().describe("Open and the due date has passed (UTC)"),
  assignee: z.object({ id: z.uuid(), email: z.string().nullable(), active: z.boolean() }),
  result: z.string().nullable(),
  finishedAt: z.string().nullable().describe("When it was completed or cancelled"),
  finishedBy: z.string().nullable().describe("Email of the person who completed or cancelled it"),
  rfq: z.object({ id: z.uuid(), customer: z.string().nullable(), reference: z.string().nullable() }),
  createdAt: z.string(),
});

export const FollowUpQuery = z.object({
  state: z.enum(["open", "done"]).default("open").describe("open: earliest due first, without closed RFQs. done: latest due first"),
  assignee: z.union([z.literal("me"), z.uuid()]).optional(),
  due: z.enum(["overdue", "today", "upcoming"]).optional().describe("Compared with today in UTC"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional().describe("nextCursor from the previous page; keep the same filters"),
});

export const FollowUpList = z.object({
  items: z.array(FollowUp),
  nextCursor: z.string().nullable(),
  counts: z
    .object({ overdue: z.number().int(), today: z.number().int(), upcoming: z.number().int() })
    .describe("Open follow-ups for the same assignee filter"),
});

const event = { id: z.uuid(), at: z.string(), by: z.string().nullable().describe("Email of the person") };

export const TimelineEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("note"), ...event, kind: NoteBody.shape.kind, body: z.string() }),
  z.object({ type: z.literal("follow_up_done"), ...event, title: z.string(), result: z.string().nullable() }),
  z.object({
    type: z.literal("email"),
    ...event,
    status: z.enum(["sending", "sent", "demo", "failed"]).describe("Only sent means an email really went out"),
    to: z.array(z.string()),
    subject: z.string(),
    quoteId: z.uuid(),
    version: z.number().int(),
  }),
]);

export const Timeline = z.object({
  followUps: z.array(FollowUp).describe("Open ones, earliest due first"),
  events: z.array(TimelineEvent).describe("Newest first, at most 200"),
});

export const FollowUpParams = z.object({ id: z.uuid() });

export type FollowUpDto = z.infer<typeof FollowUp>;
export type TimelineDto = z.infer<typeof Timeline>;
