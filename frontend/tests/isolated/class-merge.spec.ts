import { expect, test } from "@playwright/test";
import { cn } from "../../src/lib/utils";

// cn() must know the look utilities in globals.css, or a call site's own
// override races the base class in the cascade instead of replacing it.
test("a call site's radius and shadow replace the base class", () => {
  expect(cn("rounded-lg", "rounded-container")).toBe("rounded-container");
  expect(cn("shadow-xs", "shadow-well")).toBe("shadow-well");
  expect(cn("shadow-card", "shadow-xs")).toBe("shadow-xs");
  expect(cn("shadow-md", "shadow-card")).toBe("shadow-card");
});
