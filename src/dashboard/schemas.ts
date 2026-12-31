import { z } from "zod";

/** API contract for the dashboard (F04). The descriptions define each number; reports must use the same definitions. */

/** "New" = received in the last 7 UTC days, today included. */
export const NEW_DAYS = 7;
/** "Due soon" = due today or in the next 3 days. */
export const DUE_SOON_DAYS = 3;
/** Results cover the last 30 UTC days, today included. */
export const RESULT_DAYS = 30;

const count = z.number().int();
const amounts = z.array(z.object({ currency: z.string(), count, value: z.number() }));

export const Dashboard = z.object({
  rfqs: z
    .object({
      open: count,
      new: count.describe(`Received in the last ${NEW_DAYS} days (UTC, today included)`),
      newSince: z.string().describe("First day counted as new, YYYY-MM-DD"),
      unassigned: count,
      overdue: count.describe("The due date has passed (UTC)"),
      dueSoon: count.describe(`Due today or in the next ${DUE_SOON_DAYS} days; overdue ones are not included`),
      byStatus: z.object({ extracting: count, extraction_failed: count, extracted: count, reviewed: count }),
    })
    .describe("The workspace's open RFQs, which are those without an outcome"),
  followUps: z.object({ overdue: count, today: count, upcoming: count }).describe("Everyone's open follow-ups on open RFQs"),
  mine: z
    .object({
      open: count,
      overdue: count,
      dueSoon: count,
      followUps: z.object({ overdue: count, today: count, upcoming: count }),
    })
    .describe("The same numbers for RFQs the caller owns and follow-ups given to them"),
  quotes: z
    .array(z.object({ status: z.enum(["draft", "pending_approval", "approved", "issued"]), count, amounts }))
    .describe("Quotes on open RFQs by the status of their latest version. value: sum of its grand total, tax included; unpriced lines add nothing"),
  results: z
    .object({
      since: z.string().describe("First day counted, YYYY-MM-DD"),
      won: count,
      lost: count,
      other: count.describe("Cancelled, or closed for another reason"),
      wonAmounts: amounts.describe("Latest issued version of each won quote, tax included"),
    })
    .describe(`RFQs closed in the last ${RESULT_DAYS} days`),
});

export type DashboardDto = z.infer<typeof Dashboard>;
