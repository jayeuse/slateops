import { expect, test } from "@playwright/test";

import { profileHasValues } from "../../../src/components/systems/manage/state/organization-profile";
import { unsavedChangesLabel } from "../../../src/lib/unsaved-changes";

// The footer chip counts unsaved changes in words.

test("a profile has values only when a shown field holds text", () => {
  expect(
    profileHasValues(
      { legalName: " ", description: "", contactEmail: "a@example.com" },
      false,
    ),
  ).toBe(false);
  expect(
    profileHasValues(
      { legalName: " ", description: "", contactEmail: "a@example.com" },
      true,
    ),
  ).toBe(true);
});

test("the footer chip counts unsaved changes in words", () => {
  expect(unsavedChangesLabel(1)).toBe("1 unsaved change");
  expect(unsavedChangesLabel(3)).toBe("3 unsaved changes");
});
