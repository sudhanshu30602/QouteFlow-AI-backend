import { z } from "zod";

/** An empty value in .env means "not set". */
const optionalText = z
  .string()
  .optional()
  .transform((s) => s || undefined);

/**
 * Environment is validated once at startup so misconfiguration fails fast
 * with a clear message instead of at the first request.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:3000")
    .transform((s) =>
      s
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  DATABASE_URL: z.url(),
  /** Project URL, used to verify access tokens. Not a secret. */
  SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  GEMINI_API_KEY: z.string().min(1),
  /** Optional, for cost estimates: USD per million tokens. Leave unset on the free tier. */
  AI_PRICE_INPUT_USD_PER_MTOK: z.coerce.number().nonnegative().optional(),
  AI_PRICE_OUTPUT_USD_PER_MTOK: z.coerce.number().nonnegative().optional(),
  /** Resend, for emailing quotes. Leave both unset for demo mode: emails are recorded but not sent. */
  RESEND_API_KEY: optionalText,
  /** Sender on a domain verified in Resend, e.g. "Acme Sales <quotes@acme.com>". */
  EMAIL_FROM: optionalText,
}).refine((e) => !e.RESEND_API_KEY === !e.EMAIL_FROM, {
  path: ["EMAIL_FROM"],
  message: "Set RESEND_API_KEY and EMAIL_FROM together, or neither",
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // Tolerate stray whitespace/backticks around values pasted into .env.
  const cleaned = Object.fromEntries(
    Object.entries(source).map(([k, v]) => [k.trim(), v?.trim().replace(/^`|`$/g, "")]),
  );
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment:\n${issues.join("\n")}`);
  }
  return parsed.data;
}
