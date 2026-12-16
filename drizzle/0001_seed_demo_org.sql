-- Demo organization used until real auth + organization membership (B6).
-- Fixed id so the API and tests can refer to it; matches DEMO_ORG_ID in src/db/client.ts.
INSERT INTO "organizations" ("id", "name")
VALUES ('00000000-0000-4000-8000-000000000001', 'Demo Organization')
ON CONFLICT ("id") DO NOTHING;
