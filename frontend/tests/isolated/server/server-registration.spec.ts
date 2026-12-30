import { expect, test } from "@playwright/test";

import {
  createRegistrationCode,
  endRegistrationCode,
  getServerRegistration,
  updateServerRegistration,
} from "../../../src/components/systems/server/adapters/server-registration-api";
import {
  STALE_REGISTRATION_MESSAGE,
  codeEndDateIso,
  codeStatusWord,
  codeUsesText,
  draftFromRegistration,
  isRegistrationSettingsAlertError,
  registrationCodeError,
  registrationSettingsDirty,
  registrationSettingsError,
  registrationSettingsPayload,
  utcDateOffset,
  utcDayText,
  validateNewCodeDraft,
  validateRegistrationSettings,
} from "../../../src/components/systems/server/server-registration-rules";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import { installFetch } from "../helpers/fake-fetch";

const codeId = "00000000-0000-4000-8000-000000000601";
const password = "synthetic password";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const codeItem = {
  id: codeId,
  note: "Friends",
  ends_at: "2027-01-31T23:59:59Z",
  max_uses: 10,
  uses: 4,
  status: "active" as const,
  created_at: "2026-12-30T08:00:00Z",
};

const snapshot = {
  mode: "code" as const,
  support_email: "help@example.com",
  terms_url: "https://example.com/terms",
  terms_version: "2027-01",
  revision: 3,
  email_ready: true,
  codes: [codeItem],
  days: [{ day: "2026-12-30", started: 3, finished: 2, refused: 1 }],
};

test("code status words and uses text stay plain and formatted", () => {
  expect(codeUsesText(4, 10)).toBe("4 of 10");
  expect(codeUsesText(1000, 1000)).toBe("1,000 of 1,000");
  expect(codeStatusWord("active")).toBe("Active");
  expect(codeStatusWord("ended")).toBe("Ended");
  expect(codeStatusWord("expired")).toBe("Expired");
  expect(codeStatusWord("used_up")).toBe("Used up");
});

test("registration settings validation checks email, terms pairing, https, open mode, and email setup", () => {
  const saved = draftFromRegistration(snapshot);
  expect(
    registrationSettingsDirty(saved, {
      ...saved,
      supportEmail: " help@example.com ",
    }),
  ).toBe(false);
  expect(registrationSettingsDirty(saved, { ...saved, mode: "open" })).toBe(
    true,
  );
  expect(validateRegistrationSettings(saved, true)).toEqual({});

  expect(
    validateRegistrationSettings(
      {
        mode: "code",
        supportEmail: "invalid",
        termsUrl: "http://example.com/terms",
        termsVersion: "",
      },
      false,
    ),
  ).toEqual({
    supportEmail: "Enter a valid email address.",
    termsUrl: "Use an address that starts with https://.",
    termsVersion: "Enter the terms version too.",
    mode: "Set up email before opening registration.",
  });

  expect(
    validateRegistrationSettings(
      { mode: "open", supportEmail: "", termsUrl: "", termsVersion: "" },
      true,
    ),
  ).toEqual({
    mode: "Give the address and the version of the terms first.",
  });

  expect(
    validateRegistrationSettings(
      { mode: "closed", supportEmail: "", termsUrl: "", termsVersion: "" },
      false,
    ),
  ).toEqual({});

  expect(
    validateRegistrationSettings(
      {
        mode: "code",
        supportEmail: "",
        termsUrl: "https://example.com/terms",
        termsVersion: "a".repeat(50),
      },
      true,
    ),
  ).toEqual({});

  expect(
    validateRegistrationSettings(
      {
        mode: "code",
        supportEmail: "",
        termsUrl: "https://example.com/terms",
        termsVersion: "a".repeat(51),
      },
      true,
    ),
  ).toEqual({
    termsVersion: "Use at most 50 characters.",
  });

  expect(
    registrationSettingsPayload(
      { mode: "closed", supportEmail: "  ", termsUrl: "", termsVersion: "" },
      3,
      password,
    ),
  ).toEqual({
    mode: "closed",
    support_email: null,
    terms_url: null,
    terms_version: null,
    revision: 3,
    password,
  });
});

test("new code validation checks calendar dates, bounds, and note length", () => {
  const now = new Date("2026-12-30T12:00:00Z");
  expect(utcDateOffset(1, now)).toBe("2026-12-31");
  expect(codeEndDateIso("2027-01-31")).toBe("2027-01-31T23:59:59Z");
  expect(codeEndDateIso("2026-02-30")).toBeNull();
  // The table shows the chosen day in every time zone.
  expect(utcDayText("2027-01-31T23:59:59Z")).toBe("Jan 31, 2027");
  expect(utcDayText("2027-02-01T07:59:59+08:00")).toBe("Jan 31, 2027");
  expect(utcDayText("2027-01-31")).toBe("Jan 31, 2027");

  expect(
    validateNewCodeDraft(
      { note: "  Beta cohort  ", endsOn: "2027-01-31", maxUses: "25" },
      now,
    ),
  ).toEqual({
    errors: {},
    payload: {
      note: "Beta cohort",
      ends_at: "2027-01-31T23:59:59Z",
      max_uses: 25,
    },
  });

  expect(
    validateNewCodeDraft(
      { note: "a".repeat(101), endsOn: "2026-12-29", maxUses: "0" },
      now,
    ).errors,
  ).toEqual({
    note: "Use at most 100 characters.",
    endsOn: "Choose a date after today.",
    maxUses: "Use a whole number from 1 to 1,000.",
  });

  expect(
    validateNewCodeDraft(
      { note: "", endsOn: "2028-01-01", maxUses: "1001" },
      now,
    ).errors,
  ).toEqual({
    endsOn: "Choose a date within 365 days.",
    maxUses: "Use a whole number from 1 to 1,000.",
  });
});

test("registration settings and code errors map every server refusal", () => {
  const refusal = (status: number, code?: string) =>
    new ApiError(status, "refused", code ? { code } : undefined, code);

  expect(
    isRegistrationSettingsAlertError(refusal(409, "email_not_configured")),
  ).toBe(true);
  expect(isRegistrationSettingsAlertError(refusal(409, "terms_required"))).toBe(
    true,
  );
  expect(
    isRegistrationSettingsAlertError(refusal(503, "password_unavailable")),
  ).toBe(true);
  expect(
    isRegistrationSettingsAlertError(refusal(403, "password_invalid")),
  ).toBe(false);

  expect(registrationSettingsError(refusal(409, "stale_revision"))).toBe(
    STALE_REGISTRATION_MESSAGE,
  );
  expect(registrationSettingsError(refusal(409, "email_not_configured"))).toBe(
    "Set up email before opening registration.",
  );
  expect(registrationSettingsError(refusal(409, "terms_required"))).toBe(
    "Give the address and the version of the terms first.",
  );
  expect(registrationSettingsError(refusal(403, "password_invalid"))).toBe(
    "Your password is not correct.",
  );
  expect(registrationSettingsError(refusal(429, "password_rate_limited"))).toBe(
    "Too many tries. Wait a few minutes, then try again.",
  );
  expect(registrationSettingsError(refusal(503, "password_unavailable"))).toBe(
    "Your password could not be checked right now. Try again in a minute.",
  );
  expect(registrationSettingsError(refusal(422))).toBe(
    "Check the support address and terms.",
  );
  expect(registrationSettingsError(new TypeError("offline"))).toBe(
    "Registration settings could not be saved. Try again.",
  );

  expect(registrationCodeError(refusal(422), "Fallback.")).toBe(
    "Check the note, end date, and maximum uses.",
  );
  expect(registrationCodeError(refusal(404), "Fallback.")).toBe(
    "This code does not exist any more.",
  );
  expect(registrationCodeError(refusal(500), "Fallback.")).toBe("Fallback.");
});

test("server registration adapters call exact routes and reject unexpected fields", async () => {
  let bad = false;
  const mock = installFetch((input) => {
    const path = String(input);
    if (path.endsWith("/end")) return new Response(null, { status: 204 });
    if (path.endsWith("/codes")) {
      return json(
        bad
          ? { code: "ABCD-EFGH-JKLM", item: codeItem, extra: true }
          : { code: "ABCD-EFGH-JKLM", item: codeItem },
        201,
      );
    }
    return json(bad ? { ...snapshot, extra: true } : snapshot);
  });
  try {
    expect(await getServerRegistration()).toEqual(snapshot);
    await updateServerRegistration({
      mode: "code",
      support_email: "help@example.com",
      terms_url: "https://example.com/terms",
      terms_version: "2027-01",
      revision: 3,
      password,
    });
    expect(
      await createRegistrationCode({
        note: "Friends",
        ends_at: "2027-01-31T23:59:59Z",
        max_uses: 10,
      }),
    ).toEqual({ code: "ABCD-EFGH-JKLM", item: codeItem });
    await endRegistrationCode(codeId);

    expect(
      mock.requests.map(({ input, init }) => [
        init?.method ?? "GET",
        String(input),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]),
    ).toEqual([
      ["GET", "/api/server/registration", null],
      [
        "PUT",
        "/api/server/registration",
        {
          mode: "code",
          support_email: "help@example.com",
          terms_url: "https://example.com/terms",
          terms_version: "2027-01",
          revision: 3,
          password,
        },
      ],
      [
        "POST",
        "/api/server/registration/codes",
        {
          note: "Friends",
          ends_at: "2027-01-31T23:59:59Z",
          max_uses: 10,
        },
      ],
      ["POST", `/api/server/registration/codes/${codeId}/end`, null],
    ]);

    bad = true;
    await expect(getServerRegistration()).rejects.toThrow(ApiContractError);
    await expect(
      createRegistrationCode({
        note: "Friends",
        ends_at: "2027-01-31T23:59:59Z",
        max_uses: 10,
      }),
    ).rejects.toThrow(ApiContractError);
  } finally {
    mock.restore();
  }
});
