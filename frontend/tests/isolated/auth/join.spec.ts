import { expect, test } from "@playwright/test";

import {
  JOIN_CODE_STORAGE_KEY,
  classifyJoinFailure,
  consumePendingJoinCode,
  hasPendingJoinCode,
  isSafeLogoUrl,
  joinDecisionCopy,
  joinDeclinedMessage,
  joinLimitedMessage,
  joinRoleLabel,
  joinWaitingMessage,
  organizationInitials,
  parseJoinCode,
  writePendingJoinCode,
  type JoinStorage,
} from "../../../src/components/join/join-rules";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  joinWithCode,
  listMyJoinRequests,
  previewJoin,
  removeMyJoinRequest,
} from "../../../src/lib/auth-api";
import { installFetch } from "../access/fixtures";

const orgId = "00000000-0000-4000-8000-000000000102";
const requestId = "00000000-0000-4000-8000-000000000701";
const validCode = "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW";

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers:
      status === 204 ? undefined : { "content-type": "application/json" },
  });
}

function memoryStorage(): JoinStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function fakeHistory() {
  const calls: string[] = [];
  return {
    calls,
    replaceState: (
      _data: unknown,
      _unused: string,
      url?: string | URL | null,
    ) => {
      calls.push(String(url ?? ""));
    },
  };
}

test("parseJoinCode accepts full join links, relative links, fragments, and codes", () => {
  for (const [input, expected] of [
    [`https://app.example.com/join#${validCode}`, validCode],
    [`https://app.example.com/join/#${validCode}`, validCode],
    [`http://127.0.0.1:3000/join#${validCode}`, validCode],
    [`/join#${validCode}`, validCode],
    [`/join/#${validCode}`, validCode],
    [`#${validCode}`, validCode],
    [`  ${validCode}  `, validCode],
  ] as const) {
    expect(parseJoinCode(input), input).toBe(expected);
  }
});

test("parseJoinCode refuses query strings, wrong paths, whitespace, and malformed text", () => {
  for (const input of [
    "",
    "   ",
    `https://app.example.com/other#${validCode}`,
    `https://app.example.com/join?code=${validCode}`,
    `https://app.example.com/join?x=1#${validCode}`,
    "https://app.example.com/join",
    `ftp://app.example.com/join#${validCode}`,
    `?code=${validCode}`,
    `/other#${validCode}`,
    "has spaces",
    "bad/code",
    "bad=code",
    "bad\ncode",
  ]) {
    expect(parseJoinCode(input), input || "(empty)").toBeNull();
  }
});

test("consumePendingJoinCode removes fragment and query immediately and manages tab storage", () => {
  const storage = memoryStorage();
  const history = fakeHistory();

  const first = consumePendingJoinCode(
    { pathname: "/join", search: "?ignored=1", hash: `#${validCode}` },
    history,
    storage,
  );
  expect(first).toBe(validCode);
  expect(history.calls).toEqual(["/join"]);
  expect(storage.data.get(JOIN_CODE_STORAGE_KEY)).toBe(validCode);
  expect(hasPendingJoinCode(storage)).toBe(true);

  const reread = consumePendingJoinCode(
    { pathname: "/join", search: "", hash: "" },
    history,
    storage,
  );
  expect(reread).toBe(validCode);
  expect(history.calls).toEqual(["/join"]);

  const malformed = consumePendingJoinCode(
    { pathname: "/join", search: "", hash: "#bad code!" },
    history,
    storage,
  );
  expect(malformed).toBeNull();
  expect(history.calls).toEqual(["/join", "/join"]);
  expect(storage.data.has(JOIN_CODE_STORAGE_KEY)).toBe(false);
  expect(hasPendingJoinCode(storage)).toBe(false);

  expect(
    writePendingJoinCode(`https://app.example/join#${validCode}`, storage),
  ).toBe(true);
  expect(storage.data.get(JOIN_CODE_STORAGE_KEY)).toBe(validCode);
});

test("join copy, logo safety, initials, and retry wait words follow the contract", () => {
  expect(joinRoleLabel("member")).toBe("Member");
  expect(joinRoleLabel("guest")).toBe("Guest");
  expect(organizationInitials("Harbor Ops")).toBe("HO");
  expect(organizationInitials("Harbor")).toBe("HA");
  expect(organizationInitials("   ")).toBe("?");

  expect(isSafeLogoUrl("/api/workspace/logo")).toBe(true);
  expect(isSafeLogoUrl("https://cdn.example.com/logo.png")).toBe(true);
  expect(isSafeLogoUrl("//evil.example/logo.png")).toBe(false);
  expect(isSafeLogoUrl("http://cdn.example.com/logo.png")).toBe(false);
  expect(isSafeLogoUrl("javascript:alert(1)")).toBe(false);

  expect(
    joinDecisionCopy({
      organization: { name: "Harbor", logo_url: null },
      role: "member",
      approval: true,
    }),
  ).toEqual({
    title: "Join Harbor",
    roleLine: "Role: Member",
    privacyLine: "Administrators of Harbor will see your name and email.",
    approvalLine: "An administrator must approve you first.",
    buttonLabel: "Ask to join",
  });
  expect(
    joinDecisionCopy({
      organization: { name: "Harbor", logo_url: null },
      role: "guest",
      approval: false,
    }),
  ).toEqual({
    title: "Join Harbor",
    roleLine: "Role: Guest",
    privacyLine: "Administrators of Harbor will see your name and email.",
    approvalLine: null,
    buttonLabel: "Join",
  });
  expect(joinWaitingMessage("Harbor")).toBe(
    "Your request waits for an administrator. You see nothing of Harbor before that.",
  );
  expect(joinDeclinedMessage("Harbor")).toBe(
    "Harbor did not accept your request.",
  );
  expect(joinLimitedMessage(null)).toBe(
    "Too many tries. Wait, then try again.",
  );
  expect(joinLimitedMessage(45)).toBe(
    "Too many tries. Wait 1 minute, then try again.",
  );
  expect(joinLimitedMessage(121)).toBe(
    "Too many tries. Wait 3 minutes, then try again.",
  );
});

test("classifyJoinFailure maps invalid, not found, full, limited, signed out, and offline", () => {
  expect(
    classifyJoinFailure(
      new ApiError(
        404,
        "This link does not work. Ask for a new one.",
        undefined,
        "invite_link_invalid",
      ),
    ),
  ).toEqual({
    kind: "invalid",
    message: "This link does not work. Ask for a new one.",
    clearCode: true,
  });
  expect(classifyJoinFailure(new ApiError(404, "Not Found")).kind).toBe(
    "not_found",
  );
  expect(
    classifyJoinFailure(
      new ApiError(
        409,
        "This organization is full.",
        undefined,
        "organization_full",
      ),
    ),
  ).toEqual({
    kind: "full",
    message: "This organization is full.",
    clearCode: false,
  });
  expect(
    classifyJoinFailure(
      new ApiError(429, "Too many tries.", undefined, "join_limited", 120),
    ),
  ).toEqual({
    kind: "limited",
    message: "Too many tries. Wait 2 minutes, then try again.",
    clearCode: false,
  });
  expect(classifyJoinFailure(new ApiError(401, "Unauthorized")).kind).toBe(
    "signed_out",
  );
  expect(classifyJoinFailure(new TypeError("Failed to fetch")).kind).toBe(
    "offline",
  );
  expect(classifyJoinFailure(new ApiError(503, "Unavailable")).kind).toBe(
    "offline",
  );
});

test("join adapters send exact paths and enforce strict response schemas", async () => {
  const validPreview = {
    organization: { name: "Harbor", logo_url: null },
    role: "member",
    approval: true,
    state: "open",
  };
  const validRequests = {
    items: [
      {
        id: requestId,
        organization_name: "Harbor",
        status: "waiting",
        created_at: "2026-12-30T10:00:00Z",
      },
    ],
  };
  const mock = installFetch((input, init) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/auth/join/preview") return json(validPreview);
    if (path === "/api/auth/join")
      return json({ result: "joined", organization_id: orgId });
    if (path === "/api/auth/my-join-requests") return json(validRequests);
    if (
      path === `/api/auth/my-join-requests/${requestId}` &&
      init?.method === "DELETE"
    )
      return json(null, 204);
    return json(null, 404);
  });
  try {
    expect(await previewJoin(validCode)).toEqual(validPreview);
    expect(await joinWithCode(validCode)).toEqual({
      result: "joined",
      organization_id: orgId,
    });
    expect(await listMyJoinRequests()).toEqual(validRequests);
    await removeMyJoinRequest(requestId);
    expect(
      mock.requests.map(({ input, init }) => [
        init?.method ?? "GET",
        String(input),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]),
    ).toEqual([
      ["POST", "/api/auth/join/preview", { code: validCode }],
      ["POST", "/api/auth/join", { code: validCode }],
      ["GET", "/api/auth/my-join-requests", null],
      ["DELETE", `/api/auth/my-join-requests/${requestId}`, null],
    ]);
  } finally {
    mock.restore();
  }

  const badMock = installFetch((input) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/auth/join/preview")
      return json({ ...validPreview, extra: true });
    if (path === "/api/auth/join")
      return json({ result: "waiting", organization_id: orgId });
    return json({ items: [{ ...validRequests.items[0], extra: 1 }] });
  });
  try {
    await expect(previewJoin(validCode)).rejects.toThrow(ApiContractError);
    await expect(joinWithCode(validCode)).rejects.toThrow(ApiContractError);
    await expect(listMyJoinRequests()).rejects.toThrow(ApiContractError);
  } finally {
    badMock.restore();
  }
});
