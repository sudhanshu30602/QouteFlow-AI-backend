import { z } from "zod";

export const Membership = z.object({
  role: z.enum(["owner", "member"]),
  organization: z.object({ id: z.uuid(), name: z.string() }),
});

export const Me = z.object({
  id: z.uuid(),
  email: z.string().nullable(),
  membership: Membership.nullable().describe("null until the user creates an organization"),
});

export const CreateOrganizationBody = z.object({
  name: z.string().trim().min(1, "Name is empty").max(120),
});

export type MembershipDto = z.infer<typeof Membership>;
