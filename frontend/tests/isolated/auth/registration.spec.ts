import { expect, test } from "@playwright/test";

import {
  REGISTRATION_CLOSED_TEXT,
  REGISTRATION_CLOSED_TITLE,
  REGISTRATION_CODE_INVALID,
  REGISTRATION_EMAIL_UNAVAILABLE,
  REGISTRATION_GENERIC_ERROR,
  REGISTRATION_TERMS_CHANGED,
  canShowRegistrationLink,
  isRegistrationUnavailable,
  isSafeTermsUrl,
  registrationFailure,
  registrationLimitedMessage,
  registrationPayload,
  registrationWaitMinutes,
  validateRegistrationDraft,
} from "../../../src/components/registration/registration-rules";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import { getRegistration, submitRegistration } from "../../../src/lib/auth-api";
import { installFetch } from "../helpers/fake-fetch";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const validConfig = {
  mode: "code" as const,
  terms: { url: "https://example.com/terms", version: "2027-01" },
  support_email: "help@example.com",
};

test("registration wait times round up to whole minutes with singular and plural words", () => {
  expect(registrationWaitMinutes(undefined)).toBeNull();
  expect(registrationWaitMinutes(null)).toBeNull();
  expect(registrationWaitMinutes(0)).toBeNull();
  expect(registrationWaitMinutes(-5)).toBeNull();
  expect(registrationWaitMinutes(1)).toBe(1);
  expect(registrationWaitMinutes(60)).toBe(1);
  expect(registrationWaitMinutes(61)).toBe(2);
  expect(registrationWaitMinutes(600)).toBe(10);

  expect(registrationLimitedMessage(undefined)).toBe(
    "Too many tries. Wait, then try again.",
  );
  expect(registrationLimitedMessage(45)).toBe(
    "Too many tries. Wait 1 minute, then try again.",
  );
  expect(registrationLimitedMessage(120)).toBe(
    "Too many tries. Wait 2 minutes, then try again.",
  );
});

test("registration link visibility and terms URL safety reject closed mode and unsafe links", () => {
  expect(canShowRegistrationLink(null)).toBe(false);
  expect(canShowRegistrationLink({ mode: "closed" })).toBe(false);
  expect(canShowRegistrationLink({ mode: "code" })).toBe(true);
  expect(canShowRegistrationLink({ mode: "open" })).toBe(true);

  expect(isSafeTermsUrl("https://example.com/terms")).toBe(true);
  expect(isSafeTermsUrl("http://example.com/terms")).toBe(false);
  expect(isSafeTermsUrl("javascript:alert(1)")).toBe(false);
  expect(isSafeTermsUrl("https://example.com/bad path")).toBe(false);
  expect(isSafeTermsUrl(null)).toBe(false);
});

test("registration draft validation and payload depend on mode and terms", () => {
  expect(
    validateRegistrationDraft(
      { email: "", name: " ", code: "", acceptedTerms: false },
      validConfig,
    ),
  ).toEqual({
    email: "Enter your email address.",
    name: "Enter your name.",
    code: "Enter your registration code.",
    acceptedTerms: "Accept the terms first.",
  });

  expect(
    validateRegistrationDraft(
      {
        email: "not-an-email",
        name: "a".repeat(201),
        code: "ABCD-EFGH-JKLM",
        acceptedTerms: true,
      },
      validConfig,
    ),
  ).toEqual({
    email: "Enter a valid email address.",
    name: "Use at most 200 characters.",
  });

  expect(
    validateRegistrationDraft(
      {
        email: "  ana@example.com ",
        name: " Ana Reyes ",
        code: "  ABCD-EFGH-JKLM  ",
        acceptedTerms: true,
      },
      validConfig,
    ),
  ).toEqual({});

  expect(
    validateRegistrationDraft(
      {
        email: "ana@example.com",
        name: "Ana Reyes",
        code: "",
        acceptedTerms: false,
      },
      { mode: "open", terms: null },
    ),
  ).toEqual({});

  expect(
    registrationPayload(
      {
        email: " ana@example.com ",
        name: " Ana Reyes ",
        code: " ABCD-EFGH-JKLM ",
        acceptedTerms: true,
      },
      validConfig,
    ),
  ).toEqual({
    email: "ana@example.com",
    name: "Ana Reyes",
    code: "ABCD-EFGH-JKLM",
    terms_version: "2027-01",
  });

  expect(
    registrationPayload(
      {
        email: "ana@example.com",
        name: "Ana Reyes",
        code: "IGNORED",
        acceptedTerms: false,
      },
      { mode: "open", terms: null },
    ),
  ).toEqual({
    email: "ana@example.com",
    name: "Ana Reyes",
    code: null,
    terms_version: null,
  });
});

test("registration failures map each refusal to plain words and reload hints", () => {
  expect(isRegistrationUnavailable(new ApiError(404, "Not Found"))).toBe(true);
  expect(isRegistrationUnavailable(new ApiError(500, "Error"))).toBe(false);

  expect(
    registrationFailure(
      new ApiError(
        429,
        "limited",
        { code: "registration_limited" },
        "registration_limited",
        125,
      ),
    ),
  ).toEqual({
    kind: "limited",
    message: "Too many tries. Wait 3 minutes, then try again.",
    reloadConfig: false,
    reportReference: false,
  });

  expect(
    registrationFailure(
      new ApiError(
        403,
        "closed",
        { code: "registration_closed" },
        "registration_closed",
      ),
    ),
  ).toEqual({
    kind: "closed",
    message: REGISTRATION_CLOSED_TITLE,
    reloadConfig: true,
    reportReference: false,
  });
  expect(REGISTRATION_CLOSED_TEXT).toBe(
    "Ask an administrator of your organization for an invitation.",
  );

  expect(
    registrationFailure(
      new ApiError(
        503,
        "not configured",
        { code: "email_not_configured" },
        "email_not_configured",
      ),
    ),
  ).toEqual({
    kind: "email",
    message: REGISTRATION_EMAIL_UNAVAILABLE,
    reloadConfig: false,
    reportReference: false,
  });

  expect(
    registrationFailure(
      new ApiError(409, "terms", { code: "terms_changed" }, "terms_changed"),
    ),
  ).toEqual({
    kind: "terms_changed",
    message: REGISTRATION_TERMS_CHANGED,
    reloadConfig: true,
    reportReference: false,
  });

  expect(
    registrationFailure(
      new ApiError(
        403,
        "code",
        { code: "registration_code_invalid" },
        "registration_code_invalid",
      ),
    ),
  ).toEqual({
    kind: "code_invalid",
    message: REGISTRATION_CODE_INVALID,
    reloadConfig: false,
    reportReference: false,
  });

  expect(registrationFailure(new ApiError(422, "bad input"))).toEqual({
    kind: "invalid",
    message: "Check your details and try again.",
    reloadConfig: false,
    reportReference: true,
  });

  expect(registrationFailure(new TypeError("offline"))).toEqual({
    kind: "other",
    message: REGISTRATION_GENERIC_ERROR,
    reloadConfig: false,
    reportReference: true,
  });
});

test("registration adapters call literal paths and reject unexpected or non-https fields", async () => {
  let response = json(validConfig);
  const mock = installFetch(() => response);
  try {
    expect(await getRegistration()).toEqual(validConfig);
    response = json({ status: "accepted" }, 202);
    expect(
      await submitRegistration({
        email: "ana@example.com",
        name: "Ana Reyes",
        code: "ABCD-EFGH-JKLM",
        terms_version: "2027-01",
      }),
    ).toEqual({ status: "accepted" });

    expect(
      mock.requests.map(({ input, init }) => [
        init?.method ?? "GET",
        String(input),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]),
    ).toEqual([
      ["GET", "/api/auth/registration", null],
      [
        "POST",
        "/api/auth/registration",
        {
          email: "ana@example.com",
          name: "Ana Reyes",
          code: "ABCD-EFGH-JKLM",
          terms_version: "2027-01",
        },
      ],
    ]);

    response = json({ ...validConfig, extra: true });
    await expect(getRegistration()).rejects.toThrow(ApiContractError);

    response = json({
      ...validConfig,
      terms: { url: "http://example.com/terms", version: "2027-01" },
    });
    await expect(getRegistration()).rejects.toThrow(ApiContractError);

    response = json({ status: "accepted", extra: true }, 202);
    await expect(
      submitRegistration({
        email: "ana@example.com",
        name: "Ana Reyes",
        code: null,
        terms_version: null,
      }),
    ).rejects.toThrow(ApiContractError);
  } finally {
    mock.restore();
  }
});
