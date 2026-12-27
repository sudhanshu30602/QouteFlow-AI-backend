import { z } from "zod";

/** API contract for notifications (F18). Everyone only ever sees and changes their own. */

export const KINDS = [
  "rfq_assigned", // someone gave you an RFQ
  "follow_up_assigned", // someone gave you a follow-up
  "approval_requested", // a quote waits for a decision you may take
  "approval_decided", // your quote was approved, rejected or sent back
  "follow_up_overdue", // your open follow-up is past its date
  "rfq_due", // your open RFQ is due tomorrow or earlier and its quote isn't issued
] as const;
export type NotificationKind = (typeof KINDS)[number];

export const DECISIONS = ["approved", "rejected", "changes_requested"] as const;

/** Facts from the moment it happened. Names are looked up when reading. */
export interface NotificationDetails {
  decision?: (typeof DECISIONS)[number];
  version?: number;
  dueDate?: string;
}

export const Notification = z.object({
  id: z.number().int(),
  kind: z.enum(KINDS),
  at: z.string(),
  read: z.boolean(),
  actor: z.object({ id: z.uuid(), email: z.string().nullable() }).nullable().describe("Who caused it; null for date reminders"),
  rfq: z.object({ id: z.uuid(), customer: z.string().nullable(), reference: z.string().nullable() }),
  quote: z.object({ id: z.uuid(), number: z.string(), version: z.number().int().nullable() }).nullable(),
  followUp: z.object({ id: z.uuid(), title: z.string() }).nullable(),
  decision: z.enum(DECISIONS).nullable(),
  dueDate: z.string().nullable(),
});

export const NotificationQuery = z.object({
  unread: z.enum(["true", "false"]).default("false").transform((v) => v === "true").describe("Only unread ones"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.coerce.number().int().positive().optional().describe("nextBefore from the previous page"),
});

export const NotificationList = z.object({
  items: z.array(Notification).describe("Newest first"),
  unread: z.number().int().describe("All unread ones, not only this page"),
  nextBefore: z.number().int().nullable(),
});

export const UnreadCount = z.object({ unread: z.number().int() });

export const NotificationParams = z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
export const ReadBody = z.object({ read: z.boolean() });
export const ReadAllBody = z.object({
  upTo: z.number().int().positive().describe("Newest id on screen, so one that arrives meanwhile stays unread"),
});

export const Preferences = z.object({
  muted: z.array(z.enum(KINDS)).max(KINDS.length).describe("Kinds this person doesn't want"),
});

export type NotificationDto = z.infer<typeof Notification>;
export type NotificationListDto = z.infer<typeof NotificationList>;
