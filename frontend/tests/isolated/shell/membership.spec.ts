import { expect, test } from "@playwright/test";

import { ApiError } from "../../../src/lib/api";
import {
  acceptOwnerOffer,
  cancelOwnerOffer,
  createOwnerOffer,
  getOwnerOffer,
  leaveOrganization,
  type OwnerOfferResponse,
} from "../../../src/components/systems/platform/adapters/owner-api";
import {
  candidateOfferDeadline,
  candidateOfferHeadline,
  candidateOfferLimitsSentence,
  eligibleOwnerOptions,
  membershipErrorMessage,
  membershipRoleWord,
  ownerOfferStatusSentence,
} from "../../../src/components/settings/domain/membership";
import type { AccessUser } from "../../../src/components/systems/access/state/api-contracts";
import { installFetch } from "../helpers/fake-fetch";

// Pure rules and wire adapter for "This organization" in Account settings
// (docs/specs/cloud-accounts.md, O3, O4, O5, P5, P6).

const ownerId = "00000000-0000-4000-8000-000000000001";
const candidateId = "00000000-0000-4000-8000-000000000002";
const guestId = "00000000-0000-4000-8000-000000000003";
const disabledId = "00000000-0000-4000-8000-000000000004";
const deletedId = "00000000-0000-4000-8000-000000000005";
const adminId = "00000000-0000-4000-8000-000000000006";
const stamp = "2026-12-30T08:00:00Z";
const expiresAt = "2027-01-06T08:00:00Z";
const day = (value: string) =>
  value === expiresAt ? "Jan 6, 2027" : `<${value}>`;

const ownerWithOffer: OwnerOfferResponse = {
  owner: true,
  offer: {
    person: { id: candidateId, name: "Ben Cruz" },
    for_you: false,
    expires_at: expiresAt,
    plan: null,
  },
};

const candidateWithLimits: OwnerOfferResponse = {
  owner: false,
  offer: {
    person: { id: ownerId, name: "Ana Reyes" },
    for_you: true,
    expires_at: expiresAt,
    plan: {
      level: "free",
      name: "Free",
      above: [
        { limit: "seats", used: 20, allowed: 2 },
        { limit: "guests", used: 3, allowed: 0 },
      ],
    },
  },
};

function makeUser(
  overrides: Partial<AccessUser> & { id: string; username: string },
): AccessUser {
  return {
    email: `${overrides.username}@example.test`,
    status: "active",
    role: "member",
    display_name: null,
    job_title: null,
    sponsor_user_id: null,
    expires_at: null,
    invitation_sent_at: null,
    created_at: stamp,
    updated_at: stamp,
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
    ...overrides,
  };
}

test("role words show Owner when owner is true and the membership role otherwise", () => {
  expect(membershipRoleWord("admin", true)).toBe("Owner");
  expect(membershipRoleWord("member", true)).toBe("Owner");
  expect(membershipRoleWord("admin", false)).toBe("Administrator");
  expect(membershipRoleWord("member", false)).toBe("Member");
  expect(membershipRoleWord("guest", false)).toBe("Guest");
});

test("offer sentences handle the owner view and candidate views with and without limits", () => {
  expect(ownerOfferStatusSentence(ownerWithOffer.offer!, day)).toBe(
    "Offered to Ben Cruz until Jan 6, 2027.",
  );
  expect(candidateOfferHeadline(candidateWithLimits.offer!)).toBe(
    "Ana Reyes offers you this organization.",
  );
  expect(
    candidateOfferDeadline(expiresAt, candidateWithLimits.offer!.plan!, day),
  ).toBe("Answer before Jan 6, 2027. Your plan, Free, then counts for it.");
  expect(candidateOfferLimitsSentence([])).toBeNull();
  expect(
    candidateOfferLimitsSentence(candidateWithLimits.offer!.plan!.above),
  ).toBe(
    "It goes above your plan: people (administrators and members) 20 of 2, guests 3 of 0. Members and guests can then only read until it fits or you get a higher plan.",
  );
});

test("eligible owner options keep active administrators and members except the owner", () => {
  const options = eligibleOwnerOptions(
    [
      makeUser({
        id: ownerId,
        username: "ana",
        display_name: "Ana Reyes",
        role: "admin",
      }),
      makeUser({
        id: candidateId,
        username: "ben",
        display_name: "Ben Cruz",
        role: "member",
      }),
      makeUser({
        id: adminId,
        username: "carol",
        display_name: "Carol Lim",
        role: "admin",
      }),
      makeUser({
        id: guestId,
        username: "gus",
        display_name: "Gus Guest",
        role: "guest",
      }),
      makeUser({
        id: disabledId,
        username: "dan",
        display_name: "Dan Paused",
        status: "disabled",
      }),
      makeUser({
        id: deletedId,
        username: "eve",
        display_name: "Eve Removed",
        is_deleted: true,
      }),
    ],
    ownerId,
  );
  expect(options).toEqual([
    { value: candidateId, label: "Ben Cruz", description: "Member" },
    { value: adminId, label: "Carol Lim", description: "Administrator" },
  ]);
});

const errorCases = [
  {
    name: "wrong password",
    error: new ApiError(
      403,
      "Invalid",
      { code: "password_invalid" },
      "password_invalid",
    ),
    context: "send" as const,
    expected: "Your password is not correct.",
  },
  {
    name: "rate limited password",
    error: new ApiError(
      429,
      "Rate limited",
      { code: "password_rate_limited" },
      "password_rate_limited",
    ),
    context: "send" as const,
    expected: "Too many tries. Wait a few minutes, then try again.",
  },
  {
    name: "password unavailable",
    error: new ApiError(
      503,
      "Unavailable",
      { code: "password_unavailable" },
      "password_unavailable",
    ),
    context: "send" as const,
    expected: "Your password cannot be checked right now. Try again.",
  },
  {
    name: "not the owner",
    error: new ApiError(
      403,
      "Owner required",
      { code: "owner_required" },
      "owner_required",
    ),
    context: "send" as const,
    expected: "Only the owner can give this organization to another person.",
  },
  {
    name: "ineligible candidate",
    error: new ApiError(
      409,
      "Ineligible",
      { code: "owner_offer_person" },
      "owner_offer_person",
    ),
    context: "send" as const,
    expected:
      "This person cannot become the owner. They must be an active member and own no other organization.",
  },
  {
    name: "already owns an organization",
    error: new ApiError(
      409,
      "Owned",
      { code: "organization_owned" },
      "organization_owned",
    ),
    context: "offer" as const,
    expected: "You already own an organization. Give that one away first.",
  },
  {
    name: "owner cannot leave",
    error: new ApiError(
      409,
      "Owner cannot leave",
      { code: "owner_cannot_leave" },
      "owner_cannot_leave",
    ),
    context: "leave" as const,
    expected: "Give the organization to another person first.",
  },
  {
    name: "ended offer on accept or decline",
    error: new ApiError(404, "Not Found"),
    context: "offer" as const,
    expected: "This offer has ended.",
  },
  {
    name: "unexpected failure uses fallback",
    error: new Error("network"),
    context: "offer" as const,
    expected: "Fallback message.",
  },
];

for (const row of errorCases) {
  test(`membership error words: ${row.name}`, () => {
    expect(
      membershipErrorMessage(row.error, "Fallback message.", row.context),
    ).toBe(row.expected);
  });
}

test("owner offer adapter validates strictly and calls the literal routes", async () => {
  let reply: Response = new Response(JSON.stringify(candidateWithLimits), {
    headers: { "Content-Type": "application/json" },
  });
  const mock = installFetch(() => reply.clone());
  try {
    await expect(getOwnerOffer()).resolves.toEqual(candidateWithLimits);
    reply = Response.json(ownerWithOffer);
    await expect(getOwnerOffer()).resolves.toEqual(ownerWithOffer);
    reply = Response.json({ owner: false, offer: null });
    await expect(getOwnerOffer()).resolves.toEqual({
      owner: false,
      offer: null,
    });

    // Reject candidate offer without plan, owner offer with plan, owner receiving offer, and unknown fields.
    for (const invalid of [
      {
        owner: false,
        offer: { ...candidateWithLimits.offer!, plan: null },
      },
      {
        owner: true,
        offer: {
          ...ownerWithOffer.offer!,
          plan: candidateWithLimits.offer!.plan,
        },
      },
      {
        owner: true,
        offer: candidateWithLimits.offer,
      },
      {
        owner: false,
        offer: null,
        extra: true,
      },
      {
        owner: false,
        offer: {
          ...candidateWithLimits.offer!,
          plan: { ...candidateWithLimits.offer!.plan!, level: "desk" },
        },
      },
    ]) {
      reply = Response.json(invalid);
      await expect(getOwnerOffer()).rejects.toThrow();
    }

    reply = Response.json(ownerWithOffer, { status: 201 });
    await expect(
      createOwnerOffer(candidateId, "correct-horse"),
    ).resolves.toEqual(ownerWithOffer);
    expect(mock.requests.at(-1)?.init?.method).toBe("POST");
    expect(mock.requests.at(-1)?.init?.body).toBe(
      JSON.stringify({ user_id: candidateId, password: "correct-horse" }),
    );

    reply = new Response(null, { status: 204 });
    await expect(cancelOwnerOffer()).resolves.toBeNull();
    await expect(acceptOwnerOffer()).resolves.toBeNull();
    await expect(leaveOrganization()).resolves.toBeNull();

    expect(
      mock.requests
        .slice(-4)
        .map(({ input, init }) => [
          new URL(String(input), "http://settings.invalid").pathname,
          init?.method ?? "GET",
        ]),
    ).toEqual([
      ["/api/auth/owner-offer", "POST"],
      ["/api/auth/owner-offer", "DELETE"],
      ["/api/auth/owner-offer/accept", "POST"],
      ["/api/auth/leave-organization", "POST"],
    ]);
  } finally {
    mock.restore();
  }
});
