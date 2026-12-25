import { expect, test } from "@playwright/test";

import { shouldUseNativeContextMenu } from "../../../src/lib/context-menu-guard";

// Break: right-click on a link, a field, or selected text opens the item menu
// instead of the browser's own menu, so Copy, Paste and "open link" are lost.

const NATIVE_TARGETS =
  "a[href], input, textarea, select, [contenteditable='true']";

function target(options: { native?: boolean; text?: object } = {}) {
  return {
    closest: (selector: string) => {
      expect(selector).toBe(NATIVE_TARGETS);
      return options.native ? {} : null;
    },
    contains: (node: unknown) =>
      options.text !== undefined && node === options.text,
  };
}

function selection(
  options: { inside?: object; text?: string; collapsed?: boolean } = {},
) {
  const node = options.inside ?? {};
  const words = options.text ?? "Student 1";
  return {
    rangeCount: 1,
    isCollapsed: options.collapsed ?? false,
    anchorNode: node,
    focusNode: node,
    toString: () => words,
    containsNode: () => false,
  };
}

test("a link, field or editable text keeps the browser's own menu", () => {
  for (const element of [
    "a[href]",
    "input",
    "textarea",
    "select",
    "contenteditable",
  ]) {
    expect(
      shouldUseNativeContextMenu(
        { target: target({ native: true }) },
        selection({ collapsed: true }),
      ),
      element,
    ).toBe(true);
  }
});

test("selected text inside the clicked element keeps the browser's own menu", () => {
  const text = {};
  expect(
    shouldUseNativeContextMenu(
      { target: target({ text }) },
      selection({ inside: text }),
    ),
  ).toBe(true);
});

test("a collapsed, empty or outside selection leaves the item menu open", () => {
  const text = {};
  const event = { target: target({ text }) };
  expect(
    shouldUseNativeContextMenu(
      event,
      selection({ inside: text, collapsed: true }),
    ),
  ).toBe(false);
  expect(
    shouldUseNativeContextMenu(event, selection({ inside: text, text: "" })),
  ).toBe(false);
  expect(shouldUseNativeContextMenu(event, selection({ inside: {} }))).toBe(
    false,
  );
  expect(shouldUseNativeContextMenu(event, null)).toBe(false);
});
