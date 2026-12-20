import { z } from "zod";
import { PERMISSIONS, ROLES } from "../auth/permissions.js";

export const RoleEnum = z.enum(ROLES);
const PermissionEnum = z.enum(Object.keys(PERMISSIONS) as [keyof typeof PERMISSIONS, ...(keyof typeof PERMISSIONS)[]]);

export const Membership = z.object({
  role: RoleEnum,
  permissions: z.array(PermissionEnum).describe("What this role may do; for showing or hiding controls"),
  deactivated: z.boolean().describe("true = access turned off; every workspace request is refused"),
  organization: z.object({ id: z.uuid(), name: z.string() }),
});

export const Invitation = z.object({
  id: z.uuid(),
  email: z.string(),
  role: RoleEnum,
  createdAt: z.string(),
});

export const PendingInvitation = z.object({
  id: z.uuid(),
  role: RoleEnum,
  organization: z.object({ id: z.uuid(), name: z.string() }),
});

export const Me = z.object({
  id: z.uuid(),
  email: z.string().nullable(),
  membership: Membership.nullable().describe("null until the user creates or joins an organization"),
  invitations: z.array(PendingInvitation).describe("Open invitations for this email; only while not in an organization"),
});

export const CreateOrganizationBody = z.object({
  name: z.string().trim().min(1, "Name is empty").max(120),
});

export const Member = z.object({
  userId: z.uuid(),
  email: z.string().nullable(),
  role: RoleEnum,
  deactivated: z.boolean(),
  isYou: z.boolean(),
  joinedAt: z.string(),
});

export const Team = z.object({ members: z.array(Member), invitations: z.array(Invitation) });

export const InviteBody = z.object({
  email: z.string().trim().toLowerCase().max(200).pipe(z.email("Email is not valid")),
  role: RoleEnum,
});
export const MemberParams = z.object({ userId: z.uuid() });
export const InvitationParams = z.object({ id: z.uuid() });
export const UpdateMemberBody = z
  .object({ role: RoleEnum.optional(), deactivated: z.boolean().optional() })
  .refine((b) => b.role !== undefined || b.deactivated !== undefined, "Nothing to change");

export type MembershipDto = z.infer<typeof Membership>;
export type TeamDto = z.infer<typeof Team>;
