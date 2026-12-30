import { expect, test } from "@playwright/test";

import {
  accessNavigationFor,
  auditDepartmentsFor,
  installationOwnerFor,
  getWorkspaceLocation,
  getWorkspaceNavigation,
  getWorkspaceTools,
  isWorkspaceNavigationItemActive,
  currentNavigationKey,
  organizationLinkExit,
} from "../../src/components/workspace-navigation";
import {
  boardsGroupRows,
  boardsLocation,
  boardsPlace,
  type NavigationBoard,
} from "../../src/components/boards-navigation-model";

function item(
  pathname: string,
  search: string,
  groupId: string,
  itemId: string,
) {
  const group = getWorkspaceNavigation(
    pathname,
    new URLSearchParams(search),
    "all",
  ).find((entry) => entry.id === groupId);
  return group?.items.find((entry) => entry.id === itemId);
}

test("active section selection uses stable IDs when rendered copy changes", () => {
  const platform = getWorkspaceNavigation(
    "/platform",
    new URLSearchParams("section=files"),
    "all",
  ).find((entry) => entry.id === "platform");
  const files = platform?.items.find((entry) => entry.id === "files");

  expect(platform).toBeDefined();
  expect(files).toBeDefined();

  const renamedGroup = { ...platform!, label: "Planning" };
  const renamedItem = { ...files!, label: "Schedule" };

  expect(
    isWorkspaceNavigationItemActive(
      renamedGroup.id,
      renamedItem.id,
      "/platform",
      new URLSearchParams("section=files"),
    ),
  ).toBe(true);
});

const departmentId = "00000000-0000-4000-8000-0000000000d1";
const moduleId = "00000000-0000-4000-8000-0000000000e1";

test("Access navigation follows the signed-in role and manage access", () => {
  expect(accessNavigationFor({ role: "admin", access: [] })).toBe("all");
  expect(
    accessNavigationFor({
      role: "member",
      access: [
        { departmentId, moduleId: null, level: "read" },
        { departmentId, moduleId, level: "manage" },
      ],
    }),
  ).toBe("groups");
  expect(
    accessNavigationFor({
      role: "member",
      access: [{ departmentId, moduleId: null, level: "write" }],
    }),
  ).toBe("none");
  expect(accessNavigationFor({ role: "member", access: [] })).toBe("none");
  // A guest never manages, even if an entry claims it.
  expect(
    accessNavigationFor({
      role: "guest",
      access: [{ departmentId, moduleId: null, level: "manage" }],
    }),
  ).toBe("none");
  // Unknown identity (loading or failed) fails closed.
  expect(accessNavigationFor(undefined)).toBe("none");
});

test("Access lists Overview, People, Groups and Security for administrators", () => {
  const access = getWorkspaceNavigation(
    "/access",
    new URLSearchParams("view=groups"),
    "all",
  ).find((entry) => entry.id === "access");

  expect(
    access?.items.map((entry) => [entry.id, entry.label, entry.href]),
  ).toEqual([
    ["overview", "Overview", "/access?view=overview"],
    ["people", "People", "/access?view=people"],
    ["groups", "Groups", "/access?view=groups"],
    ["security", "Security", "/access?view=security"],
  ]);
  expect(access?.href).toBe("/access?view=overview");
  expect(
    isWorkspaceNavigationItemActive(
      "access",
      "groups",
      "/access",
      new URLSearchParams("view=groups"),
    ),
  ).toBe(true);
});

test("a department manager sees only the Groups entry of Access", () => {
  const access = getWorkspaceNavigation(
    "/sandbox",
    new URLSearchParams(),
    "groups",
  ).find((entry) => entry.id === "access");

  expect(access?.items.map((entry) => [entry.id, entry.href])).toEqual([
    ["groups", "/access?view=groups"],
  ]);
  expect(access?.href).toBe("/access?view=groups");
  expect(
    getWorkspaceLocation(
      "/access",
      new URLSearchParams("view=overview"),
      "",
      "groups",
    ),
  ).toEqual({
    workspace: { label: "Access", href: "/access?view=groups" },
    section: "Groups",
  });
});

test("Access is absent from the navigation without administrator or manage access", () => {
  const groups = getWorkspaceNavigation(
    "/sandbox",
    new URLSearchParams(),
    "none",
  );

  expect(groups.map((group) => group.id)).not.toContain("access");
  expect(
    getWorkspaceLocation("/access", new URLSearchParams(), "", "none"),
  ).toBeNull();
});

test("only administrators see the Sandbox in the navigation", () => {
  const groups = (access: "all" | "groups" | "none") =>
    getWorkspaceNavigation("/boards", new URLSearchParams(), access).map(
      (group) => group.id,
    );

  expect(groups("all")).toContain("sandbox");
  expect(groups("groups")).not.toContain("sandbox");
  expect(groups("none")).not.toContain("sandbox");
  // Everyone else starts at their first workspace instead.
  expect(
    getWorkspaceNavigation("/sandbox", new URLSearchParams(), "none")[0]?.href,
  ).toBe("/boards");
});

test("Manage shows each section only to an account whose requests the server admits", () => {
  // The server rules: Organization reads admit every member; Audit lists
  // admit an administrator (a department manager is the next test); Jobs
  // admits a verified administrator; Backup and Updates admit an
  // administrator who also owns the installation, whose System health also
  // holds the live figures. System health admits every
  // signed-in person (S2-C5, docs/specs/system-health.md), second in the list.
  const manager = {
    role: "member" as const,
    access: [{ departmentId, moduleId: null, level: "manage" as const }],
    operator: false,
  };
  const sections = (
    identity: Parameters<typeof accessNavigationFor>[0] & {
      operator: boolean;
    },
    jobsAdmitted: boolean,
  ) =>
    getWorkspaceNavigation(
      "/manage",
      new URLSearchParams("view=organization"),
      accessNavigationFor(identity),
      jobsAdmitted,
      installationOwnerFor(identity),
    )
      .find((group) => group.id === "manage")
      ?.items.map((entry) => entry.id);

  // AC-E2 (DEC-0042): Email shows to an administrator only, after System
  // health; every other level below has no Email.
  expect(sections({ role: "admin", access: [], operator: true }, true)).toEqual(
    ["organization", "health", "email", "backup", "audit", "jobs", "updates"],
  );
  expect(
    sections({ role: "admin", access: [], operator: false }, true),
  ).toEqual(["organization", "health", "email", "audit", "jobs"]);
  expect(sections(manager, false)).toEqual(["organization", "health"]);
  expect(
    sections({ role: "member", access: [], operator: false }, false),
  ).toEqual(["organization", "health"]);
  // Owning the installation does not admit a member of this organization.
  expect(
    sections({ role: "member", access: [], operator: true }, false),
  ).toEqual(["organization", "health"]);
  expect(
    sections({ role: "guest", access: [], operator: true }, false),
  ).toEqual(["organization", "health"]);
  expect(installationOwnerFor(undefined)).toBe(false);
  // While the identity loads, System health already shows.
  expect(
    getWorkspaceNavigation("/manage", new URLSearchParams(), "none")
      .find((group) => group.id === "manage")
      ?.items.map((entry) => entry.id),
  ).toEqual(["organization", "health"]);
});

// docs/specs/ux-friction-pass.md item 7: the Tools each level sees, as the
// sidebar lists them. A group reads "Label: rows"; a top-level row its label.
function tools(
  identity: Parameters<typeof accessNavigationFor>[0] & { operator: boolean },
  jobsAdmitted = false,
) {
  const access = accessNavigationFor(identity);
  return getWorkspaceTools(
    getWorkspaceNavigation(
      "/boards",
      new URLSearchParams(),
      access,
      jobsAdmitted,
      installationOwnerFor(identity),
      (auditDepartmentsFor(identity)?.length ?? 0) > 0,
    ),
    access,
  ).map((tool) =>
    tool.kind === "group"
      ? `${tool.group.label}: ${tool.group.items.map((entry) => entry.label).join(", ")}`
      : tool.label,
  );
}

test("UF-C7.1 a writer, reader or guest sees Boards, Files, Organization and System health, with no Platform and no Import & export", () => {
  for (const identity of [
    {
      role: "member" as const,
      access: [{ departmentId, moduleId: null, level: "write" as const }],
      operator: false,
    },
    {
      role: "member" as const,
      access: [{ departmentId, moduleId: null, level: "read" as const }],
      operator: false,
    },
    { role: "guest" as const, access: [], operator: false },
  ])
    expect(tools(identity), identity.role).toEqual([
      "Boards: Company, All boards",
      "Files",
      "Organization",
      "System health",
    ]);
  const files = getWorkspaceTools(
    getWorkspaceNavigation("/boards", new URLSearchParams(), "none"),
    "none",
  ).find((tool) => tool.kind === "row" && tool.id === "files");
  expect(files).toEqual({
    kind: "row",
    id: "files",
    groupId: "platform",
    itemId: "files",
    label: "Files",
    description: "Department documents",
    href: "/platform?section=files",
  });
});

test("UF-C7.2 a department manager sees Boards, Access (Groups), Files, then Manage with Audit", () => {
  expect(
    tools({
      role: "member",
      access: [{ departmentId, moduleId: null, level: "manage" }],
      operator: false,
    }),
  ).toEqual([
    "Boards: Company, All boards",
    "Access: Groups",
    "Files",
    "Manage: Organization, System health, Audit",
  ]);
  // A module-only manager has no Audit, so Manage is its two rows.
  expect(
    tools({
      role: "member",
      access: [{ departmentId, moduleId, level: "manage" }],
      operator: false,
    }),
  ).toEqual([
    "Boards: Company, All boards",
    "Access: Groups",
    "Files",
    "Organization",
    "System health",
  ]);
});

test("UF-C7.3 an administrator sees Sandbox, Boards, Access, Manage as now, then Files with Import & export", () => {
  expect(tools({ role: "admin", access: [], operator: true }, true)).toEqual([
    "Sandbox: Build, History",
    "Boards: Company, All boards",
    "Access: Overview, People, Groups, Security",
    "Manage: Organization, System health, Email, Backup, Audit, Jobs, Updates & licensing",
    "Files: Files, Import & export",
  ]);
  const files = getWorkspaceTools(
    getWorkspaceNavigation("/boards", new URLSearchParams(), "all"),
    "all",
  ).find((tool) => tool.kind === "group" && tool.group.id === "platform");
  expect(files?.kind === "group" ? files.group : null).toMatchObject({
    label: "Files",
    href: "/platform?section=files",
  });
});

test("Manage opens on Organization; System health has its own address", () => {
  const manage = getWorkspaceNavigation(
    "/manage",
    new URLSearchParams(),
    "none",
  ).find((group) => group.id === "manage");
  expect(manage?.href).toBe("/manage?view=organization");
  expect(manage?.items.find((entry) => entry.id === "health")?.href).toBe(
    "/manage?view=health",
  );
  expect(currentNavigationKey("/manage", new URLSearchParams())).toBe(
    "manage:organization",
  );
  expect(
    currentNavigationKey("/manage", new URLSearchParams("view=health")),
  ).toBe("manage:health");
});

test("Audit shows to a member who manages a department, scoped to the departments they manage", () => {
  // `audit/router.py` admits a non-administrator only with a department_id
  // whose department level is manage; a module-only manager and a guest are
  // refused, so they do not see Audit.
  const otherDepartment = "00000000-0000-4000-8000-000000000302";
  const moduleId = "00000000-0000-4000-8000-000000000401";
  const audit = (identity: Parameters<typeof auditDepartmentsFor>[0]) =>
    getWorkspaceNavigation(
      "/manage",
      new URLSearchParams("view=organization"),
      accessNavigationFor(identity),
      false,
      false,
      (auditDepartmentsFor(identity)?.length ?? 0) > 0,
    )
      .find((group) => group.id === "manage")
      ?.items.some((entry) => entry.id === "audit");
  const manager = {
    role: "member" as const,
    access: [
      { departmentId, moduleId: null, level: "manage" as const },
      {
        departmentId: otherDepartment,
        moduleId: null,
        level: "manage" as const,
      },
      { departmentId, moduleId: null, level: "read" as const },
    ],
  };
  expect(auditDepartmentsFor(manager)).toEqual([departmentId, otherDepartment]);
  expect(audit(manager)).toBe(true);

  const moduleManager = {
    role: "member" as const,
    access: [{ departmentId, moduleId, level: "manage" as const }],
  };
  expect(auditDepartmentsFor(moduleManager)).toEqual([]);
  expect(audit(moduleManager)).toBe(false);

  const guest = {
    role: "guest" as const,
    access: [{ departmentId, moduleId: null, level: "manage" as const }],
  };
  expect(auditDepartmentsFor(guest)).toEqual([]);
  expect(audit(guest)).toBe(false);
  // An administrator reads the whole organization: no department scope.
  expect(auditDepartmentsFor({ role: "admin", access: [] })).toBeNull();
  expect(auditDepartmentsFor(undefined)).toEqual([]);
});

test("the Manage breadcrumb names the section a link opens, even one the account cannot open", () => {
  const location = (view: string) =>
    getWorkspaceLocation(
      "/manage",
      new URLSearchParams(`view=${view}`),
      "",
      "none",
    );
  expect(location("backup")).toEqual({
    workspace: { label: "Manage", href: "/manage?view=organization" },
    section: "Backup",
  });
  expect(location("audit")?.section).toBe("Audit");
  expect(location("licensing")?.section).toBe("Updates & licensing");
});

test("retired Access views open the Access overview", () => {
  for (const retired of [
    "identities",
    "permissions",
    "roles",
    "rules",
    "simulator",
    "reviews",
  ]) {
    expect(
      isWorkspaceNavigationItemActive(
        "access",
        "overview",
        "/access",
        new URLSearchParams(`view=${retired}`),
      ),
      retired,
    ).toBe(true);
  }
});

test("Sandbox uses the simplified sections while legacy links still open the matching area", () => {
  const navigation = getWorkspaceNavigation(
    "/sandbox",
    new URLSearchParams("section=simulation"),
    "all",
  ).find((entry) => entry.id === "sandbox");

  expect(navigation?.items.map((entry) => [entry.id, entry.label])).toEqual([
    ["build", "Build"],
    ["history", "History"],
  ]);
  expect(
    isWorkspaceNavigationItemActive(
      "sandbox",
      "build",
      "/sandbox",
      new URLSearchParams("section=triggers"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "sandbox",
      "build",
      "/sandbox",
      new URLSearchParams("section=test"),
    ),
  ).toBe(true);
});

test("sidebar section links retain only each screen's relevant deep-link context", () => {
  expect(
    item("/access", "view=people&user=ana", "access", "people")?.href,
  ).toBe("/access?view=people&user=ana");
  expect(
    item("/access", "view=people&user=ana", "access", "groups")?.href,
  ).toBe("/access?view=groups");
  expect(
    item("/sandbox", "rule=approval&inspect=orders", "sandbox", "build")?.href,
  ).toBe("/sandbox?section=build&rule=approval&inspect=orders");
  expect(
    item("/platform", "file=contract.pdf", "platform", "files")?.href,
  ).toBe("/platform?section=files");
  expect(
    item("/platform", "file=contract.pdf", "platform", "search")?.href,
  ).toBe("/platform?section=search");
});

test("active parsing recognizes defaults and invalid section values without marking an arbitrary child", () => {
  expect(
    isWorkspaceNavigationItemActive(
      "sandbox",
      "build",
      "/sandbox",
      new URLSearchParams(),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "boards",
      "company",
      "/boards",
      new URLSearchParams("section=unknown"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "openview",
      "views",
      "/openview",
      new URLSearchParams("section=unknown"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "access",
      "overview",
      "/access",
      new URLSearchParams("view=invalid"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "sandbox",
      "build",
      "/sandbox",
      new URLSearchParams("section=invalid&rule=approval"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "platform",
      "search",
      "/platform",
      new URLSearchParams("section=invalid&file=contract.pdf"),
    ),
  ).toBe(true);
});

test("Platform has no Account child and still highlights notifications with explicit section precedence", () => {
  expect(
    isWorkspaceNavigationItemActive(
      "platform",
      "account",
      "/platform",
      new URLSearchParams(),
      "#account",
    ),
  ).toBe(false);
  expect(
    isWorkspaceNavigationItemActive(
      "platform",
      "notifications",
      "/platform",
      new URLSearchParams(),
      "#notifications",
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "platform",
      "search",
      "/platform",
      new URLSearchParams("file=contract.pdf"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "platform",
      "search",
      "/platform",
      new URLSearchParams("section=search&file=contract.pdf"),
      "#account",
    ),
  ).toBe(true);
});

test("sidebar highlights the same section as Access, OpenView, and Sandbox deep links", () => {
  expect(
    isWorkspaceNavigationItemActive(
      "access",
      "people",
      "/access",
      new URLSearchParams("user=sample-eli"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "openview",
      "views",
      "/openview",
      new URLSearchParams("section=charts&record=sample-sr-1004"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "sandbox",
      "build",
      "/sandbox",
      new URLSearchParams("section=TRIGGER"),
    ),
  ).toBe(true);
  expect(
    isWorkspaceNavigationItemActive(
      "sandbox",
      "build",
      "/sandbox",
      new URLSearchParams("section=test"),
    ),
  ).toBe(true);
});

test("every workspace lists its default section first", () => {
  for (const group of getWorkspaceNavigation(
    "/",
    new URLSearchParams(),
    "all",
  )) {
    expect(group.href, group.id).toBe(group.items[0]?.href);
  }
});

test("the workspace location names the open section and links its workspace", () => {
  expect(
    getWorkspaceLocation(
      "/sandbox",
      new URLSearchParams("section=history"),
      "",
      "all",
    ),
  ).toEqual({
    workspace: { label: "Sandbox", href: "/sandbox?section=build" },
    section: "History",
  });
  expect(
    getWorkspaceLocation(
      "/sandbox",
      new URLSearchParams("section=designer"),
      "",
      "all",
    )?.section,
  ).toBe("Build");
  // The /platform pages have no Platform crumb (DR-7.7): "Files",
  // "Files › Import & export", "Search", "Notifications", for every level.
  expect(
    getWorkspaceLocation(
      "/platform",
      new URLSearchParams("file=sample-file"),
      "",
      "all",
    ),
  ).toEqual({ workspace: null, section: "Search" });
  expect(
    getWorkspaceLocation(
      "/platform",
      new URLSearchParams("section=files"),
      "",
      "none",
    ),
  ).toEqual({ workspace: null, section: "Files" });
  expect(
    getWorkspaceLocation(
      "/platform",
      new URLSearchParams("section=import-export&department=sales"),
      "",
      "none",
    ),
  ).toEqual({
    workspace: {
      label: "Files",
      href: "/platform?section=files&department=sales",
    },
    section: "Import & export",
  });
  expect(
    getWorkspaceLocation(
      "/platform",
      new URLSearchParams("section=notifications"),
      "",
      "groups",
    ),
  ).toEqual({ workspace: null, section: "Notifications" });
  expect(
    getWorkspaceLocation("/comms", new URLSearchParams(), "", "all"),
  ).toBeNull();
});

// Every tool, group or row, keeps a one-line description (DR-7.2, DR-7.3):
// the drawer shows it, the sidebar has it as title and aria-description.
test("every workspace describes what it holds in one short line", () => {
  const described = (access: "all" | "none") =>
    getWorkspaceTools(
      getWorkspaceNavigation("/sandbox", new URLSearchParams(), access),
      access,
    ).map((tool) =>
      tool.kind === "group"
        ? [tool.group.label, tool.group.description]
        : [tool.label, tool.description],
    );

  expect(described("all")).toEqual([
    ["Sandbox", "Design departments and records"],
    ["Boards", "Team pages and events"],
    ["Access", "Who can see and change what"],
    ["Manage", "Organization settings, system health, and audit"],
    ["Files", "Department documents, and import and export"],
  ]);
  expect(described("none")).toEqual([
    ["Boards", "Team pages and events"],
    ["Files", "Department documents"],
    ["Organization", "Name, region, and look"],
    ["System health", "Whether everything is working"],
  ]);
});

test("the current navigation key follows the route and its section", () => {
  const key = (path: string, search = "") =>
    currentNavigationKey(path, new URLSearchParams(search));
  expect(key("/sandbox", "section=history")).toBe("sandbox:history");
  expect(key("/sandbox")).toBe("sandbox:build");
  expect(key("/comms")).toBe("comms");
  expect(key("/settings/appearance")).toBe("preferences");
  expect(key("/preferences")).toBe("preferences");
  expect(key("/settings")).toBe("account-settings");
  expect(key("/profile")).toBe("profile");
  expect(key("/login")).toBeNull();
});

// Sheets P4: My sheets sits in the sidebar foot for every account, so it is
// its own place, not an OpenView section, and its crumb names only itself.
test("My sheets is its own place for every account", () => {
  expect(
    currentNavigationKey("/openview", new URLSearchParams("section=sheets")),
  ).toBe("my-sheets");
  for (const access of ["all", "none"] as const)
    expect(
      getWorkspaceLocation(
        "/openview",
        new URLSearchParams("section=sheets"),
        "",
        access,
      ),
    ).toEqual({ workspace: null, section: "My sheets" });
});

// docs/specs/sheets.md P3: a sheet's own page is its own place.
test("a sheet page is its own place in the navigation", () => {
  expect(
    currentNavigationKey(
      "/openview",
      new URLSearchParams("sheet=00000000-0000-4000-8000-0000000000aa"),
    ),
  ).toBe("openview:sheet");
});

test("a link leaves the organization only when it names another one", () => {
  const current = "00000000-0000-4000-8000-000000000102";
  const other = "00000000-0000-4000-8000-000000000199";
  // A notification in the current organization is ordinary navigation.
  expect(organizationLinkExit(current, current)).toBeUndefined();
  expect(organizationLinkExit(undefined, current)).toBeUndefined();
  expect(organizationLinkExit(other, current)).toBe("organization");
  // Without a current organization any named one is a switch.
  expect(organizationLinkExit(other, null)).toBe("organization");
});

const navigationBoards: NavigationBoard[] = [
  {
    id: "company",
    scope: "company",
    departmentId: null,
    name: "Company",
    status: "active",
  },
  {
    id: "sales-board",
    scope: "department",
    departmentId: "sales",
    name: "Sales",
    status: "active",
  },
  {
    id: "fleet",
    scope: "project",
    departmentId: null,
    name: "Fleet Reliability",
    status: "active",
  },
  {
    id: "renewal",
    scope: "project",
    departmentId: null,
    name: "Customer Renewal",
    status: "active",
  },
  {
    id: "launch",
    scope: "project",
    departmentId: null,
    name: "Spring Launch",
    status: "archived",
  },
];

// My calendar leads the group (BR2); the title stays, as the ledger names it.
test("the Boards group lists Company, the active project boards by name, and All boards, and marks the open one", () => {
  const rows = (search: string, boards = navigationBoards) =>
    boardsGroupRows(
      boardsPlace("/boards", new URLSearchParams(search)),
      boards,
    ).map((row) => [row.label, row.href, row.active]);
  expect(rows("")).toEqual([
    ["My calendar", "/boards?section=my-calendar", false],
    ["Company", "/boards", true],
    ["Customer Renewal", "/boards?board=renewal", false],
    ["Fleet Reliability", "/boards?board=fleet", false],
    ["All boards", "/boards?section=all", false],
  ]);
  // Company's Board id in the address is still Company.
  expect(rows("board=company&section=calendar")[1]).toEqual([
    "Company",
    "/boards",
    true,
  ]);
  expect(rows("board=fleet&section=posts").map((row) => row[2])).toEqual([
    false,
    false,
    false,
    true,
    false,
  ]);
  expect(rows("section=all").map((row) => row[2])).toEqual([
    false,
    false,
    false,
    false,
    true,
  ]);
  expect(rows("section=my-calendar").map((row) => row[2])).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  // A department's board lives in its department group (BR1).
  expect(rows("department=sales").map((row) => row[2])).toEqual([
    false,
    false,
    false,
    false,
    false,
  ]);
  // Before the list is read, My calendar, Company and All boards are there.
  expect(
    boardsGroupRows(
      boardsPlace("/platform", new URLSearchParams()),
      undefined,
    ).map((row) => [row.label, row.active]),
  ).toEqual([
    ["My calendar", false],
    ["Company", false],
    ["All boards", false],
  ]);
});

test("the Boards breadcrumb names Company, the project board, All boards, My calendar, or the department's Announcements", () => {
  const location = (search: string, boards = navigationBoards) => {
    const place = boardsPlace("/boards", new URLSearchParams(search));
    if (!place) throw new Error("/boards is always a Boards place");
    return boardsLocation(place, boards, [{ id: "sales", name: "Sales" }]);
  };
  expect(location("")).toEqual({ parent: "Boards", current: "Company" });
  expect(location("board=company")).toEqual({
    parent: "Boards",
    current: "Company",
  });
  expect(location("board=fleet&section=calendar")).toEqual({
    parent: "Boards",
    current: "Fleet Reliability",
  });
  expect(location("board=launch")).toEqual({
    parent: "Boards",
    current: "Spring Launch",
  });
  expect(location("section=all")).toEqual({
    parent: "Boards",
    current: "All boards",
  });
  expect(location("section=my-calendar&view=week")).toEqual({
    parent: "Boards",
    current: "My calendar",
  });
  expect(location("department=sales&section=posts")).toEqual({
    parent: "Sales",
    current: "Announcements",
  });
  // Unknown names never show an id.
  expect(location("board=fleet", [])).toEqual({
    parent: "Boards",
    current: "Board",
  });
  expect(location("department=other")).toEqual({
    parent: null,
    current: "Announcements",
  });
  expect(
    boardsPlace("/platform", new URLSearchParams("department=sales")),
  ).toBeNull();
});

test("each Boards place has its own navigation key", () => {
  const key = (search: string) =>
    currentNavigationKey("/boards", new URLSearchParams(search));
  expect(key("")).toBe("boards:company");
  expect(key("section=calendar")).toBe("boards:company");
  expect(key("board=fleet&section=posts")).toBe("boards:board:fleet");
  expect(key("section=all")).toBe("boards:all");
  expect(key("section=my-calendar")).toBe("boards:my-calendar");
});

test("cloud Manage hides Email, Backup and Updates & licensing for every role", () => {
  const identities = [
    {
      name: "administrator owner",
      role: "admin" as const,
      access: [],
      operator: false,
    },
    {
      name: "administrator who owns the installation",
      role: "admin" as const,
      access: [],
      operator: true,
    },
    {
      name: "member manager",
      role: "member" as const,
      access: [{ departmentId, moduleId: null, level: "manage" as const }],
      operator: false,
    },
    { name: "member", role: "member" as const, access: [], operator: false },
    { name: "guest", role: "guest" as const, access: [], operator: false },
  ];
  for (const identity of identities) {
    const manage = getWorkspaceNavigation(
      "/manage",
      new URLSearchParams(),
      accessNavigationFor(identity),
      true,
      installationOwnerFor(identity),
      (auditDepartmentsFor(identity)?.length ?? 0) > 0,
      true,
    ).find((group) => group.id === "manage");
    const ids = manage?.items.map((entry) => entry.id) ?? [];
    expect(ids, identity.name).toEqual(
      expect.arrayContaining(["organization", "health"]),
    );
    for (const hidden of ["email", "backup", "updates"])
      expect(ids, `${identity.name} hides ${hidden}`).not.toContain(hidden);
    expect(manage?.href, identity.name).toBe("/manage?view=organization");
  }
});

test("Access lists Invite links only for administrators in the cloud", () => {
  const cloudAdmin = getWorkspaceNavigation(
    "/access",
    new URLSearchParams("view=invite-links"),
    "all",
    false,
    false,
    false,
    true,
  ).find((entry) => entry.id === "access");
  expect(
    cloudAdmin?.items.map((entry) => [entry.id, entry.label, entry.href]),
  ).toEqual([
    ["overview", "Overview", "/access?view=overview"],
    ["people", "People", "/access?view=people"],
    ["groups", "Groups", "/access?view=groups"],
    ["invite-links", "Invite links", "/access?view=invite-links"],
    ["security", "Security", "/access?view=security"],
  ]);
  expect(
    isWorkspaceNavigationItemActive(
      "access",
      "invite-links",
      "/access",
      new URLSearchParams("view=invite-links"),
      "",
      true,
    ),
  ).toBe(true);
  expect(
    getWorkspaceLocation(
      "/access",
      new URLSearchParams("view=invite-links"),
      "",
      "all",
      true,
    ),
  ).toEqual({
    workspace: { label: "Access", href: "/access?view=overview" },
    section: "Invite links",
  });

  const onPremiseAdmin = getWorkspaceNavigation(
    "/access",
    new URLSearchParams("view=invite-links"),
    "all",
    false,
    false,
    false,
    false,
  ).find((entry) => entry.id === "access");
  expect(onPremiseAdmin?.items.map((entry) => entry.id)).not.toContain(
    "invite-links",
  );
  expect(
    getWorkspaceLocation(
      "/access",
      new URLSearchParams("view=invite-links"),
      "",
      "all",
      false,
    ),
  ).toEqual({
    workspace: { label: "Access", href: "/access?view=overview" },
    section: "Overview",
  });

  const cloudManager = getWorkspaceNavigation(
    "/access",
    new URLSearchParams("view=invite-links"),
    "groups",
    false,
    false,
    false,
    true,
  ).find((entry) => entry.id === "access");
  expect(cloudManager?.items.map((entry) => entry.id)).toEqual(["groups"]);
});

test("in cloud a hidden Manage address opens the default section and breadcrumb", () => {
  for (const view of ["backup", "email", "updates", "licensing"]) {
    expect(
      getWorkspaceLocation(
        "/manage",
        new URLSearchParams(`view=${view}`),
        "",
        "all",
        true,
      ),
      view,
    ).toEqual({
      workspace: { label: "Manage", href: "/manage?view=organization" },
      section: "Organization",
    });
    expect(
      currentNavigationKey(
        "/manage",
        new URLSearchParams(`view=${view}`),
        "",
        true,
      ),
      view,
    ).toBe("manage:organization");
  }
});
