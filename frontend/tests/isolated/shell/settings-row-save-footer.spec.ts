import { expect, test } from "@playwright/test";

import { SaveFooter } from "../../../src/components/ui/save-footer";
import { RowError, SettingsRow } from "../../../src/components/ui/settings-row";
import { staticMarkup } from "../sandbox/static-markup";

// One owner for the settings row and one for the save footer (Account settings
// and Manage > Organization). Screens keep their own words and geometry tests.

const reference = "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c";

function buttonWithText(markup: string, text: string): string {
  const buttons = markup.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? [];
  const button = buttons.find((candidate) => candidate.includes(`>${text}<`));
  if (!button) throw new Error(`No button "${text}"`);
  return button;
}

test("SettingsRow ties a label to its control, or names a group without one", () => {
  const control = staticMarkup(SettingsRow, {
    label: "Display name",
    htmlFor: "profile-display_name",
    children: "Field",
  });
  expect(control).toContain('<label for="profile-display_name"');
  expect(control).toContain(">Display name</label>");
  expect(control).not.toContain('role="group"');

  const group = staticMarkup(SettingsRow, {
    label: "Color",
    children: "Choices",
  });
  expect(group).toContain('role="group"');
  expect(group).not.toContain("<label");
  const labelledBy = /aria-labelledby="([^"]+)"/.exec(group)?.[1];
  if (!labelledBy) throw new Error("SettingsRow group has no label");
  expect(group).toMatch(
    new RegExp(`<span[^>]*id="${labelledBy}"[^>]*>Color</span>`),
  );
});

test("RowError announces its message and puts the request reference last", () => {
  const markup = staticMarkup(RowError, {
    id: "profile-phone-error",
    reference,
    children: "Enter a phone number.",
  });
  expect(markup).toMatch(
    /<p id="profile-phone-error" role="alert"[^>]*>.*<span>Enter a phone number\.<\/span><\/p>/,
  );
  expect(markup.indexOf(reference.slice(-8))).toBeGreaterThan(
    markup.indexOf("Enter a phone number."),
  );
  expect(
    staticMarkup(RowError, { id: "empty-error", children: undefined }),
  ).toBe("");
});

const footer = (props: Partial<Parameters<typeof SaveFooter>[0]> = {}) =>
  staticMarkup(SaveFooter, {
    ariaLabel: "Profile actions",
    unsavedCount: 0,
    savedLabel: "Saved",
    saveLabel: "Save profile",
    error: "",
    saving: false,
    disabled: false,
    onDiscard: () => {},
    form: "identity-form",
    ...props,
  });

test("SaveFooter without a draft offers Save with its reason and no Discard", () => {
  const markup = footer();
  expect(markup).toContain('role="group"');
  expect(markup).toContain('aria-label="Profile actions"');
  expect(markup).toContain(">Saved<");
  expect(markup).not.toContain("Discard changes");
  expect(markup).toContain("No changes to save.");
  const save = buttonWithText(markup, "Save profile");
  expect(save).toContain('aria-disabled="true"');
  expect(save).not.toContain(' disabled=""');
  const describedBy = /aria-describedby="([^"]+)"/.exec(save)?.[1];
  if (!describedBy) throw new Error("Save has no described reason");
  expect(markup).toContain(`id="${describedBy}"`);
});

test("SaveFooter with a draft shows the count and Discard changes", () => {
  const markup = footer({ unsavedCount: 2 });
  expect(markup).toContain("2 unsaved changes");
  expect(buttonWithText(markup, "Discard changes")).not.toContain(
    'aria-disabled="true"',
  );
  const save = buttonWithText(markup, "Save profile");
  expect(save).not.toContain('aria-disabled="true"');
  expect(save).not.toContain(' disabled=""');
  expect(markup).not.toContain("No changes to save.");
});

test("SaveFooter while saving is busy and gives no reason", () => {
  const markup = footer({
    unsavedCount: 1,
    specialStateLabel: "Saving profile…",
    saving: true,
    disabled: true,
    waitReason: "Wait for your profile to load.",
  });
  expect(markup).toContain("Saving profile…");
  const save = buttonWithText(markup, "Save profile");
  expect(save).toContain('aria-busy="true"');
  expect(save).toContain('aria-disabled="true"');
  expect(markup).not.toContain("Wait for your profile to load.");
  expect(markup).not.toContain("No changes to save.");
});

test("SaveFooter in a special state says its reason, even with no change in the draft", () => {
  const markup = footer({
    specialStateLabel: "Checking saved changes…",
    disabled: true,
    waitReason: "Checking the saved changes first.",
  });
  expect(markup).toContain("Checking the saved changes first.");
  expect(markup).not.toContain("No changes to save.");
  // At rest, nothing to save comes before a wait.
  expect(
    footer({ disabled: true, waitReason: "Wait for your profile to load." }),
  ).toContain("No changes to save.");
});

test("SaveFooter keeps Discard changes usable when only Save must wait", () => {
  const waiting = { unsavedCount: 1, disabled: true };
  expect(buttonWithText(footer(waiting), "Discard changes")).toContain(
    'disabled=""',
  );
  expect(
    buttonWithText(
      footer({ ...waiting, discardDisabled: false }),
      "Discard changes",
    ),
  ).not.toContain('disabled=""');
});

test("SaveFooter shows a save error with its reference last", () => {
  const message = "The profile could not be saved. Try again.";
  const markup = footer({ error: message, errorReference: reference });
  expect(markup).toContain('role="alert"');
  expect(markup).toContain(message);
  expect(markup.indexOf(reference.slice(-8))).toBeGreaterThan(
    markup.indexOf(message),
  );
});
