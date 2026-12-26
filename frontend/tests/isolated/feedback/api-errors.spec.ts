import { expect, test } from "@playwright/test";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  apiErrorMessage,
  isAdmissionRefusal,
  isStaleRevision,
} from "../../../src/lib/api-errors";
const fallback = "This action could not finish. Try again.";
for (const [status, code, text] of [
  [401, undefined, "Your session expired. Sign in again."],
  [403, undefined, "You do not have permission to perform this action."],
  [404, undefined, "This item is no longer available. Refresh and try again."],
  [409, "stale_revision", "This item changed. Refresh it and try again."],
  [422, undefined, "Check the entered values and try again."],
  [429, undefined, "Too many requests. Wait a moment and try again."],
  [
    503,
    "relationship_busy",
    "Relationships are temporarily unavailable. Refresh and try again.",
  ],
  [
    503,
    "unknown_private_code",
    "This service is temporarily unavailable. Try again.",
  ],
] as const) {
  test(`safe request message for ${status} ${code ?? "status"}`, () => {
    expect(
      apiErrorMessage(
        new ApiError(
          status,
          "Private server detail",
          { internal: "private detail" },
          code,
        ),
        fallback,
      ),
    ).toBe(text);
  });
}
test("network, contract and unknown errors never expose raw details", () => {
  expect(
    apiErrorMessage(new TypeError("Private network endpoint"), fallback),
  ).toBe("Could not connect. Check your connection and try again.");
  expect(apiErrorMessage(new ApiContractError(), fallback)).toBe(
    "The server returned an unexpected response. Refresh and try again.",
  );
  for (const error of [
    new Error("Private implementation detail"),
    new ApiError(500, "Private server detail"),
    { message: "Private detail" },
    null,
  ])
    expect(apiErrorMessage(error, fallback)).toBe(fallback);
});

for (const { name, error, refused } of [
  {
    name: "a missing second step",
    error: new ApiError(403, "Private detail", undefined, "mfa_required"),
    refused: true,
  },
  {
    name: "a network that is not allowed",
    error: new ApiError(403, "Private detail", undefined, "ip_not_allowed"),
    refused: true,
  },
  {
    name: "the code on another status",
    error: new ApiError(401, "Private detail", undefined, "mfa_required"),
    refused: true,
  },
  {
    name: "another code",
    error: new ApiError(403, "Private detail", undefined, "edition_required"),
    refused: false,
  },
  { name: "a plain 403", error: new ApiError(403, "Denied"), refused: false },
  {
    name: "an object that only looks like an API error",
    error: { status: 403, code: "mfa_required" },
    refused: false,
  },
])
  test(`${name} ${refused ? "is" : "is not"} a refused sign-in`, () => {
    expect(isAdmissionRefusal(error)).toBe(refused);
  });

for (const { name, error, stale } of [
  {
    name: "a 409 with the code on the error",
    error: new ApiError(409, "Private detail", undefined, "stale_revision"),
    stale: true,
  },
  {
    name: "a 409 with the code in the details",
    error: new ApiError(409, "Private detail", { code: "stale_revision" }),
    stale: true,
  },
  {
    name: "a 409 with another code",
    error: new ApiError(
      409,
      "Private detail",
      { code: "version_limit" },
      "version_limit",
    ),
    stale: false,
  },
  {
    name: "a 409 with a text detail",
    error: new ApiError(409, "Private detail", "stale_revision"),
    stale: false,
  },
  {
    name: "the code on another status",
    error: new ApiError(403, "Private detail", undefined, "stale_revision"),
    stale: false,
  },
  {
    name: "an object that only looks like an API error",
    error: { status: 409, code: "stale_revision" },
    stale: false,
  },
])
  test(`${name} ${stale ? "is" : "is not"} a stale revision`, () => {
    expect(isStaleRevision(error)).toBe(stale);
  });
