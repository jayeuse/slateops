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

// control-height sets a height and a least height (globals.css).
test("a call site's height replaces the shared control height", () => {
  expect(cn("control-height w-full", "h-auto")).toBe("w-full h-auto");
  expect(cn("control-height w-(--control-height)", "size-7")).toBe("size-7");
  expect(cn("control-height", "min-h-20")).toBe("control-height min-h-20");
  expect(cn("h-8", "control-height")).toBe("control-height");
});
