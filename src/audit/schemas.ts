import { z } from "zod";
import { ACTIONS, ENTITIES } from "./record.js";

/** API contract for the audit trail (F20). Read only: there is no way to change or delete an event. */

const value = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const ActivityEvent = z.object({
  id: z.number().int(),
  at: z.string(),
  actor: z.object({ id: z.uuid(), email: z.string().nullable() }).nullable().describe("null: done by the system"),
  action: z.enum(ACTIONS),
  entity: z.object({
    type: z.enum(ENTITIES),
    id: z.uuid(),
    label: z.string().nullable().describe("Its current name, number, SKU or email"),
  }),
  rfqId: z.uuid().nullable(),
  changes: z
    .array(z.object({ field: z.string(), from: value.optional(), to: value.optional() }))
    .describe("Without from and to: the field changed, but its value is private and not recorded. People and customers are shown by name"),
  details: z.record(z.string(), value),
});

const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.coerce.number().int().positive().optional().describe("nextBefore from the previous page"),
};

export const RfqActivityQuery = z.object(page);

export const ActivityQuery = z.object({
  ...page,
  entity: z.enum(ENTITIES).optional(),
  actor: z.uuid().optional().describe("Only what this person did"),
});

export const ActivityList = z.object({
  items: z.array(ActivityEvent).describe("Newest first"),
  nextBefore: z.number().int().nullable(),
});

export type ActivityListDto = z.infer<typeof ActivityList>;
