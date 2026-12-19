export const ROLES = ["STAFF", "DOCTOR", "ADMIN"] as const;

export type Role = (typeof ROLES)[number];

/** Where each role lands after sign-in. Administrators may also open the Staff and Doctor workspaces. */
export const ROLE_HOME: Record<Role, string> = {
  STAFF: "/staff",
  DOCTOR: "/doctor",
  ADMIN: "/admin",
};

export const ROLE_LABEL: Record<Role, string> = {
  STAFF: "Staff",
  DOCTOR: "Radiologist",
  ADMIN: "Admin",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  /** Printed under the signature, e.g. "Consultant Radiologist". */
  medicalTitle: string | null;
  /** The user's own signature / stamp image URL, or null when none is uploaded. */
  signatureUrl: string | null;
}
