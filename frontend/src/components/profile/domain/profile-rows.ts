import { membershipRoleLabels, type AccessLevel } from "@/lib/auth-api";
import type { PersonProfile } from "../adapters/profile-api";

/** One label-left row of the Details panel. */
export type ProfileDetailRow =
  | { label: "Email"; value: string; href: string }
  | { label: "Phone"; value: string; href: string }
  | {
      label: "Phone";
      addLabel: "Add your phone";
      href: "/settings#identity";
    }
  | { label: "Role"; value: string }
  | { label: "Organization"; value: string }
  | { label: "Account created"; value: string };

/** One department row in the Departments panel. */
export type ProfileDepartmentRow = {
  id: string;
  name: string;
  /** Position in Sandbox order for the color mark; null if not in sidebar cache. */
  index: number | null;
  /** Only populated on your own profile; never shown for another person. */
  levelLabel: string | null;
  /** Whether the department is in the sidebar cache and links to its dashboard. */
  inSidebar: boolean;
};

/** Optional account, card, and sidebar metadata enriching the Profile view. */
export type ProfileExtra = {
  email?: string | null;
  organization?: string | null;
  accountCreated?: string | null;
  departmentMeta?: ReadonlyMap<string, { name: string; index: number }>;
  ownAccess?: readonly {
    department_id: string;
    module_id: string | null;
    level: AccessLevel;
  }[];
};

const levelRank: Record<AccessLevel, number> = {
  read: 1,
  write: 2,
  manage: 3,
};

const levelLabels: Record<AccessLevel, string> = {
  read: "Read",
  write: "Write",
  manage: "Manage",
};

function filled(value: string | null | undefined): string | null {
  return value?.trim() ? value : null;
}

function strongestDepartmentLevels(
  entries: NonNullable<ProfileExtra["ownAccess"]>,
): Map<string, AccessLevel> {
  const levels = new Map<string, AccessLevel>();
  for (const entry of entries) {
    const current = levels.get(entry.department_id);
    if (!current || levelRank[entry.level] > levelRank[current])
      levels.set(entry.department_id, entry.level);
  }
  return levels;
}

/**
 * Derive what the Profile view renders (N13, PD16, PD18, PD35, PD57). A guest's
 * public-only view (`profile.full === false`) shows only photo, name and job
 * title. On your own full profile, an empty job title, phone or bio becomes a
 * link to `/settings#identity`. Another person never shows empty fields, an
 * account created date, or a department level. An empty pane never renders.
 */
export function profileFacts(
  profile: PersonProfile,
  own = false,
  extra: ProfileExtra = {},
): {
  addJobTitle: boolean;
  bio: string | null;
  addBio: boolean;
  details: ProfileDetailRow[];
  departments: ProfileDepartmentRow[];
  groups: { id: string; name: string }[];
  orgTitle: "Departments you can open" | "Departments you share" | "Groups";
  showGroupsEmpty: boolean;
  hasDetailsPane: boolean;
  hasOrgPane: boolean;
} {
  if (!profile.full)
    return {
      addJobTitle: false,
      bio: null,
      addBio: false,
      details: [],
      departments: [],
      groups: [],
      orgTitle: own ? "Departments you can open" : "Departments you share",
      showGroupsEmpty: false,
      hasDetailsPane: false,
      hasOrgPane: false,
    };

  const details: ProfileDetailRow[] = [];
  const email = filled(extra.email);
  if (email) {
    const trimmed = email.trim();
    details.push({
      label: "Email",
      value: trimmed,
      href: `mailto:${trimmed}`,
    });
  }
  const phone = filled(profile.phone);
  if (phone) {
    details.push({
      label: "Phone",
      value: phone,
      href: `tel:${phone.replace(/[^\d+]/g, "")}`,
    });
  } else if (own) {
    details.push({
      label: "Phone",
      addLabel: "Add your phone",
      href: "/settings#identity",
    });
  }
  if (profile.role) {
    details.push({ label: "Role", value: membershipRoleLabels[profile.role] });
  }
  const organization = filled(extra.organization);
  if (organization) {
    details.push({ label: "Organization", value: organization.trim() });
  }
  const accountCreated = own ? filled(extra.accountCreated) : null;
  if (accountCreated) {
    details.push({ label: "Account created", value: accountCreated.trim() });
  }

  const levels =
    own && profile.role !== "admin" && extra.ownAccess
      ? strongestDepartmentLevels(extra.ownAccess)
      : null;

  const departments: ProfileDepartmentRow[] = profile.departments.map(
    (department) => {
      const meta = extra.departmentMeta?.get(department.id);
      const level = own
        ? profile.role === "admin"
          ? "manage"
          : (levels?.get(department.id) ?? null)
        : null;
      return {
        id: department.id,
        name: own && meta?.name ? meta.name : department.name,
        index: meta?.index ?? null,
        levelLabel: level ? levelLabels[level] : null,
        inSidebar: meta !== undefined,
      };
    },
  );

  const groups = profile.groups;
  const bio = filled(profile.bio);
  const orgTitle =
    departments.length > 0
      ? own
        ? "Departments you can open"
        : "Departments you share"
      : "Groups";

  return {
    addJobTitle: own && !filled(profile.jobTitle),
    bio,
    addBio: own && !bio,
    details,
    departments,
    groups,
    orgTitle,
    showGroupsEmpty: own && departments.length > 0 && groups.length === 0,
    hasDetailsPane: details.length > 0,
    hasOrgPane: departments.length > 0 || groups.length > 0,
  };
}
