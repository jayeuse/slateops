import { expect, test } from "@playwright/test";

import {
  disableAccount,
  endAccountLicense,
  endAccountSessions,
  listServerAccounts,
  previewLicenseLevel,
  setAccountLicense,
  updateLicenseLevel,
  type LicenseLevel,
} from "../../../src/components/systems/server/adapters/server-accounts-api";
import {
  LIMIT_NAMES,
  addMonths,
  changedNumbers,
  licenseDatesError,
  licenseNote,
  lowersLevel,
  organizationsAboveText,
  readNumbers,
  serverChangeError,
  serverToday,
} from "../../../src/components/systems/server/server-license-rules";
import { ApiError } from "../../../src/lib/api";
import { wirePagination } from "../../helpers/pagination";
import { installFetch } from "../helpers/fake-fetch";

const accountId = "00000000-0000-4000-8000-000000000321";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const license = {
  level: "office" as const,
  starts: "2026-12-01",
  ends: "2027-01-31",
  own_limits: {},
  revision: 2,
  phase: "active" as const,
};

/** Free with one changed number: 3 people in place of 2. */
const free: LicenseLevel = {
  level: "free",
  name: "Free",
  revision: 1,
  account_count: 4,
  limits: [
    {
      limit: "seats",
      value: 3,
      default_value: 2,
      min_value: 1,
      max_value: 1_000_000,
      can_be_unlimited: false,
    },
    {
      limit: "guests",
      value: null,
      default_value: null,
      min_value: 0,
      max_value: 1_000_000,
      can_be_unlimited: true,
    },
  ],
};

test("a longer license keeps the day of the month, or takes the last day of a shorter month", () => {
  expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
  expect(addMonths("2028-02-29", 12)).toBe("2029-02-28");
});

test("the server counts license days in UTC", () => {
  expect(serverToday(new Date("2026-12-31T23:30:00-05:00"))).toBe("2027-01-01");
});

test("license days must be complete, in order and at most five years ahead", () => {
  const today = "2026-12-30";
  expect(licenseDatesError("2026-12-30", "2026-12-30", today)).toBeNull();
  expect(licenseDatesError("2026-12-30", "2031-12-30", today)).toBeNull();
  expect(licenseDatesError("2026-12-30", "", today)).toBe(
    "Choose the first day and the last day.",
  );
  expect(licenseDatesError("2026-12-30", "2026-12-29", today)).toBe(
    "The last day must be on or after the first day.",
  );
  expect(licenseDatesError("2026-12-30", "2031-12-31", today)).toBe(
    "The last day can be at most 5 years from today.",
  );
});

test("the note under a level says what the license does now", () => {
  const day = (value: string) => value;
  expect(licenseNote(null, day)).toBeNull();
  expect(licenseNote(license, day)).toBe("Until 2027-01-31");
  expect(licenseNote({ ...license, phase: "none" }, day)).toBe(
    "Office from 2026-12-01",
  );
  expect(licenseNote({ ...license, phase: "grace" }, day)).toBe(
    "Ended 2027-01-31, still works for a short time",
  );
  expect(licenseNote({ ...license, phase: "ended" }, day)).toBe(
    "Office ended 2027-01-31",
  );
});

test("typed numbers follow the bounds of each limit, and an empty field is left out", () => {
  expect(readNumbers({ seats: " 1,200 ", guests: "" }, free)).toEqual({
    numbers: { seats: 1200 },
    errors: {},
  });
  expect(readNumbers({ seats: "0", guests: "2.5" }, free)).toEqual({
    numbers: {},
    errors: {
      seats: "Use a number from 1 to 1,000,000.",
      guests: "Use a number from 0 to 1,000,000.",
    },
  });
});

test("only numbers that differ from the starting numbers are saved", () => {
  expect(LIMIT_NAMES.invitation_emails).toBe("Invitation emails in a day");
  expect(changedNumbers({ seats: 2, guests: 10 }, free)).toEqual({
    guests: 10,
  });
});

test("a check runs before a save only when a number goes down", () => {
  expect(lowersLevel({ seats: 5 }, free)).toBe(false);
  // Without a number of its own, the level goes back from 3 to 2 people.
  expect(lowersLevel({}, free)).toBe(true);
  // "No limit" becomes a number.
  expect(lowersLevel({ seats: 3, guests: 10 }, free)).toBe(true);
});

test("the check before a save says how many organizations go above, also when it did not see all", () => {
  const after =
    " In an organization above its limits, members and guests can only read. Nothing is deleted.";
  expect(
    organizationsAboveText({ organizations_above: 0, checked: 9, more: false }),
  ).toBeNull();
  expect(
    organizationsAboveText({ organizations_above: 1, checked: 9, more: false }),
  ).toBe(`1 organization goes above these numbers.${after}`);
  expect(
    organizationsAboveText({
      organizations_above: 3,
      checked: 500,
      more: true,
    }),
  ).toBe(`At least 3 organizations go above these numbers.${after}`);
  expect(
    organizationsAboveText({
      organizations_above: 0,
      checked: 500,
      more: true,
    }),
  ).toBe(
    `None of the first 500 organizations goes above these numbers, but there are more that were not checked.${after}`,
  );
});

test("a refused change says why in plain words", () => {
  const refusal = (status: number, code: string) =>
    new ApiError(status, "refused", { code }, code);
  const words = (caught: unknown) =>
    serverChangeError(caught, "Changed meanwhile.", "Try again.");
  expect(words(refusal(409, "stale_revision"))).toBe("Changed meanwhile.");
  expect(words(refusal(403, "password_invalid"))).toBe(
    "Your password is not correct.",
  );
  expect(words(refusal(429, "password_rate_limited"))).toBe(
    "Too many tries. Wait a few minutes, then try again.",
  );
  expect(words(refusal(409, "account_owns_organization"))).toBe(
    "This account owns an open organization. Pause the organization first.",
  );
  expect(words(new ApiError(404, "Not Found"))).toBe(
    "This account does not exist any more.",
  );
  expect(words(new ApiError(503, "down"))).toBe("Try again.");
  expect(words(new TypeError("offline"))).toBe("Try again.");
});

test("the account list sends its filters and leaves out empty ones", async () => {
  const mock = installFetch(() =>
    json({
      items: [],
      pagination: wirePagination({ limit: 25, count: 0, total: 0 }),
    }),
  );
  try {
    await listServerAccounts({
      limit: 25,
      offset: 0,
      search: "",
      level: "free",
      sort_by: "email",
      sort_order: "asc",
    });
    expect(mock.paths).toEqual([
      "/api/server/accounts?limit=25&offset=0&level=free&sort_by=email&sort_order=asc",
    ]);
  } finally {
    mock.restore();
  }
});

test("each account and level change goes to its own route with the password", async () => {
  const mock = installFetch((input) => {
    const path = String(input);
    if (path.endsWith("/disable"))
      return json({ id: accountId, status: "disabled", revoked_sessions: 2 });
    if (path.endsWith("/end-sessions"))
      return json({ id: accountId, revoked_sessions: 2 });
    if (path.includes("/preview"))
      return json({ organizations_above: 1, checked: 4, more: false });
    if (path.startsWith("/api/server/license-levels/")) return json(free);
    return path.endsWith("/license") &&
      mock.requests.at(-1)?.init?.method === "DELETE"
      ? new Response(null, { status: 204 })
      : json(license);
  });
  const password = "synthetic password";
  try {
    await setAccountLicense(accountId, {
      level: "office",
      starts: "2026-12-01",
      ends: "2027-01-31",
      own_limits: { seats: 7 },
      revision: null,
      password,
    });
    await endAccountLicense(accountId, { revision: 2, password });
    await disableAccount(accountId, { reason: "Asked for it", password });
    await endAccountSessions(accountId, { password });
    await previewLicenseLevel("free", { seats: 2 });
    await updateLicenseLevel("free", {
      limits: { seats: 2 },
      revision: 1,
      password,
    });
    expect(
      mock.requests.map(({ input, init }) => [
        init?.method ?? "GET",
        String(input),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]),
    ).toEqual([
      [
        "PUT",
        `/api/server/accounts/${accountId}/license`,
        {
          level: "office",
          starts: "2026-12-01",
          ends: "2027-01-31",
          own_limits: { seats: 7 },
          revision: null,
          password,
        },
      ],
      [
        "DELETE",
        `/api/server/accounts/${accountId}/license`,
        { revision: 2, password },
      ],
      [
        "POST",
        `/api/server/accounts/${accountId}/disable`,
        { reason: "Asked for it", password },
      ],
      ["POST", `/api/server/accounts/${accountId}/end-sessions`, { password }],
      ["GET", "/api/server/license-levels/free/preview?seats=2", null],
      [
        "PUT",
        "/api/server/license-levels/free",
        { limits: { seats: 2 }, revision: 1, password },
      ],
    ]);
  } finally {
    mock.restore();
  }
});
