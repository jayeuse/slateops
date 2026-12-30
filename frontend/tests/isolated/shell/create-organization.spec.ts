import { expect, test } from "@playwright/test";

import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  browserTimezone,
  canOfferCreateOrganization,
  createOrganizationErrorMessage,
  isOrganizationOwnedConflict,
  organizationGateCopy,
  validateOrganizationDraft,
} from "../../../src/lib/create-organization";

test("canOfferCreateOrganization allows only non-admin cloud accounts with the server flag", () => {
  const cases = [
    {
      name: "cloud account without own organization",
      identity: {
        deploymentMode: "cloud" as const,
        operator: false,
        canCreateOrganization: true,
      },
      expected: true,
    },
    {
      name: "cloud account that already owns one",
      identity: {
        deploymentMode: "cloud" as const,
        operator: false,
        canCreateOrganization: false,
      },
      expected: false,
    },
    {
      name: "cloud server admin even when flag is true",
      identity: {
        deploymentMode: "cloud" as const,
        operator: true,
        canCreateOrganization: true,
      },
      expected: false,
    },
    {
      name: "on-premise account even when flag is true",
      identity: {
        deploymentMode: "on_premise" as const,
        operator: false,
        canCreateOrganization: true,
      },
      expected: false,
    },
    {
      name: "missing deployment mode defaults to hidden",
      identity: {
        operator: false,
        canCreateOrganization: true,
      },
      expected: false,
    },
    {
      name: "missing identity",
      identity: null,
      expected: false,
    },
  ];
  for (const row of cases) {
    expect(canOfferCreateOrganization(row.identity), row.name).toBe(
      row.expected,
    );
  }
});

test("organizationGateCopy preserves on-premise text and switches copy for cloud empty and paused gates", () => {
  expect(organizationGateCopy([], false)).toEqual({
    kind: "empty",
    title: "No organization yet",
    description:
      "Your account is ready, but it is not part of an organization yet. Join one from an invitation, or ask an administrator to invite you.",
  });

  expect(organizationGateCopy([], true)).toEqual({
    kind: "empty",
    title: "No organization yet",
    description:
      "Create your own organization, or join one from an invitation.",
  });

  expect(
    organizationGateCopy([{ name: "Harbor Ops", paused: true }], false),
  ).toEqual({
    kind: "paused",
    title: "This organization is paused",
    description:
      "Harbor Ops cannot be opened right now. Nothing was deleted. Contact Slate Operations support.",
  });

  expect(
    organizationGateCopy(
      [{ name: "Harbor Ops", paused: true }],
      false,
      "help@example.com",
    ),
  ).toEqual({
    kind: "paused",
    title: "This organization is paused",
    description:
      "Harbor Ops cannot be opened right now. Nothing was deleted. Contact Slate Operations support: help@example.com.",
  });

  expect(
    organizationGateCopy(
      [
        { name: "Harbor Ops", paused: true },
        { name: "Riverside School", paused: true },
      ],
      true,
      "help@example.com",
    ),
  ).toEqual({
    kind: "paused",
    title: "Your organizations are paused",
    description:
      "Harbor Ops and Riverside School cannot be opened right now. Nothing was deleted. Contact Slate Operations support: help@example.com.",
  });

  expect(
    organizationGateCopy(
      [
        { name: "Harbor Ops", paused: true },
        { name: "Riverside School", paused: true },
      ],
      true,
    ),
  ).toEqual({
    kind: "paused",
    title: "Your organizations are paused",
    description:
      "Harbor Ops and Riverside School cannot be opened right now. Nothing was deleted. Contact Slate Operations support.",
  });

  expect(
    organizationGateCopy(
      [
        { name: "Harbor Ops", paused: true },
        { name: "Riverside School", paused: false },
      ],
      false,
    ),
  ).toEqual({
    kind: "choose",
    title: "Choose an organization",
    description:
      "Your account belongs to more than one organization. Choose the one to open in this tab.",
  });
});

test("validateOrganizationDraft requires a trimmed name of 1 to 200 characters and an IANA time zone", () => {
  expect(validateOrganizationDraft("  Harbor Ops  ", "Asia/Manila")).toEqual(
    {},
  );
  expect(validateOrganizationDraft("   ", "UTC")).toEqual({
    name: "Enter an organization name.",
  });
  expect(validateOrganizationDraft("a".repeat(201), "UTC")).toEqual({
    name: "Use at most 200 characters.",
  });
  expect(validateOrganizationDraft("Harbor Ops", "+08:00")).toEqual({
    timezone: "Choose a valid time zone.",
  });
  expect(validateOrganizationDraft("a".repeat(200), "UTC")).toEqual({});
});

test("createOrganization refusal helpers map status codes and detect organization_owned", () => {
  expect(
    isOrganizationOwnedConflict(
      new ApiError(409, "Already owns one", undefined, "organization_owned"),
    ),
  ).toBe(true);
  expect(
    isOrganizationOwnedConflict(
      new ApiError(409, "Other conflict", undefined, "stale_revision"),
    ),
  ).toBe(false);
  expect(
    isOrganizationOwnedConflict(
      new ApiError(403, "Forbidden", undefined, "organization_owned"),
    ),
  ).toBe(false);

  expect(createOrganizationErrorMessage(new ApiError(401, "Expired"))).toBe(
    "Your session expired. Sign in again.",
  );
  expect(createOrganizationErrorMessage(new ApiError(422, "Invalid"))).toBe(
    "Check the name and time zone, then try again.",
  );
  expect(createOrganizationErrorMessage(new ApiError(503, "Down"))).toBe(
    "Organizations cannot be created right now. Try again.",
  );
  expect(createOrganizationErrorMessage(new ApiContractError())).toBe(
    "The server returned an unexpected response. Refresh and try again.",
  );
  expect(createOrganizationErrorMessage(new TypeError("Failed to fetch"))).toBe(
    "Could not connect. Check your connection and try again.",
  );
  expect(createOrganizationErrorMessage(new ApiError(500, "Boom"))).toBe(
    "We could not create the organization. Try again.",
  );
});

test("browserTimezone returns a valid IANA time zone string", () => {
  const zone = browserTimezone();
  expect(zone.length).toBeGreaterThan(0);
  expect(validateOrganizationDraft("Harbor Ops", zone)).toEqual({});
});
