import { expect, test } from "@playwright/test";

import {
  confirmDeviceErrorMessage,
  consumeDeviceRecoveryToken,
  createCodesErrorMessage,
  deviceConfirmMessage,
  formatRecoveryCode,
  isValidRecoveryCode,
  lostDeviceErrorMessage,
  normalizeRecoveryCode,
  recoveryBannerMessage,
  recoveryCodeErrorMessage,
  recoveryCodesFileText,
  recoveryCodesLeftCopy,
  recoveryLimitedMessage,
  recoveryStateMessage,
  stopDeviceErrorMessage,
} from "../../../src/components/mfa-recovery/recovery-rules";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import { getAuthMe } from "../../../src/lib/auth-api";
import {
  confirmLostDevice,
  createRecoveryCodes,
  redeemRecoveryCode,
  requestLostDevice,
  stopLostDevice,
  verifyMfa,
} from "../../../src/lib/mfa-api";
import { installFetch } from "../access/fixtures";

const factorId = "00000000-0000-4000-8000-000000000501";
const userId = "00000000-0000-4000-8000-000000000001";
const orgId = "00000000-0000-4000-8000-000000000101";
const sampleCodes = Array.from(
  { length: 10 },
  (_, index) => `ABCD${"23456789AB"[index]}-EFGH${"23456789AB"[index]}`,
);
const readyAt = "2026-10-08T08:30:00Z";
const region = { timezone: "Asia/Manila", locale: "en-US" };

test("recovery codes normalize case, spaces, and hyphens while checking the alphabet", () => {
  expect(normalizeRecoveryCode("ab cde-fg hjk")).toBe("ABCDEFGHJK");
  expect(formatRecoveryCode("abc")).toBe("ABC");
  expect(formatRecoveryCode("abcdef")).toBe("ABCDE-F");
  expect(formatRecoveryCode("abcde fghjk")).toBe("ABCDE-FGHJK");
  expect(formatRecoveryCode("ABCDE-")).toBe("ABCDE");
  expect(isValidRecoveryCode("abcde fghjk")).toBe(true);
  expect(isValidRecoveryCode("23456-789XY")).toBe(true);
  for (const invalid of [
    "",
    "ABCDE-FGHJ",
    "ABCDE-FGHJKM",
    "0BCDE-FGHJK",
    "1BCDE-FGHJK",
    "IBCDE-FGHJK",
    "LBCDE-FGHJK",
    "OBCDE-FGHJK",
    "ABCDE-FGHJ!",
  ]) {
    expect(isValidRecoveryCode(invalid), invalid).toBe(false);
  }
});

test("recovery code text file, remaining count copy, and wait messages match the contract", () => {
  expect(recoveryCodesFileText(sampleCodes)).toBe(
    [
      "Slate Operations recovery codes",
      "Each code works one time. Use one when you lose your device.",
      "",
      ...sampleCodes,
      "",
    ].join("\n"),
  );
  expect(recoveryCodesLeftCopy(7)).toEqual({
    text: "Recovery codes: 7 of 10 left",
    tone: "default",
  });
  expect(recoveryCodesLeftCopy(3)).toEqual({
    text: "Recovery codes: 3 of 10 left",
    tone: "default",
  });
  expect(recoveryCodesLeftCopy(2)).toEqual({
    text: "Recovery codes: 2 of 10 left",
    tone: "warning",
  });
  expect(recoveryCodesLeftCopy(0)).toEqual({
    text: "Recovery codes: 0 of 10 left",
    tone: "warning",
  });
  expect(recoveryStateMessage("sent", null, region)).toBe("Check your email.");
  expect(recoveryStateMessage("waiting", readyAt, region)).toBe(
    "Wait until Oct 8, 2026, 4:30 PM GMT+8. Then sign in again with your password to remove your device. To stop this, sign in with your device.",
  );
  expect(recoveryStateMessage("ready", readyAt, region)).toBe(
    "The wait is over. Sign in again with your password to remove your device. To stop this, sign in with your device.",
  );
  expect(recoveryStateMessage("waiting", null, region)).toBe(
    "Wait 24 hours. Then sign in again with your password to remove your device. To stop this, sign in with your device.",
  );
  const before = new Date("2026-10-08T08:29:59Z");
  const after = new Date("2026-10-08T08:30:00Z");
  expect(recoveryBannerMessage(readyAt, region, before)).toBe(
    "Someone asked to remove your two-step device. This can happen after Oct 8, 2026, 4:30 PM GMT+8.",
  );
  expect(recoveryBannerMessage(readyAt, region, after)).toBe(
    "Someone asked to remove your two-step device. The next sign-in with your password removes it.",
  );
  expect(deviceConfirmMessage(readyAt, region)).toBe(
    "Confirmed. Wait until Oct 8, 2026, 4:30 PM GMT+8. Then sign in with your password to remove your device.",
  );
});

test("device recovery token parsing scrubs fragment and query while admitting only valid shapes", () => {
  const cases: {
    name: string;
    hash: string;
    search?: string;
    token: string | null;
    scrubbed: boolean;
  }[] = [
    {
      name: "provider magiclink fragment",
      hash: "#token_hash=abc123&type=magiclink",
      token: "abc123",
      scrubbed: true,
    },
    {
      name: "token-only fragment",
      hash: "#token_hash=abc123",
      token: "abc123",
      scrubbed: true,
    },
    {
      name: "missing fragment and query",
      hash: "",
      token: null,
      scrubbed: false,
    },
    {
      name: "query string credential",
      hash: "",
      search: "?token_hash=query-token",
      token: null,
      scrubbed: true,
    },
    {
      name: "wrong type",
      hash: "#token_hash=abc123&type=recovery",
      token: null,
      scrubbed: true,
    },
    {
      name: "duplicate token",
      hash: "#token_hash=a&token_hash=b",
      token: null,
      scrubbed: true,
    },
    {
      name: "extra parameter",
      hash: "#token_hash=abc123&type=magiclink&next=%2Fadmin",
      token: null,
      scrubbed: true,
    },
    {
      name: "malformed encoding",
      hash: "#token_hash=%ZZ&type=magiclink",
      token: null,
      scrubbed: true,
    },
    {
      name: "whitespace inside token",
      hash: "#token_hash=a+b",
      token: null,
      scrubbed: true,
    },
  ];
  for (const row of cases) {
    const calls: Array<[unknown, string, string]> = [];
    const token = consumeDeviceRecoveryToken(
      { hash: row.hash, pathname: "/auth/device", search: row.search ?? "" },
      {
        replaceState: (state, title, url) =>
          void calls.push([state, title, String(url)]),
      },
    );
    expect(token, row.name).toBe(row.token);
    expect(calls, row.name).toEqual(
      row.scrubbed ? [[null, "", "/auth/device"]] : [],
    );
  }
});

test("recovery error helpers map expected server codes to plain text", () => {
  expect(recoveryLimitedMessage(61)).toBe(
    "Too many tries. Wait 2 minutes, then try again.",
  );
  expect(recoveryLimitedMessage(30)).toBe(
    "Too many tries. Wait 1 minute, then try again.",
  );
  expect(recoveryLimitedMessage(null)).toBe(
    "Too many tries. Wait, then try again.",
  );
  expect(
    createCodesErrorMessage(
      new ApiError(403, "bad", undefined, "password_incorrect"),
    ),
  ).toBe("The password is not correct.");
  expect(
    recoveryCodeErrorMessage(
      new ApiError(400, "bad", undefined, "recovery_not_accepted"),
    ),
  ).toBe("The password or the code is not correct.");
  expect(
    lostDeviceErrorMessage(
      new ApiError(409, "server", undefined, "recovery_command_only"),
    ),
  ).toBe(
    "This account needs a recovery code, or the recovery command on the server.",
  );
  expect(
    lostDeviceErrorMessage(
      new ApiError(503, "no mail", undefined, "email_not_configured"),
    ),
  ).toBe("Email is not set up right now. Try again later.");
  expect(
    confirmDeviceErrorMessage(
      new ApiError(400, "bad", undefined, "device_link_invalid"),
    ),
  ).toBe("This link does not work. Ask for a new one.");
  expect(
    stopDeviceErrorMessage(
      new ApiError(429, "limit", undefined, undefined, 120),
    ),
  ).toBe("Too many tries. Wait 2 minutes, then try again.");
});

test("verifyMfa accepts 10 recovery codes, null, and older replies without the field", async () => {
  let body: unknown = {
    verified: true,
    access_token: null,
    recovery_codes: sampleCodes,
  };
  const mock = installFetch(() => Response.json(body));
  try {
    await expect(verifyMfa(factorId, "123456")).resolves.toEqual({
      verified: true,
      access_token: null,
      recovery_codes: sampleCodes,
    });
    body = { verified: true, access_token: null, recovery_codes: null };
    await expect(verifyMfa(factorId, "123456")).resolves.toEqual({
      verified: true,
      access_token: null,
      recovery_codes: null,
    });
    body = { verified: true, access_token: null };
    await expect(verifyMfa(factorId, "123456")).resolves.toEqual({
      verified: true,
      access_token: null,
      recovery_codes: null,
    });
    for (const invalid of [
      {
        verified: true,
        access_token: null,
        recovery_codes: sampleCodes.slice(0, 9),
      },
      {
        verified: true,
        access_token: null,
        recovery_codes: [...sampleCodes, "extra"],
      },
      { verified: true, access_token: null, extra: true },
    ]) {
      body = invalid;
      await expect(verifyMfa(factorId, "123456")).rejects.toBeInstanceOf(
        ApiContractError,
      );
    }
  } finally {
    mock.restore();
  }
});

test("recovery adapters use strict schemas, literal paths, and no-store", async () => {
  let responder: () => Response = () =>
    Response.json({ recovery_codes: sampleCodes });
  const mock = installFetch(() => responder());
  try {
    await expect(createRecoveryCodes("pw")).resolves.toEqual({
      recovery_codes: sampleCodes,
    });
    expect(String(mock.requests[0]?.input)).toBe(
      "/api/auth/mfa/recovery-codes",
    );
    expect(mock.requests[0]?.init?.method).toBe("POST");
    expect(mock.requests[0]?.init?.cache).toBe("no-store");

    responder = () => Response.json({ removed: true });
    await expect(redeemRecoveryCode("pw", "ABCDE-FGHJK")).resolves.toEqual({
      removed: true,
    });
    expect(String(mock.requests[1]?.input)).toBe("/api/auth/mfa/recovery-code");

    responder = () => Response.json({ state: "sent" }, { status: 202 });
    await expect(requestLostDevice("pw")).resolves.toEqual({
      state: "sent",
      ready_at: null,
    });
    expect(String(mock.requests[2]?.input)).toBe("/api/auth/mfa/lost-device");

    responder = () =>
      Response.json({ state: "waiting", ready_at: readyAt }, { status: 200 });
    await expect(requestLostDevice("pw")).resolves.toEqual({
      state: "waiting",
      ready_at: readyAt,
    });

    responder = () => Response.json({ ready_at: readyAt });
    await expect(confirmLostDevice("opaque-token")).resolves.toEqual({
      ready_at: readyAt,
    });
    expect(String(mock.requests[4]?.input)).toBe(
      "/api/auth/mfa/lost-device/confirm",
    );

    responder = () => new Response(null, { status: 204 });
    await expect(stopLostDevice()).resolves.toBeNull();
    expect(String(mock.requests[5]?.input)).toBe(
      "/api/auth/mfa/lost-device/stop",
    );

    responder = () => Response.json({ removed: false });
    await expect(
      redeemRecoveryCode("pw", "ABCDE-FGHJK"),
    ).rejects.toBeInstanceOf(ApiContractError);

    responder = () =>
      Response.json({ ready_at: "2026-10-08T08:30:00", extra: true });
    await expect(confirmLostDevice("opaque-token")).rejects.toBeInstanceOf(
      ApiContractError,
    );
  } finally {
    mock.restore();
  }
});

test("getAuthMe parses device_recovery_at and defaults omitted replies to null", async () => {
  const baseMe = {
    id: userId,
    username: "ana",
    display_name: "Ana Reyes",
    avatar_file_id: null,
    role: "admin",
    default_organization_blocked: null,
    access: [],
    memberships: [
      { org_id: orgId, name: "Org", slug: "org", role: "admin", paused: false },
    ],
    pending_invitations: [],
    current_organization: {
      org_id: orgId,
      name: "Org",
      slug: "org",
      role: "admin",
      paused: false,
      access: [],
      owner: true,
    },
    operator: false,
    deployment_mode: "cloud",
    password_change_required: false,
    can_create_organization: false,
  };
  let body: unknown = baseMe;
  const mock = installFetch(() => Response.json(body));
  try {
    expect((await getAuthMe()).deviceRecoveryAt).toBeNull();
    body = { ...baseMe, device_recovery_at: readyAt };
    expect((await getAuthMe()).deviceRecoveryAt).toBe(readyAt);
    body = { ...baseMe, device_recovery_at: "not-a-timestamp" };
    await expect(getAuthMe()).rejects.toBeInstanceOf(ApiContractError);
  } finally {
    mock.restore();
  }
});
