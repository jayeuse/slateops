export type Person = {
  id: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  departments: string[];
  primary: string;
  departmentIds?: string[];
  primaryDepartmentId?: string;
  title: string;
  activity: string[];
  accessStatus?: "active" | "pending" | "disabled" | "revoked" | "suspended";
  groupIds?: string[];
  expiresAt?: string;
};

export type Role = {
  id: string;
  /** Display name. Built-in roles show "Administrator" and "Member". */
  name: string;
  /** The built-in role this is, for logic that must not read display text. */
  system?: "admin" | "member";
  description?: string;
  builtin: boolean;
  grants: string[];
};
export const departments = [
  "Operations",
  "Customer service",
  "Finance",
  "Commercial",
];
export const permissions = [
  "Department · Operations",
  "Department · Customer service",
  "Department · Finance",
  "Department · Commercial",
  "Module · Service requests",
  "Module · Equipment",
  "Module · Customers",
  "Action · create",
  "Action · read",
  "Action · update",
  "Action · close",
  "Action · purge",
  "Board · Organization",
  "Board · Operations",
  "Field · Customer email",
  "Field · Cost",
];
