import { expect, test } from "@playwright/test";

import { workspaceStartRoute } from "../../../src/components/workspace-start";
import { installFetch } from "../access/fixtures";
import { wirePagination } from "../../helpers/pagination";

// Where a signed-in person lands when a start page is saved. Sandbox
// admission is a role check: only an administrator opens it, and the page
// reads the draft itself, so no probe request is needed. The rows pin the
// exact request sequence: identity, preference, a fresh identity check, then
// the OpenView catalog only when falling back to it. The http spec keeps the
// first sign-in journeys, the admitted Sandbox row, one denied (member) and
// one unavailable (503 preference) and one other-owner example, and the held
// prior-account race.

const userId = "00000000-0000-4000-8000-000000000301";
const moduleId = "00000000-0000-4000-8000-000000000302";
const departmentId = "00000000-0000-4000-8000-000000000303";
const me = "GET /api/auth/me";
const preferences = `GET /api/users/${userId}/preferences`;
const catalog = "GET /api/views/data-sources?limit=1&offset=0";

type Row = {
  name: string;
  role: "admin" | "member" | "guest";
  manages?: boolean;
  startPage: string;
  preference?: { status: number; owner: string };
  expected: string;
  requests: string[];
};

const rows: Row[] = [
  {
    name: "preferred Boards opens Boards for a guest",
    role: "guest",
    startPage: "boards",
    expected: "/boards",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Comms opens Comms for a guest",
    role: "guest",
    startPage: "comms",
    expected: "/comms",
    requests: [me, preferences, me],
  },
  {
    name: "preferred OpenView opens OpenView",
    role: "admin",
    startPage: "openview",
    expected: "/openview",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Manage opens Manage for a guest",
    role: "guest",
    startPage: "manage",
    expected: "/manage",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Platform opens Platform for a guest",
    role: "guest",
    startPage: "platform",
    expected: "/platform",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Sandbox opens Sandbox for an administrator who is checked again",
    role: "admin",
    startPage: "sandbox",
    expected: "/sandbox",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Access opens administrator controls for an administrator",
    role: "admin",
    startPage: "access",
    expected: "/access",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Access sends a member manager to Groups rather than administrator controls",
    role: "member",
    manages: true,
    startPage: "access",
    expected: "/access?view=groups",
    requests: [me, preferences, me],
  },
  {
    name: "preferred Access hidden from a member falls back to OpenView",
    role: "member",
    startPage: "access",
    expected: "/openview",
    requests: [me, preferences, me, catalog],
  },
  {
    name: "a preferred off-site URL falls back to OpenView",
    role: "member",
    startPage: "https://untrusted.example",
    expected: "/openview",
    requests: [me, preferences, catalog],
  },
  {
    name: "preferred Sandbox refused by role falls back to OpenView",
    role: "member",
    startPage: "sandbox",
    expected: "/openview",
    requests: [me, preferences, me, catalog],
  },
  {
    name: "an unavailable preference read falls back to OpenView",
    role: "admin",
    startPage: "platform",
    preference: { status: 503, owner: userId },
    expected: "/openview",
    requests: [me, preferences, catalog],
  },
  {
    name: "a preference owned by another account falls back to OpenView",
    role: "admin",
    startPage: "platform",
    preference: { status: 200, owner: departmentId },
    expected: "/openview",
    requests: [me, preferences, catalog],
  },
];

for (const row of rows) {
  test(`workspace start: ${row.name}`, async () => {
    const mock = installFetch((input) => {
      const path = String(input);
      if (path === "/api/auth/me") {
        const access = row.manages
          ? [
              {
                department_id: departmentId,
                module_id: null,
                level: "manage",
              },
            ]
          : [];
        const organization = {
          org_id: "00000000-0000-4000-8000-000000000102",
          name: "Slate Operations",
          slug: "slateops",
          role: row.role,
        };
        return Response.json({
          id: userId,
          username: "start_person",
          display_name: null,
          avatar_file_id: null,
          role: row.role,
          default_organization_blocked: null,
          access,
          memberships: [organization],
          pending_invitations: [],
          current_organization: { ...organization, access },
        });
      }
      if (path === `/api/users/${userId}/preferences`)
        return Response.json(
          {
            user_id: row.preference?.owner ?? userId,
            theme: "light",
            appearance: {
              motion: "system",
              keyboard_shortcuts: true,
              timezone: null,
              date_format: "organization",
              time_format: "organization",
              week_start: "organization",
              start_page: row.startPage,
            },
          },
          { status: row.preference?.status ?? 200 },
        );
      if (path.startsWith("/api/views/data-sources?"))
        return Response.json({
          items: [
            { id: moduleId, name: "Equipment", department_id: departmentId },
          ],
          pagination: wirePagination({ limit: 1, count: 1, total: 1 }),
        });
      throw new Error(`Unexpected request: ${path}`);
    });
    try {
      await expect(workspaceStartRoute()).resolves.toBe(row.expected);
      expect(
        mock.requests.map(
          ({ input, init }) => `${init?.method ?? "GET"} ${String(input)}`,
        ),
      ).toEqual(row.requests);
    } finally {
      mock.restore();
    }
  });
}

test("AC-F-UI a person who must choose a new password starts on the change page and reads nothing else", async () => {
  const mock = installFetch((input) => {
    const path = String(input);
    if (path === "/api/auth/me") {
      const organization = {
        org_id: "00000000-0000-4000-8000-000000000102",
        name: "Slate Operations",
        slug: "slateops",
        role: "member",
      };
      return Response.json({
        id: userId,
        username: "start_person",
        display_name: null,
        avatar_file_id: null,
        role: "member",
        default_organization_blocked: null,
        access: [],
        memberships: [organization],
        pending_invitations: [],
        current_organization: { ...organization, access: [] },
        password_change_required: true,
      });
    }
    return Response.json(
      {
        detail: {
          code: "password_change_required",
          message: "Choose a new password to continue.",
        },
      },
      { status: 403 },
    );
  });
  try {
    await expect(workspaceStartRoute()).resolves.toBe("/auth/change-password");
    expect(mock.requests.map(({ input }) => String(input))).toEqual([
      "/api/auth/me",
    ]);
  } finally {
    mock.restore();
  }
});

test("workspace start skips data-sources probe when identity is refused or has no organization", async () => {
  const refused = installFetch((input) => {
    if (String(input) === "/api/auth/me")
      return Response.json(
        { detail: { code: "mfa_required", message: "MFA required" } },
        { status: 403 },
      );
    throw new Error(`Unexpected request: ${String(input)}`);
  });
  try {
    await expect(workspaceStartRoute()).resolves.toBe("/openview");
    expect(refused.requests.map(({ input }) => String(input))).toEqual([
      "/api/auth/me",
    ]);
  } finally {
    refused.restore();
  }

  const noOrg = installFetch((input) => {
    if (String(input) === "/api/auth/me") {
      return Response.json({
        id: userId,
        username: "no_org_person",
        display_name: null,
        avatar_file_id: null,
        role: "member",
        default_organization_blocked: null,
        access: [],
        memberships: [],
        pending_invitations: [],
        current_organization: null,
      });
    }
    throw new Error(`Unexpected request: ${String(input)}`);
  });
  try {
    await expect(workspaceStartRoute()).resolves.toBe("/openview");
    expect(noOrg.requests.map(({ input }) => String(input))).toEqual([
      "/api/auth/me",
    ]);
  } finally {
    noOrg.restore();
  }
});
