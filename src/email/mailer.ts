/** Sending email. Without a provider configured the app runs in demo mode: nothing leaves the server. */

export interface OutgoingEmail {
  /** Same key + same content = the provider sends it at most once, so a retry can't reach the customer twice. */
  idempotencyKey: string;
  to: string[];
  cc: string[];
  replyTo: string | null;
  subject: string;
  text: string;
  attachment: { fileName: string; content: Buffer };
}

export interface Mailer {
  /** demo: accepts emails without sending them. */
  mode: "live" | "demo";
  provider: string;
  /** Sender address; null in demo mode. */
  from: string | null;
  /** Resolves only when the provider accepted the email. */
  send(email: OutgoingEmail): Promise<{ id: string | null }>;
}

export class MailError extends Error {
  constructor(
    /** Safe to show the user. */
    message: string,
    /** For the logs only: may name the provider account. */
    public readonly detail?: string,
  ) {
    super(message);
    this.name = "MailError";
  }
}

export const demoMailer: Mailer = { mode: "demo", provider: "demo", from: null, send: async () => ({ id: null }) };

const TIMEOUT_MS = 20_000;

/** https://resend.com/docs/api-reference/emails/send-email */
export function resendMailer(apiKey: string, from: string, fetchFn: typeof fetch = fetch): Mailer {
  return {
    mode: "live",
    provider: "resend",
    from,
    async send(email) {
      let res: Response;
      try {
        res = await fetchFn("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            "idempotency-key": email.idempotencyKey,
          },
          body: JSON.stringify({
            from,
            to: email.to,
            ...(email.cc.length && { cc: email.cc }),
            ...(email.replyTo && { reply_to: email.replyTo }),
            subject: email.subject,
            text: email.text,
            attachments: [{ filename: email.attachment.fileName, content: email.attachment.content.toString("base64") }],
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        throw new MailError("The email service didn't respond. Try again in a moment", String(err));
      }
      const body = (await res.json().catch(() => null)) as { id?: unknown; message?: unknown } | null;
      if (res.ok && typeof body?.id === "string") return { id: body.id };
      const detail = `${res.status} ${typeof body?.message === "string" ? body.message : ""}`.trim();
      if (res.status === 401 || res.status === 403) {
        throw new MailError("The email service refused to send. Ask an admin to check its setup", detail);
      }
      if (res.status === 400 || res.status === 422) {
        throw new MailError("The email service rejected this email. Check the addresses", detail);
      }
      if (res.status === 429) throw new MailError("The email service's sending limit was reached. Try again later", detail);
      throw new MailError("The email service had a problem. Try again in a moment", detail);
    },
  };
}
