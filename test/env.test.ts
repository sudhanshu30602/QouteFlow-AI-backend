import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.js";

const valid = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  GEMINI_API_KEY: "test-key",
  SUPABASE_URL: "https://project.supabase.co",
};

describe("loadEnv", () => {
  it("applies defaults", () => {
    const env = loadEnv(valid);
    expect(env.PORT).toBe(4000);
    expect(env.CORS_ORIGINS).toEqual(["http://localhost:3000"]);
  });

  it("strips backticks and whitespace around values", () => {
    const env = loadEnv({ ...valid, GEMINI_API_KEY: " `abc` " });
    expect(env.GEMINI_API_KEY).toBe("abc");
  });

  it("fails fast with a readable message", () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it("needs both email settings or neither; empty means not set", () => {
    expect(loadEnv({ ...valid, RESEND_API_KEY: "", EMAIL_FROM: "" }).RESEND_API_KEY).toBeUndefined();
    expect(loadEnv({ ...valid, RESEND_API_KEY: "re_x", EMAIL_FROM: "a@b.example" }).EMAIL_FROM).toBe("a@b.example");
    expect(() => loadEnv({ ...valid, RESEND_API_KEY: "re_x" })).toThrow(/EMAIL_FROM/);
    expect(() => loadEnv({ ...valid, EMAIL_FROM: "a@b.example" })).toThrow(/together/);
  });
});
