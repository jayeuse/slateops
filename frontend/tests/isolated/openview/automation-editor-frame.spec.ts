import { expect, test } from "@playwright/test";
import { createElement } from "react";

import { StaleConflictNotice } from "../../../src/components/systems/openview/components/automation-editor-shell";
import { StartCards } from "../../../src/components/systems/openview/components/start-cards";
import { staticMarkup } from "../sandbox/static-markup";

test("StartCards renders question, preset cards, and Start blank, and swaps the grid for a loading slot", () => {
  const ready = staticMarkup(StartCards, {
    question: "What should this check do?",
    cards: [
      {
        id: "limit-number",
        title: "Limit a number",
        hint: "Stop a save when a number goes over a limit.",
      },
    ],
    blankHint: "Build the check yourself.",
    onSelect: () => {},
  });
  expect(ready).toContain("What should this check do?");
  expect(ready).toContain("Limit a number");
  expect(ready).toContain("Stop a save when a number goes over a limit.");
  expect(ready).toContain("Start blank");
  expect(ready).toContain("Build the check yourself.");
  expect(ready).toContain("border-dashed");

  const loading = staticMarkup(StartCards, {
    question: "What should this field work out?",
    cards: [{ id: "a", title: "Sum", hint: "Add numbers." }],
    blankHint: "Build the calculation yourself.",
    onSelect: () => {},
    loading: createElement("div", { "aria-label": "Loading presets" }),
  });
  expect(loading).toContain("What should this field work out?");
  expect(loading).toContain('aria-label="Loading presets"');
  expect(loading).not.toContain("Start blank");
  expect(loading).not.toContain("Sum");
});

test("StaleConflictNotice keeps alert semantics, foreground ink, wording, and reload label", () => {
  const html = staticMarkup(StaleConflictNotice, {
    message: "Someone changed this workflow. Reload it to see their version.",
    reloadLabel: "Reload workflow",
    reloading: false,
    onReload: () => {},
  });
  expect(html).toContain('role="alert"');
  expect(html).toContain("bg-warn-tint text-foreground");
  expect(html).toContain(
    "Someone changed this workflow. Reload it to see their version.",
  );
  expect(html).toContain("Reload workflow");
});
