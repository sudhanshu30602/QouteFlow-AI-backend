import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { companyLogos, organizations, quotes, quoteVersions } from "../db/schema.js";
import { sniffMime } from "../extraction/transcribe.js";
import { NotFoundError } from "../rfqs/service.js";

/**
 * The company logo printed on quotes (F15). An upload is redrawn as a small PNG on white before it is
 * stored, so a damaged, huge or odd file is refused here and never reaches the PDF. Stored logos are
 * never changed or deleted: issued versions keep pointing at the one they were issued with.
 */

export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
/** About 400 dpi at the size it is printed (see pdf.ts). */
const BOX = { width: 900, height: 300 };
/** Width × height; a small file can unpack to a huge picture. */
const MAX_PIXELS = 40_000_000;

export class LogoRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LogoRejectedError";
  }
}

async function normalise(bytes: Buffer): Promise<Buffer> {
  if (bytes.length > MAX_LOGO_BYTES) throw new LogoRejectedError("The logo is larger than 2 MB");
  const type = sniffMime(bytes);
  if (!type?.startsWith("image/")) throw new LogoRejectedError("Upload a PNG, JPEG or WebP image");
  try {
    return await sharp(bytes, { limitInputPixels: MAX_PIXELS })
      .rotate() // as the camera or phone says it should be shown
      .resize({ ...BOX, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" })
      .toColourspace("srgb")
      .png()
      .toBuffer();
  } catch {
    throw new LogoRejectedError("This image can't be read. Try saving it again as PNG");
  }
}

/** Sets or removes (null) the logo for quotes that aren't issued yet. Who may call this is checked by the route. */
export async function setLogo(db: Db, organizationId: string, userId: string, upload: Buffer | null): Promise<string | null> {
  const data = upload && (await normalise(upload));
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ logoId: organizations.logoId })
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .for("update");
    if (!before) throw new NotFoundError("Organization");
    let logoId: string | null = null;
    if (data) {
      const sha256 = createHash("sha256").update(data).digest("hex");
      const same = and(eq(companyLogos.organizationId, organizationId), eq(companyLogos.sha256, sha256));
      await tx.insert(companyLogos).values({ organizationId, sha256, data }).onConflictDoNothing();
      const [logo] = await tx.select({ id: companyLogos.id }).from(companyLogos).where(same);
      logoId = logo!.id;
    }
    if (logoId === before.logoId) return logoId;
    await tx.update(organizations).set({ logoId }).where(eq(organizations.id, organizationId));
    await record(tx, {
      organizationId, actorId: userId, action: "settings.updated", entity: "organization", entityId: organizationId, changes: [{ field: "logo" }],
    });
    return logoId;
  });
}

/** The workspace's current logo, as PNG. */
export async function currentLogo(db: Db, organizationId: string): Promise<Buffer | null> {
  const [row] = await db
    .select({ data: companyLogos.data })
    .from(organizations)
    .innerJoin(companyLogos, eq(companyLogos.id, organizations.logoId))
    .where(eq(organizations.id, organizationId));
  return row?.data ?? null;
}

/** The logo to print on a version: the one frozen at issue, or the current one before that. */
export async function versionLogo(db: Db, organizationId: string, quoteId: string, version: { version: number; status: string }) {
  if (version.status !== "issued") return currentLogo(db, organizationId);
  const [row] = await db
    .select({ data: companyLogos.data })
    .from(quoteVersions)
    .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
    .innerJoin(companyLogos, eq(companyLogos.id, quoteVersions.logoId))
    .where(and(eq(quotes.organizationId, organizationId), eq(quotes.id, quoteId), eq(quoteVersions.version, version.version)));
  return row?.data ?? null;
}
