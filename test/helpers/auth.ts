import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from "jose";
import { createTokenVerifier } from "../../src/auth/verify.js";

/** Signs tokens shaped like Supabase's, with a throwaway key the test verifier trusts. */
const SUPABASE_URL = "https://project.supabase.co";
const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "ES256", use: "sig" };

export const testVerifier = createTokenVerifier(SUPABASE_URL, createLocalJWKSet({ keys: [jwk] }));

export function signToken(claims: JWTPayload, key: CryptoKey = privateKey, expires: string | number = "1h") {
  return new SignJWT({
    iss: `${SUPABASE_URL}/auth/v1`,
    aud: "authenticated",
    role: "authenticated",
    email: "user@example.com",
    ...claims,
  })
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key);
}
