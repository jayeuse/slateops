import { createElement } from "react";
import { expect, test } from "@playwright/test";
import {
  Field,
  FieldError,
  FieldErrorText,
} from "../../../src/components/ui/field";
import { staticMarkup } from "../sandbox/static-markup";

// One look for an error under a control (DESIGN.md, Field errors): both
// owners draw the icon, the 12px danger text and the same role.
const look =
  /text-danger-text[^"]*text-xs[^"]*"[^>]*><svg[^>]*aria-hidden="true"/;

test("an error text is announced, has the id its control points at, and shows the icon", () => {
  const markup = staticMarkup(FieldErrorText, {
    id: "name-error",
    children: "Enter a name.",
  });
  expect(markup).toMatch(/^<p id="name-error" role="alert"/);
  expect(markup).toMatch(look);
  expect(markup).toContain("<span>Enter a name.</span>");
});

test("a quiet error text keeps the look and is not announced again", () => {
  const markup = staticMarkup(FieldErrorText, {
    quiet: true,
    children: "Enter a name.",
  });
  expect(markup).not.toContain('role="alert"');
  expect(markup).toMatch(look);
});

test("a Field's error has the same look, and nothing without a message", () => {
  const field = (children?: string) =>
    staticMarkup(Field, {
      children: createElement(FieldError, null, children),
    });
  expect(field("Enter a name.")).toMatch(look);
  expect(field("Enter a name.")).toContain('role="alert"');
  expect(field()).not.toContain("<svg");
});
