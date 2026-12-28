import { expect, test } from "@playwright/test";

import { ApiError } from "../../../src/lib/api";
import { passwordChangeErrorMessage } from "../../../src/lib/password-change";
import {
  passwordErrorField,
  passwordOutcomeUncertain,
} from "../../../src/components/settings/hooks/use-account-security";

// The password dialog reads one fixed sentence for each failure, marks only
// the input that owns the error, and notes that other devices may be signed
// out only when the change may have reached the server. The http journey
// "password changes send the API payload, show status-specific feedback,
// clear fields, and refresh sessions" renders the 403, 422 and 503 paths; its
// 429 and 0 rows are owned here.

const rows: Array<{
  name: string;
  error: unknown;
  message: string;
  field: "current" | "new" | null;
  uncertain: boolean;
}> = [
  {
    name: "403",
    error: new ApiError(403, "Password cannot be changed"),
    message: "The current password was not accepted.",
    field: "current",
    uncertain: false,
  },
  {
    name: "422",
    error: new ApiError(422, "Password requirements were not met"),
    message:
      "The new password was not accepted. Check the password requirements and try again.",
    field: "new",
    uncertain: false,
  },
  {
    name: "429",
    error: new ApiError(429, "Password cannot be changed"),
    message: "Too many password attempts. Wait before trying again.",
    field: null,
    uncertain: false,
  },
  {
    name: "503",
    error: new ApiError(503, "Password service unavailable"),
    message: "Password changes are temporarily unavailable. Try again later.",
    field: null,
    uncertain: true,
  },
  {
    name: "no answer",
    error: new TypeError("Failed to fetch"),
    message: "The password could not be changed. Try again.",
    field: null,
    uncertain: true,
  },
  {
    name: "an unexpected 500",
    error: new ApiError(500, "Password service failed"),
    message: "The password could not be changed. Try again.",
    field: null,
    uncertain: true,
  },
];

for (const row of rows)
  test(`password change ${row.name} reads its fixed words, error field and session note`, () => {
    expect(passwordChangeErrorMessage(row.error)).toBe(row.message);
    expect(passwordErrorField(row.error)).toBe(row.field);
    expect(passwordOutcomeUncertain(row.error)).toBe(row.uncertain);
  });
