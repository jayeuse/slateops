import { expect, test } from "@playwright/test";

import { ReadError } from "../../../src/components/ui/read-error";
import { staticMarkup } from "../sandbox/static-markup";

// The one owner of a failed read. Screens test their own message and request.
const read = (props: Partial<Parameters<typeof ReadError>[0]> = {}) =>
  staticMarkup(ReadError, {
    message: "People could not be loaded.",
    onRetry: () => {},
    ...props,
  });

test("a failed read is announced, and its button names the failed read", () => {
  const markup = read({ reference: "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c" });
  expect(markup).toContain('<div role="alert"');
  const message = /<p id="([^"]+)"[^>]*>People could not be loaded\.<\/p>/.exec(
    markup,
  );
  expect(message).not.toBeNull();
  expect(markup).toMatch(
    new RegExp(
      `<button[^>]*aria-describedby="${message![1]}"[^>]*>Try again</button>`,
    ),
  );
  // The reference is the last part of the alert (D1.4).
  expect(markup.indexOf("2e1a0b2c")).toBeGreaterThan(
    markup.indexOf("Try again"),
  );
});

test("the button waits while the new read runs", () => {
  expect(read()).not.toContain("aria-busy");
  expect(read({ retrying: true })).toMatch(
    /<button[^>]*aria-busy="true"[^>]*aria-disabled="true"[^>]*>Try again</,
  );
});
