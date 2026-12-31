import type { Db } from "../db/client.js";
import { auditEvents } from "../db/schema.js";

/** Writing the audit trail (F20). Call `record` in the same transaction as the change it describes. */

export const ACTIONS = [
  "rfq.created", "rfq.extracted", "rfq.extraction_failed", "rfq.updated", "rfq.confirmed", "rfq.planned", "rfq.customer_changed",
  "rfq.closed", "rfq.reopened",
  "clarification.sent", "clarification.answered",
  "match.suggested", "match.decided",
  "quote.created", "quote.draft_saved", "quote.submitted", "quote.approved", "quote.rejected", "quote.changes_requested",
  "quote.reopened", "quote.issued", "quote.version_created",
  "email.sent", "email.demo", "email.failed",
  "follow_up.planned", "follow_up.changed", "follow_up.completed", "follow_up.cancelled", "note.added",
  "customer.created", "customer.updated", "customer.archived", "customer.restored",
  "product.created", "product.updated", "product.imported",
  "settings.updated",
  "team.created", "team.invited", "team.invitation_revoked", "team.joined", "team.role_changed", "team.access_off", "team.access_on",
] as const;
export type Action = (typeof ACTIONS)[number];

export const ENTITIES = ["rfq", "quote", "follow_up", "customer", "product", "organization", "member", "invitation"] as const;
export type Entity = (typeof ENTITIES)[number];

type Value = string | number | boolean | null;
/** Without from/to: the field changed, but its value is private or long, so it isn't copied here. */
export interface Change {
  field: string;
  from?: Value;
  to?: Value;
}

/**
 * Contact details, addresses, tax IDs and free text. The trail says that they changed, never what they
 * were: it can't be edited, so personal data in it could never be corrected or removed.
 */
const PRIVATE = new Set([
  "customerContactName", "customerEmail", "customerPhone", "deliveryLocation", "contactName", "email", "phone", "address", "taxId",
  "notes", "description", "exclusions", "title",
  // Not personal, but only for roles that may see costs.
  "cost", "minMarginPercent",
]);

/** The fields of `after` that differ from `before`. */
export function diff(before: object, after: object): Change[] {
  const old = before as Record<string, unknown>;
  return Object.entries(after).flatMap(([field, to]): Change[] => {
    const from = old[field];
    if (to === undefined || JSON.stringify(from ?? null) === JSON.stringify(to)) return [];
    const plain = (v: unknown): v is Value | undefined => v == null || (typeof v !== "object" && String(v).length <= 200);
    if (PRIVATE.has(field) || !plain(from) || !plain(to)) return [{ field }];
    return [{ field, from: from ?? null, to }];
  });
}

export interface AuditEntry {
  organizationId: string;
  /** null: the system did it. */
  actorId: string | null;
  action: Action;
  entity: Entity;
  entityId: string;
  /** Set for everything that belongs to an RFQ, so its history is one query. */
  rfqId?: string;
  changes?: Change[];
  /** Small facts only: numbers, codes and ids. No personal data or free text. */
  details?: Record<string, Value>;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function record(tx: Tx, ...entries: AuditEntry[]) {
  if (entries.length) await tx.insert(auditEvents).values(entries);
}
