import { randomUUID } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTokenVerifier } from "../src/auth/verify.js";
import { organizations } from "../src/db/schema.js";
import { createTestApp, DEMO_ORG_ID, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(() => t.close());

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const me = (headers: Record<string, string>) => t.rawApp.inject({ method: "GET", url: "/v1/me", headers });

describe("authentication", () => {
  it("protects every documented /v1 route", async () => {
    const spec = (await t.rawApp.inject({ method: "GET", url: "/docs/json" })).json();
    const routes = Object.entries<Record<string, unknown>>(spec.paths)
      .filter(([path]) => path.startsWith("/v1/"))
      .flatMap(([path, ops]) => Object.keys(ops).map((method) => ({ method, url: path.replace("{id}", randomUUID()) })));
    expect(routes.length).toBeGreaterThanOrEqual(5);
    for (const { method, url } of routes) {
      const res = await t.rawApp.inject({ method: method.toUpperCase() as "GET" | "POST", url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
    }
  });

  it("accepts a valid token", async () => {
    const res = await me(bearer(await signToken({ sub: TEST_USER_ID })));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: TEST_USER_ID,
      email: "user@example.com",
      membership: { role: "owner", organization: { id: DEMO_ORG_ID } },
    });
  });

  it("reports an expired session separately", async () => {
    const res = await me(bearer(await signToken({ sub: TEST_USER_ID }, undefined, Math.floor(Date.now() / 1000) - 60)));
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("TOKEN_EXPIRED");
  });

  it("rejects forged and wrong tokens", async () => {
    const sub = TEST_USER_ID;
    const hs256 = await new SignJWT({ sub, role: "authenticated" })
      .setProtectedHeader({ alg: "HS256", kid: "test" })
      .setIssuer("https://project.supabase.co/auth/v1")
      .setAudience("authenticated")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("x".repeat(32)));
    const bad = {
      garbage: "not-a-jwt",
      "other key": await signToken({ sub }, (await generateKeyPair("ES256")).privateKey),
      HS256: hs256,
      "other project": await signToken({ sub, iss: "https://other.supabase.co/auth/v1" }),
      "wrong audience": await signToken({ sub, aud: "anon" }),
      "wrong role": await signToken({ sub, role: "anon" }),
      "no user id": await signToken({}),
    };
    for (const [name, token] of Object.entries(bad)) {
      const res = await me(bearer(token));
      expect(res.statusCode, name).toBe(401);
    }
    expect((await me({ authorization: `Basic ${await signToken({ sub })}` })).statusCode).toBe(401);
  });

  it("does not blame the caller when signing keys can't be loaded", async () => {
    const verify = createTokenVerifier("http://127.0.0.1:1");
    await expect(verify(await signToken({ sub: TEST_USER_ID }))).rejects.toMatchObject({
      name: "AuthUnavailableError",
    });
  });
});

describe("organizations", () => {
  const create = (headers: Record<string, string>, name: unknown) =>
    t.rawApp.inject({ method: "POST", url: "/v1/organizations", headers, payload: { name } });

  it("takes a new user from sign-in to their own isolated workspace", async () => {
    const headers = bearer(await signToken({ sub: randomUUID() }));
    expect((await me(headers)).json().membership).toBeNull();

    const blocked = await t.rawApp.inject({ method: "GET", url: "/v1/rfqs", headers });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("NO_ORGANIZATION");

    // Someone else's RFQ, which must stay invisible.
    const foreign = (
      await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "demo rfq" } })
    ).json();

    const created = await create(headers, "  Acme Supplies ");
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ role: "owner", organization: { name: "Acme Supplies" } });

    const list = () => t.rawApp.inject({ method: "GET", url: "/v1/rfqs", headers });
    expect((await list()).json().items).toEqual([]);
    expect((await t.rawApp.inject({ method: "GET", url: `/v1/rfqs/${foreign.id}`, headers })).statusCode).toBe(404);

    const own = (
      await t.rawApp.inject({ method: "POST", url: "/v1/rfqs/extract", headers, payload: { text: "my rfq" } })
    ).json();
    expect((await list()).json().items.map((r: { id: string }) => r.id)).toEqual([own.id]);
  });

  it("allows one organization per user, even for simultaneous requests", async () => {
    const headers = bearer(await signToken({ sub: randomUUID() }));
    const results = await Promise.all([create(headers, "One"), create(headers, "Two")]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    // Demo org + one new one: the losing request left nothing behind.
    expect(await t.db.select().from(organizations)).toHaveLength(2);
  });

  it("rejects an empty name", async () => {
    expect((await create(bearer(await signToken({ sub: randomUUID() })), "  ")).statusCode).toBe(400);
  });
});
