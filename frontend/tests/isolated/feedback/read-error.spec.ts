import { expect, test } from "@playwright/test";

import { ReadError } from "../../../src/components/ui/read-error";
import { staticMarkup } from "../sandbox/static-markup";

// The one owner of a failed read. Screens test their own message and request.
const read = (props: Partial<Parameters<typeof ReadError>[0]> = {}) =>
  staticMarkup(ReadError, {
    message: "People could not be loaded.",
    reference: null,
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
  // The error code belongs to the message: under it, before the button
  // (D1.4).
  const order = [
    ">People could not be loaded.</p>",
    ">2e1a0b2c</code>",
    ">Try again</button>",
  ].map((part) => markup.indexOf(part));
  expect(order.every((position) => position > -1)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("the button waits while the new read runs", () => {
  expect(read()).not.toContain("aria-busy");
  expect(read({ retrying: true })).toMatch(
    /<button[^>]*aria-busy="true"[^>]*aria-disabled="true"[^>]*>Try again</,
  );
});
