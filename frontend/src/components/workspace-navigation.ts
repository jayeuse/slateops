import type { AuthMe } from "@/lib/auth-api";
import {
  allBoardsHref,
  boardsPlace,
  companyBoardHref,
} from "@/components/boards-navigation-model";

export type WorkspaceNavigationItem = {
  id: string;
  label: string;
  href: string;
};

export type WorkspaceNavigationGroup = {
  id: string;
  label: string;
  description?: string;
  href: string;
  items: readonly WorkspaceNavigationItem[];
};

type WorkspaceNavigationDefinition = {
  id: string;
  label: string;
  description?: string;
  pathname: string;
  queryKey: "section" | "view";
  defaultItem: string;
  items: readonly { id: string; label: string }[];
};

const workspaceNavigationDefinitions = [
  {
    id: "sandbox",
    label: "Sandbox",
    description: "Design departments and records",
    pathname: "/sandbox",
    queryKey: "section",
    defaultItem: "build",
    items: [
      { id: "build", label: "Build" },
      { id: "history", label: "History" },
    ],
  },
  {
    id: "boards",
    label: "Boards",
    description: "Team pages and events",
    pathname: "/boards",
    queryKey: "section",
    // The static rows; the project boards join them from the board list
    // (boards-navigation-model.ts, BR2).
    defaultItem: "company",
    items: [
      { id: "company", label: "Company" },
      { id: "all", label: "All boards" },
    ],
  },
  {
    id: "access",
    label: "Access",
    description: "Who can see and change what",
    pathname: "/access",
    queryKey: "view",
    defaultItem: "overview",
    items: [
      { id: "overview", label: "Overview" },
      { id: "people", label: "People" },
      { id: "groups", label: "Groups" },
      { id: "invite-links", label: "Invite links" },
      { id: "security", label: "Security" },
    ],
  },
  {
    id: "openview",
    label: "OpenView",
    description: "Browse records and reports",
    pathname: "/openview",
    queryKey: "section",
    defaultItem: "views",
    items: [
      { id: "views", label: "Views" },
      { id: "reports", label: "Reports" },
    ],
  },
  {
    id: "manage",
    label: "Manage",
    description: "Organization settings, system health, and audit",
    pathname: "/manage",
    queryKey: "view",
    defaultItem: "organization",
    items: [
      { id: "organization", label: "Organization" },
      // Every role sees System health, so it holds the same place for all.
      { id: "health", label: "System health" },
      // Email setup steps, for administrators only (DEC-0042).
      { id: "email", label: "Email" },
      { id: "backup", label: "Backup" },
      { id: "audit", label: "Audit" },
      { id: "jobs", label: "Jobs" },
      { id: "updates", label: "Updates & licensing" },
    ],
  },
  {
    id: "platform",
    label: "Platform",
    // The administrator's Files group in the Tools (DR-7.2).
    description: "Department documents, and import and export",
    pathname: "/platform",
    queryKey: "section",
    defaultItem: "search",
    items: [
      { id: "search", label: "Search" },
      { id: "files", label: "Files" },
      { id: "notifications", label: "Notifications" },
      { id: "import-export", label: "Import & export" },
    ],
  },
] as const satisfies readonly WorkspaceNavigationDefinition[];

// Match the identifier boundary used by OpenView before its record link
// overrides the requested section.
const openViewRecordIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const sandboxLegacySections: Readonly<Record<string, string>> = {
  designer: "build",
  trigger: "build",
  triggers: "build",
  simulation: "build",
  preview: "build",
  test: "build",
  versions: "history",
};

/**
 * Which Access entries the signed-in person sees (schema redesign D13).
 * Administrators see every entry. A member with `manage` on any department
 * or module sees only Groups, where they change the members of the groups
 * they manage. Everyone else, and an identity that is still loading or
 * failed to load, sees no Access entry. Only "all" (an administrator) also
 * sees the Sandbox. The backend enforces every rule; this only hides
 * controls that would be refused.
 */
export type AccessNavigation = "all" | "groups" | "none";

export function accessNavigationFor(
  identity: Pick<AuthMe, "role" | "access"> | undefined,
): AccessNavigation {
  if (!identity) return "none";
  if (identity.role === "admin") return "all";
  if (
    identity.role === "member" &&
    identity.access.some((entry) => entry.level === "manage")
  )
    return "groups";
  return "none";
}

/**
 * Whether the signed-in person sees Manage's Backup and Updates & licensing.
 * Their APIs require an administrator of the bound organization who also owns
 * the installation (`require_fresh_exact_admin`, then
 * `require_platform_operator`). A loading or failed identity sees neither.
 * In the cloud these sections belong to the server admin, never an
 * organization customer.
 */
export function installationOwnerFor(
  identity: Pick<AuthMe, "role" | "operator"> | undefined,
): boolean {
  return identity?.role === "admin" && identity.operator;
}

/** Manage sections that belong to the server admin in the cloud (R18). */
export function cloudHiddenManageItem(id: string): boolean {
  return id === "email" || id === "backup" || id === "updates";
}

/** An address of one of those sections: `view=` with any name it answers to. */
export function cloudHiddenManageView(
  view: string | null | undefined,
): boolean {
  const name = view?.toLowerCase();
  return (
    name !== undefined &&
    (cloudHiddenManageItem(name) ||
      name === "licensing" ||
      name === "updates & licensing")
  );
}

/**
 * The departments whose audit a person may read when Audit is scoped (MD12).
 * The audit list admits an administrator for the whole organization (null),
 * and anyone else only with a `department_id` whose department level is
 * manage (`audit/router.py`). A guest is capped at read and a module-only
 * manager has no department level, so both get none.
 */
export function auditDepartmentsFor(
  identity: Pick<AuthMe, "role" | "access"> | undefined,
): string[] | null {
  if (identity?.role === "admin") return null;
  if (identity?.role !== "member") return [];
  return [
    ...new Set(
      identity.access
        .filter((entry) => entry.moduleId === null && entry.level === "manage")
        .map((entry) => entry.departmentId),
    ),
  ];
}

/**
 * Which Manage sections a person sees (MD3, docs/specs/manage-relayout.md):
 * Organization and System health for everyone; Email for an administrator
 * (DEC-0042); Audit for an administrator (`require_admin`) and
 * a department manager (MD12, the page sends `department_id`); Jobs for a
 * verified administrator; Backup and Updates for the installation owner,
 * whose System health also holds the live figures (LU-C1).
 */
function visibleManageItem(
  id: string,
  access: AccessNavigation,
  jobsAdmitted: boolean,
  installationOwner: boolean,
  auditManager: boolean,
  cloud: boolean,
): boolean {
  if (cloud && cloudHiddenManageItem(id)) return false;
  if (id === "email") return access === "all";
  if (id === "audit") return access === "all" || auditManager;
  if (id === "jobs") return jobsAdmitted;
  if (id === "backup" || id === "updates") return installationOwner;
  return true;
}

function visibleItems(
  definition: WorkspaceNavigationDefinition,
  access: AccessNavigation,
  jobsAdmitted: boolean,
  installationOwner: boolean,
  auditManager: boolean,
  cloud: boolean,
): readonly { id: string; label: string }[] {
  const items = definition.items;
  // Module pages, dashboards and reports live under the departments (DA5,
  // BD1, DC9), so the sidebar has no OpenView item. Its definition stays for
  // the navigation keys and the help guide of /openview.
  if (definition.id === "openview") return [];
  // Every Sandbox API requires an administrator (`require_admin`).
  if (definition.id === "sandbox") return access === "all" ? items : [];
  if (definition.id === "manage")
    return items.filter((item) =>
      visibleManageItem(
        item.id,
        access,
        jobsAdmitted,
        installationOwner,
        auditManager,
        cloud,
      ),
    );
  if (definition.id !== "access") return items;
  if (access === "all")
    return cloud ? items : items.filter((item) => item.id !== "invite-links");
  if (access === "groups") return items.filter((item) => item.id === "groups");
  return [];
}

function href(pathname: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function sectionFor(
  definition: WorkspaceNavigationDefinition,
  params: URLSearchParams,
  hash = "",
  access: AccessNavigation = "all",
  cloud = false,
): string {
  if (definition.id === "access" && access === "groups") return "groups";
  // A Boards place is a board (Company, a department's, a project's) or All
  // boards; only Company and All boards are static rows.
  if (definition.id === "boards")
    return boardsPlace(definition.pathname, params)?.kind ?? "company";
  const requested = params.get(definition.queryKey);
  const normalizedRequested =
    definition.id === "sandbox" && requested
      ? (sandboxLegacySections[requested.toLowerCase()] ??
        requested.toLowerCase())
      : requested;
  if (definition.id === "manage" && cloud && cloudHiddenManageView(requested))
    return definition.defaultItem;
  if (definition.id === "access" && !cloud && requested === "invite-links")
    return definition.defaultItem;
  if (definition.id === "manage" && requested?.toLowerCase() === "backup")
    return "backup";
  if (definition.id === "manage" && requested?.toLowerCase() === "licensing")
    return "updates";
  if (
    definition.id === "openview" &&
    openViewRecordIdPattern.test(params.get("record") ?? "")
  )
    return "views";
  const matched = definition.items.find(
    (item) => item.id === normalizedRequested,
  );
  if (matched) return matched.id;
  if (definition.id === "access" && params.has("user")) return "people";
  if (requested !== null) return definition.defaultItem;
  if (definition.id === "sandbox" && params.has("rule")) return "build";
  if (definition.id === "platform") {
    if (hash === "#account") return "account";
    if (hash === "#notifications") return "notifications";
  }
  return definition.defaultItem;
}

function paramsFor(
  definition: WorkspaceNavigationDefinition,
  itemId: string,
  pathname: string,
  searchParams: URLSearchParams,
): URLSearchParams {
  const params = new URLSearchParams();
  params.set(definition.queryKey, itemId);

  if (pathname === definition.pathname) {
    if (definition.id === "sandbox") {
      for (const [key, value] of searchParams) {
        if (key !== "section") params.append(key, value);
      }
    }
    if (definition.id === "platform") {
      const department = searchParams.get("department");
      if (department) params.set("department", department);
    }
    if (definition.id === "access") {
      if (itemId === "people") {
        const user = searchParams.get("user");
        if (user) params.set("user", user);
      }
    }
  }

  return params;
}

export function getWorkspaceNavigation(
  pathname: string,
  searchParams: URLSearchParams,
  access: AccessNavigation,
  jobsAdmitted = false,
  installationOwner = false,
  auditManager = false,
  cloud = false,
): readonly WorkspaceNavigationGroup[] {
  return workspaceNavigationDefinitions.flatMap((definition) => {
    const items = visibleItems(
      definition,
      access,
      jobsAdmitted,
      installationOwner,
      auditManager,
      cloud,
    ).map((item) => ({
      ...item,
      href:
        definition.id === "boards"
          ? item.id === "all"
            ? allBoardsHref
            : companyBoardHref
          : href(
              definition.pathname,
              paramsFor(definition, item.id, pathname, searchParams),
            ),
    }));
    if (items.length === 0) return [];
    // The workspace link opens its default section, or the first section
    // this person sees when the default is hidden.
    const defaultItem =
      items.find((item) => item.id === definition.defaultItem) ?? items[0];
    return [
      {
        id: definition.id,
        label: definition.label,
        description: definition.description,
        href: defaultItem?.href ?? definition.pathname,
        items,
      },
    ];
  });
}

/**
 * One entry of the sidebar's Tools (docs/specs/ux-friction-pass.md, item 7):
 * a group with its header and rows, or a top-level row that opens one
 * section (`groupId` and `itemId` name it for the active state).
 */
export type WorkspaceTool =
  | { kind: "group"; group: WorkspaceNavigationGroup }
  | {
      kind: "row";
      id: string;
      groupId: string;
      itemId: string;
      label: string;
      description?: string;
      href: string;
    };

const filesDescription = "Department documents";
// Manage's sections that show as rows, each with its one-line description.
const flatManageDescriptions: Readonly<Record<string, string>> = {
  organization: "Name, region, and look",
  health: "Whether everything is working",
};

/**
 * The sidebar's Tools for the groups this person sees (DR-7.1 to DR-7.5).
 * There is no Platform group: Search is the header's, Notifications the
 * bell's, and their addresses keep working. Files is one row, and an
 * administrator, the only person the server admits to import and export,
 * gets a Files group with Import & export after Manage. Manage shows as its
 * Organization and System health rows when they are all of Manage this
 * person sees.
 */
export function getWorkspaceTools(
  groups: readonly WorkspaceNavigationGroup[],
  access: AccessNavigation,
): WorkspaceTool[] {
  const tools: WorkspaceTool[] = [];
  let filesRow: WorkspaceTool | null = null;
  for (const group of groups) {
    if (group.id === "platform") {
      const items = group.items.filter(
        (item) =>
          item.id === "files" ||
          (item.id === "import-export" && access === "all"),
      );
      const files = items.find((item) => item.id === "files");
      if (!files) continue;
      if (items.length > 1)
        tools.push({
          kind: "group",
          group: {
            ...group,
            label: "Files",
            href: files.href,
            items,
          },
        });
      else
        filesRow = {
          kind: "row",
          id: "files",
          groupId: group.id,
          itemId: files.id,
          label: files.label,
          description: filesDescription,
          href: files.href,
        };
      continue;
    }
    if (
      group.id === "manage" &&
      group.items.every((item) =>
        Object.hasOwn(flatManageDescriptions, item.id),
      )
    ) {
      for (const item of group.items)
        tools.push({
          kind: "row",
          id: item.id,
          groupId: group.id,
          itemId: item.id,
          label: item.label,
          description: flatManageDescriptions[item.id],
          href: item.href,
        });
      continue;
    }
    tools.push({ kind: "group", group });
  }
  if (!filesRow) return tools;
  // A Files row sits before Manage, the daily tools first.
  const manageAt = tools.findIndex((tool) =>
    tool.kind === "group"
      ? tool.group.id === "manage"
      : tool.groupId === "manage",
  );
  tools.splice(manageAt === -1 ? tools.length : manageAt, 0, filesRow);
  return tools;
}

export type WorkspaceLocation = {
  /** The workspace crumb; null where the page names only itself. */
  workspace: { label: string; href: string } | null;
  section: string;
};

/** The workspace and open section a URL shows, for the breadcrumb. */
export function getWorkspaceLocation(
  pathname: string,
  searchParams: URLSearchParams,
  hash: string,
  access: AccessNavigation,
  cloud = false,
): WorkspaceLocation | null {
  const definition = workspaceNavigationDefinitions.find(
    (candidate) => candidate.pathname === pathname,
  );
  if (!definition) return null;
  // My sheets is no OpenView section in the sidebar: its crumb names itself.
  if (isMySheetsPage(pathname, searchParams))
    return { workspace: null, section: "My sheets" };
  const sectionId = sectionFor(definition, searchParams, hash, access, cloud);
  // The sidebar has no Platform group (DR-7.7): its pages read "Files",
  // "Files › Import & export", "Search" and "Notifications", for every level,
  // as a link to a section the person cannot open lands on its refusal.
  if (definition.id === "platform") {
    const item = definition.items.find((entry) => entry.id === sectionId);
    if (!item) return null;
    return {
      workspace:
        item.id === "import-export"
          ? {
              label: "Files",
              href: href(
                definition.pathname,
                paramsFor(definition, "files", pathname, searchParams),
              ),
            }
          : null,
      section: item.label,
    };
  }
  // A current URL's breadcrumb names its section; it does not admit a menu or
  // read. Manage names every section, since a link to one this person cannot
  // open lands on a notice with that section's title.
  const group = getWorkspaceNavigation(
    pathname,
    searchParams,
    access,
    definition.id === "manage",
    definition.id === "manage",
    false,
    cloud,
  ).find((candidate) => candidate.id === definition.id);
  const section =
    definition.id === "manage"
      ? definition.items.find((item) => item.id === sectionId)
      : group?.items.find((item) => item.id === sectionId);
  if (!group || !section) return null;
  return {
    workspace: { label: group.label, href: group.href },
    section: section.label,
  };
}

export function isWorkspaceNavigationItemActive(
  groupId: string,
  itemId: string,
  pathname: string,
  searchParams: URLSearchParams,
  hash = "",
  cloud = false,
): boolean {
  const definition = workspaceNavigationDefinitions.find(
    (entry) => entry.id === groupId,
  );
  const item = definition?.items.find((entry) => entry.id === itemId);
  return Boolean(
    definition &&
    item &&
    pathname === definition.pathname &&
    sectionFor(definition, searchParams, hash, "all", cloud) === item.id,
  );
}

export function isWorkspaceNavigationGroupActive(
  group: WorkspaceNavigationGroup,
  pathname: string,
): boolean {
  return group.href.split("?")[0] === pathname;
}

/** OpenComms, Profile, Account settings and Preferences sit outside the sidebar groups. */
const COMMS_NAVIGATION_KEY = "comms";
const PROFILE_NAVIGATION_KEY = "profile";
const SETTINGS_NAVIGATION_KEY = "account-settings";
const PREFERENCES_NAVIGATION_KEY = "preferences";
/** My sheets sits in the sidebar foot for every account (docs/specs/sheets.md P4). */
const MY_SHEETS_NAVIGATION_KEY = "my-sheets";

/** Whether a URL shows one sheet's own page (`/openview?sheet=<id>`). */
export function isSheetPage(
  pathname: string,
  searchParams: URLSearchParams,
): boolean {
  return pathname === "/openview" && searchParams.has("sheet");
}

/** Whether a URL shows My sheets, OpenView's sheets section. */
export function isMySheetsPage(
  pathname: string,
  searchParams: URLSearchParams,
): boolean {
  return pathname === "/openview" && searchParams.get("section") === "sheets";
}

/** The navigation key of the place a URL shows, or null outside the sidebar. */
export function currentNavigationKey(
  pathname: string,
  searchParams: URLSearchParams,
  hash = "",
  cloud = false,
): string | null {
  if (pathname === "/comms" || pathname.startsWith("/comms/"))
    return COMMS_NAVIGATION_KEY;
  if (pathname === "/profile") return PROFILE_NAVIGATION_KEY;
  if (isMySheetsPage(pathname, searchParams)) return MY_SHEETS_NAVIGATION_KEY;
  // A sheet's own page (docs/specs/sheets.md P3); "openview" keeps its guide.
  if (isSheetPage(pathname, searchParams)) return "openview:sheet";
  if (pathname === "/preferences" || pathname === "/settings/appearance")
    return PREFERENCES_NAVIGATION_KEY;
  if (pathname === "/settings") return SETTINGS_NAVIGATION_KEY;
  const definition = workspaceNavigationDefinitions.find(
    (candidate) => candidate.pathname === pathname,
  );
  if (!definition) return null;
  const section = sectionFor(definition, searchParams, hash, "all", cloud);
  // Each module page and dashboard is its own place, so the fill glides;
  // the "openview" prefix keeps OpenView's help guide.
  if (
    definition.id === "openview" &&
    searchParams.get("section") === "dashboards"
  )
    return `openview:dashboard:${searchParams.get("department") ?? ""}`;
  if (
    definition.id === "openview" &&
    searchParams.get("section") === "automations"
  )
    return `openview:automations:${searchParams.get("department") ?? ""}`;
  if (definition.id === "openview" && section === "views")
    return `openview:module:${searchParams.get("module") ?? ""}`;
  // Each board is its own place, so the fill glides between them.
  const board = boardsPlace(pathname, searchParams);
  if (board?.kind === "department")
    return `boards:department:${board.departmentId}`;
  if (board?.kind === "board") return `boards:board:${board.boardId}`;
  return `${definition.id}:${section}`;
}

/**
 * What a navigation leaves besides the page: the signed-in session (sign-out)
 * or the organization (a switch). Both clear the tab's saved drafts.
 */
export type WorkspaceNavigationExit = "session" | "organization";

/** A link that names an organization leaves the current one only when it names another. */
export function organizationLinkExit(
  target: string | undefined,
  current: string | null,
): WorkspaceNavigationExit | undefined {
  return target !== undefined && target !== current
    ? "organization"
    : undefined;
}
