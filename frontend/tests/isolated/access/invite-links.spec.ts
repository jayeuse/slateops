import { expect, test } from "@playwright/test";

import {
  approveJoinRequest,
  createInviteLink,
  declineJoinRequest,
  listInviteLinks,
  listJoinRequests,
  turnOffInviteLink,
} from "../../../src/components/systems/access/adapters/invite-links-api";
import {
  INVITE_LINKS_FULL_MESSAGE,
  REQUEST_ENDED_MESSAGE,
  inviteLinkErrorMessage,
  inviteLinkStatusWord,
  inviteLinkUsesText,
  joinRequestReasonText,
  shouldRefreshInviteLinks,
  validateInviteLinkDraft,
} from "../../../src/components/systems/access/helpers/invite-links";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import { installFetch } from "./fixtures";

const linkId = "00000000-0000-4000-8000-000000000801";
const makerId = "00000000-0000-4000-8000-000000000802";
const requestId = "00000000-0000-4000-8000-000000000803";
const now = new Date("2026-12-30T12:00:00Z");

const sampleLink = {
  id: linkId,
  note: "Sales team",
  role: "member" as const,
  approval: true,
  ends_at: "2027-01-06T12:00:00Z",
  max_uses: 25,
  uses: 3,
  guest_access_ends_at: null,
  maker: { id: makerId, name: "Maya Chen" },
  status: "active" as const,
  created_at: "2026-12-30T12:00:00Z",
};

const sampleRequest = {
  id: requestId,
  name: "Ana Reyes",
  email: "ana@example.com",
  role: "member" as const,
  note: "Sales team",
  reason: "approval" as const,
  created_at: "2026-12-30T12:05:00Z",
};

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers:
      status === 204 ? undefined : { "content-type": "application/json" },
  });
}

test("status, uses, and reason labels use plain words", () => {
  expect(inviteLinkStatusWord("active")).toBe("Active");
  expect(inviteLinkStatusWord("ended")).toBe("Ended");
  expect(inviteLinkStatusWord("full")).toBe("Full");
  expect(inviteLinkStatusWord("off")).toBe("Off");
  expect(inviteLinkUsesText(3, 25)).toBe("3 of 25");
  expect(joinRequestReasonText("approval")).toBe("Needs approval");
  expect(joinRequestReasonText("guest")).toBe("Guest using a member link");
  expect(joinRequestReasonText("removed")).toBe("Left or removed before");
  expect(joinRequestReasonText("paused")).toBe("Membership is disabled");
});

test("validateInviteLinkDraft enforces defaults, bounds, and guest end dates", () => {
  const member = validateInviteLinkDraft(
    {
      note: "  Sales team  ",
      role: "member",
      approval: true,
      days: "7",
      maxUses: "25",
      guestEndsOn: "2027-01-31",
    },
    now,
  );
  expect(member).toEqual({
    errors: {},
    payload: {
      note: "Sales team",
      role: "member",
      approval: true,
      days: 7,
      max_uses: 25,
      guest_access_ends_at: null,
    },
  });

  const guest = validateInviteLinkDraft(
    {
      note: "Auditors",
      role: "guest",
      approval: false,
      days: "14",
      maxUses: "5",
      guestEndsOn: "2027-01-31",
    },
    now,
  );
  expect(guest).toEqual({
    errors: {},
    payload: {
      note: "Auditors",
      role: "guest",
      approval: false,
      days: 14,
      max_uses: 5,
      guest_access_ends_at: "2027-01-31T23:59:59Z",
    },
  });

  const invalid = validateInviteLinkDraft(
    {
      note: "x".repeat(101),
      role: "guest",
      approval: true,
      days: "31",
      maxUses: "101",
      guestEndsOn: "2026-12-29",
    },
    now,
  );
  expect(invalid.payload).toBeNull();
  expect(invalid.errors).toEqual({
    note: "Use at most 100 characters.",
    days: "Use a whole number from 1 to 30.",
    maxUses: "Use a whole number from 1 to 100.",
    guestEndsOn: "Choose a date after today.",
  });

  const tooFar = validateInviteLinkDraft(
    {
      note: "",
      role: "guest",
      approval: true,
      days: "1",
      maxUses: "1",
      guestEndsOn: "2028-01-05",
    },
    now,
  );
  expect(tooFar.payload).toBeNull();
  expect(tooFar.errors.guestEndsOn).toBe("Choose a date within 365 days.");
});

test("error messages preserve server people-limit text and map known conflicts", () => {
  expect(
    inviteLinkErrorMessage(
      new ApiError(409, "full", undefined, "invite_links_full"),
      "Fallback",
    ),
  ).toBe(INVITE_LINKS_FULL_MESSAGE);
  expect(
    inviteLinkErrorMessage(
      new ApiError(409, "ended", undefined, "request_ended"),
      "Fallback",
    ),
  ).toBe(REQUEST_ENDED_MESSAGE);
  expect(
    inviteLinkErrorMessage(
      new ApiError(
        409,
        "Your plan allows 25 people. Upgrade to add more.",
        undefined,
        "people_limit_reached",
      ),
      "Fallback",
      { preferServerConflict: true },
    ),
  ).toBe("Your plan allows 25 people. Upgrade to add more.");
  expect(inviteLinkErrorMessage(new ApiError(422, "bad"), "Fallback")).toBe(
    "Check the note, days, people, and end date.",
  );
  expect(inviteLinkErrorMessage(new ApiError(404, "missing"), "Fallback")).toBe(
    "This item does not exist anymore.",
  );
});

test("shouldRefreshInviteLinks matches resync and relevant entities", () => {
  expect(shouldRefreshInviteLinks({ type: "resync" })).toBe(true);
  for (const entity of [
    "organization_invite_links",
    "organization_join_requests",
    "users",
    "memberships",
  ]) {
    expect(shouldRefreshInviteLinks({ type: "invalidate", entity })).toBe(true);
  }
  expect(
    shouldRefreshInviteLinks({ type: "invalidate", entity: "records" }),
  ).toBe(false);
});

test("invite link adapters call exact paths and enforce strict schemas", async () => {
  const mock = installFetch((input, init) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/auth/invite-links" && init?.method === "POST") {
      return json(
        {
          url: "https://app.example.com/join#aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW",
          item: sampleLink,
        },
        201,
      );
    }
    if (path === "/api/auth/invite-links") {
      return json({ items: [sampleLink] });
    }
    if (path === `/api/auth/invite-links/${linkId}/turn-off`) {
      return json(null, 204);
    }
    if (path === "/api/auth/join-requests") {
      return json({ items: [sampleRequest] });
    }
    if (
      path === `/api/auth/join-requests/${requestId}/approve` ||
      path === `/api/auth/join-requests/${requestId}/decline`
    ) {
      return json(null, 204);
    }
    return json(null, 404);
  });
  try {
    expect(await listInviteLinks()).toEqual({ items: [sampleLink] });
    expect(
      await createInviteLink({
        note: "Sales team",
        role: "member",
        approval: true,
        days: 7,
        max_uses: 25,
        guest_access_ends_at: null,
      }),
    ).toEqual({
      url: "https://app.example.com/join#aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW",
      item: sampleLink,
    });
    await turnOffInviteLink(linkId);
    expect(await listJoinRequests()).toEqual({ items: [sampleRequest] });
    await approveJoinRequest(requestId);
    await declineJoinRequest(requestId);
    expect(
      mock.requests.map(({ input, init }) => [
        init?.method ?? "GET",
        String(input),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]),
    ).toEqual([
      ["GET", "/api/auth/invite-links", null],
      [
        "POST",
        "/api/auth/invite-links",
        {
          note: "Sales team",
          role: "member",
          approval: true,
          days: 7,
          max_uses: 25,
          guest_access_ends_at: null,
        },
      ],
      ["POST", `/api/auth/invite-links/${linkId}/turn-off`, null],
      ["GET", "/api/auth/join-requests", null],
      ["POST", `/api/auth/join-requests/${requestId}/approve`, null],
      ["POST", `/api/auth/join-requests/${requestId}/decline`, null],
    ]);
  } finally {
    mock.restore();
  }

  const badMock = installFetch((input) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/auth/invite-links")
      return json({ items: [{ ...sampleLink, role: "admin" }] });
    return json({ items: [{ ...sampleRequest, reason: "other" }] });
  });
  try {
    await expect(listInviteLinks()).rejects.toThrow(ApiContractError);
    await expect(listJoinRequests()).rejects.toThrow(ApiContractError);
  } finally {
    badMock.restore();
  }
});
