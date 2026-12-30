import { expect, test } from "@playwright/test";

import {
  listServerOrganizations,
  pauseOrganization,
  resumeOrganization,
} from "../../../src/components/systems/server/adapters/server-organizations-api";
import {
  guestCountText,
  isDialogErrorHandledByOrganizationRules,
  isOrganizationStateConflict,
  organizationChangeError,
  pausedNote,
} from "../../../src/components/systems/server/server-organization-rules";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import { wirePagination } from "../../helpers/pagination";
import { installFetch } from "../helpers/fake-fetch";

const organizationId = "00000000-0000-4000-8000-000000000801";
const ownerId = "00000000-0000-4000-8000-000000000811";
const password = "synthetic password";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const activeRow = {
  id: organizationId,
  name: "Reyes Trading",
  status: "active" as const,
  paused_at: null,
  pause_reason: null,
  owner: {
    id: ownerId,
    email: "ana@example.test",
    display_name: "Ana Reyes",
  },
  level: "office" as const,
  people: 9,
  guests: 2,
  last_activity_at: "2026-12-29T08:30:00Z",
  created_at: "2026-12-01T00:00:00Z",
};

test("the pause note and guest count use plain words and omit empty parts", () => {
  const day = (value: string) =>
    value.startsWith("2026-12-30") ? "Dec 30, 2026" : value;
  expect(
    pausedNote({ status: "active", paused_at: null, pause_reason: null }, day),
  ).toBeNull();
  expect(
    pausedNote(
      {
        status: "paused",
        paused_at: "2026-12-30T10:00:00Z",
        pause_reason: "Unpaid invoice",
      },
      day,
    ),
  ).toBe("Paused Dec 30, 2026 · Unpaid invoice");
  expect(
    pausedNote(
      {
        status: "paused",
        paused_at: "2026-12-30T10:00:00Z",
        pause_reason: "   ",
      },
      day,
    ),
  ).toBe("Paused Dec 30, 2026");
  expect(
    pausedNote(
      {
        status: "paused",
        paused_at: null,
        pause_reason: "Abuse report",
      },
      day,
    ),
  ).toBe("Paused · Abuse report");

  expect(guestCountText(0)).toBeNull();
  expect(guestCountText(1)).toBe("1 guest");
  expect(guestCountText(4)).toBe("4 guests");
});

test("refused pause and resume answers explain the conflict, missing row, and password failures", () => {
  const refusal = (status: number, code?: string) =>
    new ApiError(status, "refused", code ? { code } : undefined, code);

  expect(isOrganizationStateConflict(refusal(409, "organization_state"))).toBe(
    true,
  );
  expect(isOrganizationStateConflict(refusal(409, "owner_disabled"))).toBe(
    false,
  );
  expect(isDialogErrorHandledByOrganizationRules(refusal(404))).toBe(true);
  expect(isDialogErrorHandledByOrganizationRules(refusal(422))).toBe(true);
  expect(
    isDialogErrorHandledByOrganizationRules(refusal(403, "password_invalid")),
  ).toBe(false);

  expect(
    organizationChangeError(
      refusal(409, "organization_state"),
      "pause",
      "Try again.",
    ),
  ).toBe("This organization is already paused. The list was updated.");
  expect(
    organizationChangeError(
      refusal(409, "organization_state"),
      "resume",
      "Try again.",
    ),
  ).toBe("This organization is not paused. The list was updated.");
  expect(
    organizationChangeError(
      refusal(409, "owner_disabled"),
      "resume",
      "Try again.",
    ),
  ).toBe("Turn on the owner's account first.");
  expect(
    organizationChangeError(
      refusal(403, "password_invalid"),
      "pause",
      "Try again.",
    ),
  ).toBe("Your password is not correct.");
  expect(
    organizationChangeError(
      refusal(429, "password_rate_limited"),
      "resume",
      "Try again.",
    ),
  ).toBe("Too many tries. Wait a few minutes, then try again.");
  expect(
    organizationChangeError(
      refusal(503, "password_unavailable"),
      "pause",
      "Try again.",
    ),
  ).toBe(
    "Your password could not be checked right now. Try again in a minute.",
  );
  expect(organizationChangeError(refusal(404), "pause", "Try again.")).toBe(
    "This organization does not exist any more.",
  );
  expect(organizationChangeError(refusal(422), "pause", "Try again.")).toBe(
    "Write a reason from 1 to 500 characters.",
  );
  expect(organizationChangeError(refusal(500), "resume", "Try again.")).toBe(
    "Try again.",
  );
  expect(
    organizationChangeError(new TypeError("offline"), "pause", "Try again."),
  ).toBe("Try again.");
});

test("the organization list sends its filters, omits empty ones, and rejects unexpected fields", async () => {
  const mock = installFetch((input) => {
    const path = String(input);
    if (path.includes("search=extra"))
      return json({
        items: [{ ...activeRow, unexpected: true }],
        pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      });
    return json({
      items: [activeRow],
      pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
    });
  });
  try {
    const page = await listServerOrganizations({
      limit: 25,
      offset: 0,
      search: "",
      status: "paused",
      level: "office",
      sort_by: "name",
      sort_order: "asc",
    });
    expect(page.items).toEqual([activeRow]);
    expect(mock.paths).toEqual([
      "/api/server/organizations?limit=25&offset=0&status=paused&level=office&sort_by=name&sort_order=asc",
    ]);

    await expect(
      listServerOrganizations({
        limit: 25,
        offset: 0,
        search: "extra",
        sort_by: "created_at",
        sort_order: "desc",
      }),
    ).rejects.toThrow(ApiContractError);
  } finally {
    mock.restore();
  }
});

test("pause and resume post to their own routes with exact bodies and reject malformed responses", async () => {
  let badResponse = false;
  const mock = installFetch((input) => {
    const path = String(input);
    if (path.endsWith("/pause")) {
      return json(
        badResponse
          ? {
              id: organizationId,
              status: "active",
              paused_at: "2026-12-30T10:00:00Z",
            }
          : {
              id: organizationId,
              status: "paused",
              paused_at: "2026-12-30T10:00:00Z",
            },
      );
    }
    if (path.endsWith("/resume")) {
      return json(
        badResponse
          ? {
              id: organizationId,
              status: "active",
              paused_at: "2026-12-30T10:00:00Z",
            }
          : {
              id: organizationId,
              status: "active",
              paused_at: null,
            },
      );
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  try {
    const paused = await pauseOrganization(organizationId, {
      reason: "Payment overdue",
      password,
    });
    expect(paused).toEqual({
      id: organizationId,
      status: "paused",
      paused_at: "2026-12-30T10:00:00Z",
    });

    const resumed = await resumeOrganization(organizationId, { password });
    expect(resumed).toEqual({
      id: organizationId,
      status: "active",
      paused_at: null,
    });

    expect(
      mock.requests.map(({ input, init }) => [
        init?.method ?? "GET",
        String(input),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]),
    ).toEqual([
      [
        "POST",
        `/api/server/organizations/${organizationId}/pause`,
        { reason: "Payment overdue", password },
      ],
      [
        "POST",
        `/api/server/organizations/${organizationId}/resume`,
        { password },
      ],
    ]);

    badResponse = true;
    await expect(
      pauseOrganization(organizationId, {
        reason: "Payment overdue",
        password,
      }),
    ).rejects.toThrow(ApiContractError);
    await expect(
      resumeOrganization(organizationId, { password }),
    ).rejects.toThrow(ApiContractError);
  } finally {
    mock.restore();
  }
});
