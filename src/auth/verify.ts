import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

export interface AuthUser {
  id: string;
  email: string | null;
}

export type TokenVerifier = (token: string) => Promise<AuthUser>;

/** The token is missing, malformed, forged or expired: the caller must sign in again. */
export class UnauthorizedError extends Error {
  constructor(
    message = "Sign in required",
    public readonly code: "UNAUTHORIZED" | "TOKEN_EXPIRED" = "UNAUTHORIZED",
  ) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** Supabase's signing keys could not be loaded: our problem, not the caller's. */
export class AuthUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Could not load token signing keys", { cause });
    this.name = "AuthUnavailableError";
  }
}

const Claims = z.object({
  sub: z.uuid(),
  email: z.string().optional(),
  role: z.literal("authenticated"),
});

const BAD_TOKEN_ERRORS = [
  errors.JWTInvalid,
  errors.JWTClaimValidationFailed,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
];

/**
 * Verifies Supabase access tokens locally with the project's public keys, so no
 * shared secret is needed and no request goes to Supabase per API call (keys are
 * cached). `keys` is replaceable for tests.
 */
export function createTokenVerifier(supabaseUrl: string, keys?: JWTVerifyGetKey): TokenVerifier {
  const issuer = new URL("/auth/v1", supabaseUrl).href;
  const getKey = keys ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

  return async (token) => {
    let payload: unknown;
    try {
      ({ payload } = await jwtVerify(token, getKey, {
        issuer,
        audience: "authenticated",
        // Asymmetric only: never accept HS256 or "none".
        algorithms: ["ES256", "RS256"],
        requiredClaims: ["exp", "sub"],
      }));
    } catch (err) {
      if (err instanceof errors.JWTExpired) {
        throw new UnauthorizedError("Session expired, sign in again", "TOKEN_EXPIRED");
      }
      if (BAD_TOKEN_ERRORS.some((E) => err instanceof E)) throw new UnauthorizedError("Invalid access token");
      throw new AuthUnavailableError(err);
    }
    const claims = Claims.safeParse(payload);
    if (!claims.success) throw new UnauthorizedError("Invalid access token");
    return { id: claims.data.sub, email: claims.data.email ?? null };
  };
}
