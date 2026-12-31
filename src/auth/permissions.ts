/**
 * What each role may do. The backend checks these on every write; the web app only uses them
 * to hide controls. One role per member (see the product spec, section 2).
 */
export const ROLES = ["owner", "admin", "sales_manager", "sales_rep", "procurement", "approver", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = {
  /** Invite people, change roles, turn access off. */
  manageTeam: ["owner", "admin"],
  /** Currency, tax, discount limit, approval threshold, seller details. */
  manageSettings: ["owner", "admin"],
  /** Add RFQs, review and confirm them. */
  editRfqs: ["owner", "admin", "sales_manager", "sales_rep"],
  /** Give any RFQ to any teammate. Others who can edit RFQs may only take unassigned ones or release their own. */
  assignRfqs: ["owner", "admin", "sales_manager"],
  /** Add, edit, archive and restore customers. */
  editCustomers: ["owner", "admin", "sales_manager", "sales_rep"],
  /** Add and edit products, import the catalogue. */
  editCatalogue: ["owner", "admin", "sales_manager", "procurement"],
  /** Run matching and choose products for RFQ items. */
  matchProducts: ["owner", "admin", "sales_manager", "sales_rep", "procurement"],
  /** Create, edit, submit and issue quotes. */
  editQuotes: ["owner", "admin", "sales_manager", "sales_rep"],
  /** Approve, reject or ask for changes on quotes waiting for approval. */
  approveQuotes: ["owner", "admin", "sales_manager", "approver"],
  /**
   * See product costs, margins and the minimum margin. Everyone with editCatalogue or manageSettings
   * needs it too: those forms show the cost and the minimum margin.
   */
  viewCosts: ["owner", "admin", "sales_manager", "procurement", "approver"],
  /** See the whole workspace's activity, including team and settings changes. An RFQ's own history is open to all members. */
  viewActivity: ["owner", "admin"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission) => (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const permissionsOf = (role: Role) => (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(role, p));

export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

const ACTIONS: Record<Permission, string> = {
  manageTeam: "manage the team",
  manageSettings: "change workspace settings",
  editRfqs: "add or change RFQs",
  assignRfqs: "assign RFQs to other people",
  editCustomers: "add or change customers",
  editCatalogue: "change the product catalogue",
  matchProducts: "choose products for RFQ items",
  editQuotes: "create or change quotes",
  approveQuotes: "decide on approvals",
  viewCosts: "see costs and margins",
  viewActivity: "see the workspace activity",
};

export function assertCan(role: Role, permission: Permission) {
  if (!can(role, permission)) throw new ForbiddenError(`Your role can't ${ACTIONS[permission]}`);
}
