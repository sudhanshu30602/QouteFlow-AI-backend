import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memberships } from "../src/db/schema.js";
import type { TeamDto } from "../src/organizations/schemas.js";
import { createTestApp, DEMO_ORG_ID, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(() => t.close());

const NEW = "44444444-4444-4444-8444-444444444444";
const ADMIN = "55555555-5555-4555-8555-555555555555";
const VIEWER = "66666666-6666-4666-8666-666666666666";
const headers = async (sub: string, email = `${sub.slice(0, 4)}@acme.example`) => ({
  authorization: `Bearer ${await signToken({ sub, email })}`,
});
const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, sub?: string) =>
  t.app.inject({ method, url, payload, headers: sub ? await headers(sub) : {} });

describe("team", () => {
  it("invites by email; the person joins with that role by signing in with that email", async () => {
    const team: TeamDto = (await call("POST", "/v1/team/invitations", { email: " New.Person@Acme.example ", role: "sales_rep" })).json();
    expect(team.invitations).toMatchObject([{ email: "new.person@acme.example", role: "sales_rep" }]);
    expect((await call("POST", "/v1/team/invitations", { email: "new.person@acme.example", role: "viewer" })).json().error.code).toBe("ALREADY_INVITED");

    // Someone else can't see or use it.
    const stranger = await t.app.inject({ method: "GET", url: "/v1/me", headers: await headers(NEW, "other@x.example") });
    expect(stranger.json().invitations).toEqual([]);
    const id = team.invitations[0]!.id;
    const steal = await t.app.inject({ method: "POST", url: `/v1/invitations/${id}/accept`, headers: await headers(NEW, "other@x.example") });
    expect(steal.statusCode).toBe(404);

    const auth = await headers(NEW, "new.person@acme.example");
    const me = (await t.app.inject({ method: "GET", url: "/v1/me", headers: auth })).json();
    expect(me.invitations).toMatchObject([{ id, role: "sales_rep", organization: { id: DEMO_ORG_ID } }]);
    const joined = await t.app.inject({ method: "POST", url: `/v1/invitations/${id}/accept`, headers: auth });
    expect(joined.json()).toMatchObject({ role: "sales_rep", permissions: expect.arrayContaining(["editQuotes"]) });
    expect(joined.json().permissions).not.toContain("manageTeam");

    const after: TeamDto = (await call("GET", "/v1/team")).json();
    expect(after.invitations).toEqual([]);
    expect(after.members.map((m) => [m.email, m.role])).toEqual([
      ["user@example.com", "owner"], // the owner's email is filled in from their token
      ["new.person@acme.example", "sales_rep"],
    ]);
  });

  it("enforces roles on the backend", async () => {
    await t.db.insert(memberships).values([
      { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer" },
      { userId: ADMIN, organizationId: DEMO_ORG_ID, role: "admin" },
    ]);
    // A viewer can read but not write.
    expect((await call("GET", "/v1/rfqs", undefined, VIEWER)).statusCode).toBe(200);
    const write = await call("POST", "/v1/rfqs/extract", { text: "rfq" }, VIEWER);
    expect(write.statusCode).toBe(403);
    expect(write.json().error).toMatchObject({ code: "FORBIDDEN", message: "Your role can't add or change RFQs" });
    expect((await call("POST", "/v1/team/invitations", { email: "a@b.example", role: "viewer" }, VIEWER)).statusCode).toBe(403);

    // An admin manages the team but can't hand out or touch the owner role.
    expect((await call("POST", "/v1/team/invitations", { email: "a@b.example", role: "approver" }, ADMIN)).statusCode).toBe(201);
    expect((await call("POST", "/v1/team/invitations", { email: "c@b.example", role: "owner" }, ADMIN)).statusCode).toBe(403);
    expect((await call("PUT", `/v1/team/members/${TEST_USER_ID}`, { deactivated: true }, ADMIN)).statusCode).toBe(403);
    expect((await call("PUT", `/v1/team/members/${VIEWER}`, { role: "sales_manager" }, ADMIN)).json().members[1].role).toBe("sales_manager");
  });

  it("turning access off blocks every request; the workspace keeps an active owner", async () => {
    await t.db.insert(memberships).values({ userId: ADMIN, organizationId: DEMO_ORG_ID, role: "admin" });
    expect((await call("PUT", `/v1/team/members/${TEST_USER_ID}`, { role: "admin" })).json().error.code).toBe("SELF_CHANGE");

    await call("PUT", `/v1/team/members/${ADMIN}`, { deactivated: true });
    const blocked = await call("GET", "/v1/rfqs", undefined, ADMIN);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("ACCESS_TURNED_OFF");
    const me = (await t.app.inject({ method: "GET", url: "/v1/me", headers: await headers(ADMIN) })).json();
    expect(me.membership).toMatchObject({ deactivated: true, permissions: [] });

    await call("PUT", `/v1/team/members/${ADMIN}`, { deactivated: false, role: "owner" });
    expect((await call("GET", "/v1/rfqs", undefined, ADMIN)).statusCode).toBe(200);
    // Now two owners: one may demote the other, but not the last one.
    expect((await call("PUT", `/v1/team/members/${TEST_USER_ID}`, { role: "viewer" }, ADMIN)).statusCode).toBe(200);
    expect((await call("PUT", `/v1/team/members/${ADMIN}`, { role: "viewer" }, ADMIN)).json().error.code).toBe("SELF_CHANGE");
  });

  it("an owner can't remove themselves, so an active owner always remains", async () => {
    // The only way to lose an owner is another owner acting on them, and the actor stays an active owner.
    for (const change of [{ role: "admin" }, { deactivated: true }]) {
      expect((await call("PUT", `/v1/team/members/${TEST_USER_ID}`, change)).json().error.code).toBe("SELF_CHANGE");
    }
    expect((await call("PUT", "/v1/team/members/77777777-7777-4777-8777-777777777777", { role: "viewer" })).statusCode).toBe(404);
  });
});
