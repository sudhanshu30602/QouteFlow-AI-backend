import { describe, expect, it } from "vitest";
import { createTestApp } from "./helpers/app.js";

describe("GET /health", () => {
  it("returns ok", async () => {
    const t = await createTestApp();
    const res = await t.app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    await t.close();
  });
});
