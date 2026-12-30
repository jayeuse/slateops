import { expect, test } from "@playwright/test";
import { ApiContractError } from "../../../src/lib/api";

import {
  completeRecovery,
  completeInvitation,
  createOrganization,
  getAuthMe,
  getSessionStatus,
  probeEmailConfirmationSession,
  requestRecovery,
  signIn,
  signOut,
} from "../../../src/lib/auth-api";
import {
  currentOrganizationId,
  setCurrentOrganizationId,
} from "../../../src/lib/organization-context";

const userId = "2cb24e31-8b78-4ec2-b33a-807a14b1f9e8";
const departmentId = "b4f0b2e8-16da-4d91-aef2-57ff72b19f90";
const moduleId = "c5a1c3f9-27eb-4ea2-bf03-68ac83c2af01";
const orgId = "00000000-0000-4000-8000-000000000102";
const accountFields = {
  username: "ada",
  display_name: null,
  avatar_file_id: null,
  memberships: [],
  pending_invitations: [],
  current_organization: null,
};

test("account adapters preserve a blocked default without treating it as failed authentication", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) =>
    Response.json(
      input === "/api/auth/me"
        ? {
            ...accountFields,
            id: userId,
            role: null,
            access: [],
            default_organization_blocked: "mfa_required",
          }
        : {
            authenticated: true,
            user_id: userId,
            setup_required: false,
            default_organization_blocked: "ip_not_allowed",
          },
    );
  try {
    await expect(getAuthMe()).resolves.toMatchObject({
      role: null,
      defaultOrganizationBlocked: "mfa_required",
    });
    await expect(getSessionStatus()).resolves.toMatchObject({
      authenticated: true,
      default_organization_blocked: "ip_not_allowed",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const reason of [undefined, "unknown-policy"])
  test(`account adapters reject an invalid blocked-default reason ${String(reason)}`, async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      Response.json({
        ...accountFields,
        id: userId,
        role: null,
        access: [],
        authenticated: true,
        user_id: userId,
        setup_required: false,
        default_organization_blocked: reason,
      });
    try {
      await expect(getAuthMe()).rejects.toBeInstanceOf(ApiContractError);
      await expect(probeEmailConfirmationSession()).rejects.toBeInstanceOf(
        ApiContractError,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

test("loads the authenticated user's role and compact access levels", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ input, init });
    const access = [
      { department_id: departmentId, module_id: null, level: "read" },
      { department_id: departmentId, module_id: moduleId, level: "write" },
    ];
    const organization = {
      org_id: orgId,
      name: "Harbor",
      slug: "harbor",
      role: "member",
    };
    return Response.json({
      ...accountFields,
      id: userId,
      role: "member",
      default_organization_blocked: null,
      access,
      memberships: [organization],
      current_organization: { ...organization, access },
    });
  };
  try {
    const organization = {
      orgId,
      name: "Harbor",
      slug: "harbor",
      role: "member",
      paused: false,
    };
    await expect(getAuthMe()).resolves.toEqual({
      id: userId,
      username: "ada",
      displayName: null,
      avatarFileId: null,
      role: "member",
      defaultOrganizationBlocked: null,
      access: [
        { departmentId, moduleId: null, level: "read" },
        { departmentId, moduleId, level: "write" },
      ],
      memberships: [organization],
      pendingInvitations: [],
      currentOrganization: organization,
      organizationOwner: false,
      operator: false,
      deploymentMode: "on_premise",
      passwordChangeRequired: false,
      canCreateOrganization: false,
      deviceRecoveryAt: null,
    });
    expect(requests.map(({ input }) => input)).toEqual(["/api/auth/me"]);
    expect(requests[0]?.init?.cache).toBe("no-store");
    expect(
      new Headers(requests[0]?.init?.headers).get("Authorization"),
    ).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("authentication actions use direct FastAPI routes without browser tokens", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ input, init });
    if (input === "/api/auth/session")
      return Response.json({
        authenticated: true,
        user_id: userId,
        setup_required: false,
        default_organization_blocked: null,
      });
    if (input === "/api/auth/invitations/complete")
      return new Response(null, { status: 204 });
    if (input === "/api/auth/recovery/request")
      return new Response(null, { status: 204 });
    if (input === "/api/auth/recovery/complete")
      return new Response(null, { status: 204 });
    if (input === "/api/auth/logout")
      return new Response(null, { status: 204 });
    return Response.json({ authenticated: true, setup_required: false });
  };
  try {
    await signIn("operator@example.test", "correct horse battery staple");
    await getSessionStatus();
    await completeInvitation(
      "invitation-token",
      "new correct horse battery staple",
    );
    await requestRecovery("operator@example.test");
    await completeRecovery(
      "recovery-token",
      "new correct horse battery staple",
    );
    await signOut();

    expect(requests.map(({ input }) => input)).toEqual([
      "/api/auth/login",
      "/api/auth/session",
      "/api/auth/invitations/complete",
      "/api/auth/recovery/request",
      "/api/auth/recovery/complete",
      "/api/auth/logout",
    ]);
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      email: "operator@example.test",
      password: "correct horse battery staple",
    });
    expect(JSON.parse(String(requests[2].init?.body))).toEqual({
      token_hash: "invitation-token",
      password: "new correct horse battery staple",
    });
    expect(JSON.parse(String(requests[3].init?.body))).toEqual({
      email: "operator@example.test",
    });
    expect(JSON.parse(String(requests[4].init?.body))).toEqual({
      token_hash: "recovery-token",
      password: "new correct horse battery staple",
    });
    for (const request of requests) {
      const headers = new Headers(request.init?.headers);
      expect(headers.get("Authorization")).toBeNull();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("invalid login does not attempt a refresh", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<RequestInfo | URL> = [];
  globalThis.fetch = async (input) => {
    requests.push(input);
    return Response.json(
      { detail: "Invalid identifier or password" },
      { status: 401 },
    );
  };
  try {
    await expect(
      signIn("operator@example.test", "wrong password"),
    ).rejects.toMatchObject({
      status: 401,
    });
    expect(requests).toEqual(["/api/auth/login"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("recovery requests expose no account-specific result to the browser", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ input, init });
    return new Response(null, { status: 204 });
  };
  try {
    await expect(
      Promise.all([
        requestRecovery("operator@example.test"),
        requestRecovery("unknown@example.test"),
      ]),
    ).resolves.toEqual([null, null]);
    expect(requests.map(({ input }) => input)).toEqual([
      "/api/auth/recovery/request",
      "/api/auth/recovery/request",
    ]);
    expect(requests.map(({ init }) => JSON.parse(String(init?.body)))).toEqual([
      { email: "operator@example.test" },
      { email: "unknown@example.test" },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const status of [400, 422]) {
  test(`recovery completion can retry after a generic ${status} response`, async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> =
      [];
    let calls = 0;
    globalThis.fetch = async (input, init) => {
      requests.push({ input, init });
      calls += 1;
      return calls === 1
        ? Response.json({ detail: "Rejected" }, { status })
        : new Response(null, { status: 204 });
    };
    try {
      await expect(
        completeRecovery("recovery-token", "valid recovery password"),
      ).rejects.toMatchObject({ status });
      await expect(
        completeRecovery("recovery-token", "valid recovery password"),
      ).resolves.toBeNull();
      expect(requests.map(({ input }) => input)).toEqual([
        "/api/auth/recovery/complete",
        "/api/auth/recovery/complete",
      ]);
      expect(
        requests.map(({ init }) => JSON.parse(String(init?.body))),
      ).toEqual([
        { token_hash: "recovery-token", password: "valid recovery password" },
        { token_hash: "recovery-token", password: "valid recovery password" },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test("session status refreshes once before declaring an expired access cookie signed out", async () => {
  const originalFetch = globalThis.fetch;
  const originalNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  const requests: Array<RequestInfo | URL> = [];
  const locks: string[] = [];
  let statusCalls = 0;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (
          name: string,
          _options: { mode: "exclusive" },
          callback: () => Promise<unknown>,
        ) => {
          locks.push(name);
          return callback();
        },
      },
    },
  });
  globalThis.fetch = async (input) => {
    requests.push(input);
    if (input === "/api/auth/session") {
      statusCalls += 1;
      return statusCalls <= 2
        ? Response.json({ authenticated: false })
        : Response.json({
            authenticated: true,
            user_id: userId,
            setup_required: false,
            default_organization_blocked: null,
          });
    }
    if (input === "/api/auth/refresh")
      return Response.json({ authenticated: true, setup_required: false });
    throw new Error(`Unexpected request: ${String(input)}`);
  };
  try {
    await expect(getSessionStatus()).resolves.toEqual({
      authenticated: true,
      user_id: userId,
      setup_required: false,
      default_organization_blocked: null,
    });
    expect(requests).toEqual([
      "/api/auth/session",
      "/api/auth/session",
      "/api/auth/refresh",
      "/api/auth/session",
    ]);
    expect(locks).toEqual(["slateops-auth-refresh"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalNavigator)
      Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

test("logout rejects a server failure so the shell can retain local state", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json({ detail: "Unable to sign out" }, { status: 503 });
  try {
    await expect(signOut()).rejects.toMatchObject({
      status: 503,
      message: "Unable to sign out",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("account adapters accept organization_paused and read paused and can_create_organization flags", async () => {
  const originalFetch = globalThis.fetch;
  const pausedOrg = {
    org_id: orgId,
    name: "Harbor",
    slug: "harbor",
    role: "admin",
    paused: true,
  };
  const inviteId = "3cb24e31-8b78-4ec2-b33a-807a14b1f9e8";
  globalThis.fetch = async (input) =>
    Response.json(
      input === "/api/auth/me"
        ? {
            ...accountFields,
            id: userId,
            role: null,
            access: [],
            deployment_mode: "cloud",
            default_organization_blocked: "organization_paused",
            can_create_organization: true,
            memberships: [pausedOrg],
            pending_invitations: [
              {
                ...pausedOrg,
                id: inviteId,
                expires_at: "2027-01-01T00:00:00Z",
              },
            ],
            current_organization: { ...pausedOrg, access: [], owner: true },
          }
        : {
            authenticated: true,
            user_id: userId,
            setup_required: false,
            organization_id: orgId,
            default_organization_blocked: "organization_paused",
          },
    );
  try {
    await expect(getAuthMe()).resolves.toMatchObject({
      deploymentMode: "cloud",
      defaultOrganizationBlocked: "organization_paused",
      canCreateOrganization: true,
      memberships: [{ orgId, name: "Harbor", paused: true }],
      pendingInvitations: [{ id: inviteId, paused: true }],
      currentOrganization: { orgId, paused: true },
    });
    await expect(getSessionStatus()).resolves.toMatchObject({
      authenticated: true,
      default_organization_blocked: "organization_paused",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createOrganization posts name and timezone to /api/auth/organizations and parses the new identity", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  const createdOrg = {
    org_id: orgId,
    name: "North Dock",
    slug: "north-dock",
    role: "admin",
    paused: false,
  };
  globalThis.fetch = async (input, init) => {
    requests.push({ input, init });
    return Response.json(
      {
        ...accountFields,
        id: userId,
        role: "admin",
        access: [],
        deployment_mode: "cloud",
        default_organization_blocked: null,
        can_create_organization: false,
        memberships: [createdOrg],
        current_organization: { ...createdOrg, access: [], owner: true },
      },
      { status: 201 },
    );
  };
  try {
    await expect(
      createOrganization("North Dock", "Asia/Manila"),
    ).resolves.toMatchObject({
      id: userId,
      role: "admin",
      organizationOwner: true,
      canCreateOrganization: false,
      currentOrganization: {
        orgId,
        name: "North Dock",
        slug: "north-dock",
        role: "admin",
        paused: false,
      },
    });
    expect(requests.map(({ input }) => input)).toEqual([
      "/api/auth/organizations",
    ]);
    expect(requests[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      name: "North Dock",
      timezone: "Asia/Manila",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getSessionStatus clears a paused tab organization and retries without X-Org", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const storage = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      sessionStorage: mockStorage,
      localStorage: mockStorage,
    },
  });
  const headersSent: Array<string | null> = [];
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    headersSent.push(new Headers(init?.headers).get("X-Org"));
    if (calls === 1)
      return Response.json(
        {
          detail: {
            code: "organization_paused",
            message: "This organization is paused.",
          },
        },
        { status: 403 },
      );
    return Response.json({
      authenticated: true,
      user_id: userId,
      setup_required: false,
      organization_id: orgId,
      default_organization_blocked: "organization_paused",
    });
  };
  try {
    setCurrentOrganizationId(orgId);
    await expect(getSessionStatus()).resolves.toMatchObject({
      authenticated: true,
      default_organization_blocked: "organization_paused",
    });
    expect(headersSent).toEqual([orgId, null]);
    expect(currentOrganizationId()).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow)
      Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
