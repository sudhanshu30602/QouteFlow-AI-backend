import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { memberships, quoteEmails, quotes, quoteVersions } from "../db/schema.js";
import { MailError, type Mailer } from "../email/mailer.js";
import { NotFoundError } from "../rfqs/service.js";
import { versionLogo } from "./logo.js";
import { renderQuotePdf } from "./pdf.js";
import type { QuoteDetailDto } from "./schemas.js";
import { getQuote, QuoteError } from "./service.js";

/** Emailing issued quotes to customers (F16). Every attempt is recorded, including demo and failed ones. */

// ---------- API contract ----------

const recipients = (label: string, min: number) =>
  z
    .array(z.string().trim().pipe(z.email(`${label}: an address is not valid`).max(320)))
    .min(min, "Add at least one recipient")
    .max(10, `${label}: at most 10 addresses`)
    .transform((list) => [...new Map(list.map((a) => [a.toLowerCase(), a])).values()]);

export const SendQuoteBody = z.object({
  requestId: z.uuid().describe("Made by the client for each new email. Sending the same id again returns the first result, not a second email"),
  version: z.number().int().min(1).describe("The version the person confirmed; must be the latest, issued one"),
  to: recipients("To", 1),
  cc: recipients("Cc", 0).default([]),
  subject: z
    .string()
    .trim()
    .min(1, "Subject is missing")
    .max(200)
    .refine((s) => !/[\r\n]/.test(s), "Subject must be one line"),
  message: z.string().trim().min(1, "Message is missing").max(10_000),
});

export const QuoteEmail = z.object({
  id: z.uuid(),
  version: z.number().int(),
  status: z
    .enum(["sending", "sent", "demo", "failed"])
    .describe("sent: the email service accepted it. demo: nothing was sent, because no email service is connected"),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  subject: z.string(),
  message: z.string(),
  fileName: z.string(),
  error: z.string().nullable(),
  attempts: z.number().int(),
  by: z.string().nullable().describe("Email of the person who sent it"),
  createdAt: z.string(),
  sentAt: z.string().nullable().describe("Only set when status is sent"),
});

export const QuoteEmails = z.object({
  mode: z.enum(["live", "demo"]).describe("demo: sending only records the email, clearly marked"),
  from: z.string().nullable(),
  replyTo: z.string().nullable().describe("The seller's email from the quote"),
  draft: z
    .object({ version: z.number().int(), to: z.array(z.string()), subject: z.string(), message: z.string(), fileName: z.string() })
    .nullable()
    .describe("A suggested email for the latest version; null while it can't be sent"),
  blocked: z.string().nullable().describe("Why the latest version can't be sent now"),
  items: z.array(QuoteEmail).describe("Newest first"),
});

export const EmailParams = z.object({ id: z.uuid(), emailId: z.uuid() });

// ---------- Rules ----------

const today = () => new Date().toISOString().slice(0, 10);

/** Issuing already required any approval, so "issued" also means "approved if it had to be". */
function whyBlocked({ current, versions }: QuoteDetailDto): string | null {
  if (current.version !== versions.at(-1)!.version) return "There is a newer version. Send that one instead";
  if (current.status !== "issued") return "Issue this version before sending it";
  if (current.validUntil && current.validUntil < today()) return "This quote's validity date has passed. Create a new version";
  return null;
}

const fileNameOf = (q: QuoteDetailDto) => `${q.number}-v${q.current.version}.pdf`;

function suggestedEmail(q: QuoteDetailDto) {
  const { customer, seller, validUntil, version } = q.current;
  const valid = validUntil
    ? ` It is valid until ${new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${validUntil}T00:00:00Z`))}.`
    : "";
  return {
    version,
    to: customer.email ? [customer.email] : [],
    subject: `Quotation ${q.number} from ${seller?.name ?? "us"}`,
    message:
      `Dear ${customer.contactName ?? customer.name ?? "customer"},\n\n` +
      `Thank you for your enquiry. Please find our quotation ${q.number} attached.${valid}\n\n` +
      `Please reply to this email if you have any questions.\n\nKind regards,\n${seller?.name ?? ""}`.trimEnd(),
    fileName: fileNameOf(q),
  };
}

// ---------- Reading ----------

const columns = {
  id: quoteEmails.id,
  version: quoteVersions.version,
  status: quoteEmails.status,
  to: quoteEmails.to,
  cc: quoteEmails.cc,
  subject: quoteEmails.subject,
  message: quoteEmails.message,
  fileName: quoteEmails.fileName,
  error: quoteEmails.error,
  attempts: quoteEmails.attempts,
  by: memberships.email,
  createdAt: quoteEmails.createdAt,
  sentAt: quoteEmails.sentAt,
};

async function readEmails(db: Db, organizationId: string, quoteId: string, emailId?: string) {
  const rows = await db
    .select(columns)
    .from(quoteEmails)
    .innerJoin(quoteVersions, eq(quoteVersions.id, quoteEmails.versionId))
    .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
    .leftJoin(memberships, eq(memberships.userId, quoteEmails.sentBy))
    .where(
      and(
        eq(quotes.organizationId, organizationId),
        eq(quotes.id, quoteId),
        emailId === undefined ? undefined : eq(quoteEmails.id, emailId),
      ),
    )
    .orderBy(desc(quoteEmails.createdAt), desc(quoteEmails.id))
    .limit(200);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), sentAt: r.sentAt?.toISOString() ?? null }));
}

export async function getQuoteEmails(db: Db, mailer: Mailer, organizationId: string, quoteId: string): Promise<z.infer<typeof QuoteEmails>> {
  const quote = await getQuote(db, organizationId, quoteId);
  const blocked = whyBlocked(quote);
  return {
    mode: mailer.mode,
    from: mailer.from,
    replyTo: quote.current.seller?.email ?? null,
    draft: blocked ? null : suggestedEmail(quote),
    blocked,
    items: await readEmails(db, organizationId, quoteId),
  };
}

// ---------- Sending ----------

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Log = (info: object, message: string) => void;

type EmailValues = Partial<typeof quoteEmails.$inferInsert>;

/** Saves how a send attempt ended, together with its audit event. */
async function finish(db: Db, emailId: string, actorId: string, status: "sent" | "demo" | "failed", values: EmailValues) {
  await db.transaction(async (tx) => {
    await tx.update(quoteEmails).set({ status, ...values }).where(eq(quoteEmails.id, emailId));
    await auditEmails(tx, [emailId], actorId, `email.${status}`);
  });
}

/** Says how many people it was addressed to, not who: the addresses are on the email itself. */
async function auditEmails(tx: Tx, ids: string[], actorId: string | null, action: "email.sent" | "email.demo" | "email.failed") {
  if (!ids.length) return;
  const rows = await tx
    .select({ email: { to: quoteEmails.to, cc: quoteEmails.cc, attempts: quoteEmails.attempts }, version: quoteVersions.version, quote: { id: quotes.id, rfqId: quotes.rfqId, organizationId: quotes.organizationId } })
    .from(quoteEmails)
    .innerJoin(quoteVersions, eq(quoteVersions.id, quoteEmails.versionId))
    .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
    .where(inArray(quoteEmails.id, ids));
  await record(tx, ...rows.map(({ email, version, quote }) => ({
    organizationId: quote.organizationId, actorId, action, entity: "quote" as const, entityId: quote.id, rfqId: quote.rfqId,
    details: { version, recipients: email.to.length + email.cc.length, attempt: email.attempts },
  })));
}

/** Hands a claimed ("sending") email to the mailer and records what happened. */
async function deliver(db: Db, mailer: Mailer, emailId: string, actorId: string, log: Log) {
  const [email] = await db.select().from(quoteEmails).where(eq(quoteEmails.id, emailId));
  const { to, cc, replyTo, subject, message, fileName, pdf } = email!;
  let messageId: string | null;
  try {
    const result = await mailer.send({
      idempotencyKey: emailId, to, cc, replyTo, subject, text: message, attachment: { fileName, content: pdf },
    });
    messageId = result.id;
  } catch (err) {
    const known = err instanceof MailError;
    log({ emailId, detail: known ? err.detail : String(err) }, "sending a quote email failed");
    await finish(db, emailId, actorId, "failed", {
      provider: mailer.provider, error: known ? err.message : "The email couldn't be sent. Try again in a moment",
    });
    return;
  }
  // Outside the try: if saving this fails, the email stays "sending" and failStaleEmails says it may have gone out.
  const live = mailer.mode === "live";
  await finish(db, emailId, actorId, live ? "sent" : "demo", {
    provider: mailer.provider, providerMessageId: messageId, error: null, sentAt: live ? new Date() : null,
  });
}

export async function sendQuote(
  db: Db,
  mailer: Mailer,
  organizationId: string,
  userId: string,
  quoteId: string,
  input: z.infer<typeof SendQuoteBody>,
  log: Log,
) {
  const quote = await getQuote(db, organizationId, quoteId, input.version);
  const existing = async () => {
    const [row] = await db
      .select({ id: quoteEmails.id })
      .from(quoteEmails)
      .where(and(eq(quoteEmails.organizationId, organizationId), eq(quoteEmails.requestId, input.requestId)));
    if (!row) return null;
    const [email] = await readEmails(db, organizationId, quoteId, row.id);
    if (!email) throw new QuoteError(409, "CONFLICT", "This request id was already used for another quote");
    return email;
  };
  const before = await existing();
  if (before) return before;

  const blocked = whyBlocked(quote);
  if (blocked) throw new QuoteError(409, "NOT_SENDABLE", blocked);

  // The exact file is kept: it's the evidence of what the customer got, and retries must be identical.
  const pdf = await renderQuotePdf(quote, quote.current.seller!, await versionLogo(db, organizationId, quoteId, quote.current));
  const [version] = await db
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.quoteId, quoteId), eq(quoteVersions.version, input.version)));
  const [created] = await db
    .insert(quoteEmails)
    .values({
      organizationId,
      versionId: version!.id,
      requestId: input.requestId,
      to: input.to,
      cc: input.cc,
      replyTo: quote.current.seller?.email ?? null,
      subject: input.subject,
      message: input.message,
      fileName: fileNameOf(quote),
      pdf,
      pdfSha256: createHash("sha256").update(pdf).digest("hex"),
      provider: mailer.provider,
      sentBy: userId,
    })
    .onConflictDoNothing({ target: [quoteEmails.organizationId, quoteEmails.requestId] })
    .returning({ id: quoteEmails.id });
  // A double click: the other request is already sending it.
  if (!created) return (await existing())!;

  await deliver(db, mailer, created.id, userId, log);
  return (await readEmails(db, organizationId, quoteId, created.id))[0]!;
}

/** Providers remember idempotency keys for 24 hours; stay inside that. */
const RETRY_HOURS = 23;

/** Tries a failed email again with the same key, content and file, so the customer can't get it twice. */
export async function retryQuoteEmail(db: Db, mailer: Mailer, organizationId: string, userId: string, quoteId: string, emailId: string, log: Log) {
  const [email] = await readEmails(db, organizationId, quoteId, emailId);
  if (!email) throw new NotFoundError("Email");
  const quote = await getQuote(db, organizationId, quoteId, email.version);
  const blocked = whyBlocked(quote);
  if (blocked) throw new QuoteError(409, "NOT_SENDABLE", blocked);
  if (email.status === "failed" && Date.now() - new Date(email.createdAt).getTime() > RETRY_HOURS * 3_600_000) {
    throw new QuoteError(409, "RETRY_EXPIRED", "This email is too old to retry safely. Check with the customer, then send a new one");
  }
  const [claimed] = await db
    .update(quoteEmails)
    .set({ status: "sending", error: null, attempts: sql`${quoteEmails.attempts} + 1`, claimedAt: new Date() })
    .where(and(eq(quoteEmails.id, emailId), eq(quoteEmails.status, "failed")))
    .returning({ id: quoteEmails.id });
  if (!claimed) throw new QuoteError(409, "NOT_FAILED", "Only a failed email can be tried again");
  await deliver(db, mailer, emailId, userId, log);
  return (await readEmails(db, organizationId, quoteId, emailId))[0]!;
}

/** Emails left "sending" by a crashed server become failed, so they can be retried. Longer than any send takes. */
export async function failStaleEmails(db: Db, staleMs = 2 * 60_000): Promise<string[]> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(quoteEmails)
      .set({ status: "failed", error: "Sending was interrupted, so it may or may not have gone out. Trying again is safe" })
      .where(and(eq(quoteEmails.status, "sending"), sql`${quoteEmails.claimedAt} < now() - make_interval(secs => ${staleMs / 1000})`))
      .returning({ id: quoteEmails.id });
    const ids = rows.map((r) => r.id);
    await auditEmails(tx, ids, null, "email.failed");
    return ids;
  });
}
