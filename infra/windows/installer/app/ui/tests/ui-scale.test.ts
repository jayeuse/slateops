import { describe, expect, it } from "vitest";
import { applyUiScale, uiScale } from "../src/ui-scale";

describe("the UI scale", () => {
  it("is 1 at the default and the minimum window size", () => {
    expect(uiScale(1040, 720)).toBe(1);
    expect(uiScale(880, 620)).toBe(1);
  });
  it("grows with a bigger window, limited by the tighter side", () => {
    expect(uiScale(2080, 1440)).toBe(2);
    expect(uiScale(2000, 1084)).toBe(1.5);
  });
  it("stops at 2.5 and ignores unusable sizes", () => {
    expect(uiScale(8000, 6000)).toBe(2.5);
    expect(uiScale(Number.NaN, 700)).toBe(1);
  });
  it("sets the root font size from it", () => {
    applyUiScale(document.documentElement, 2000, 1084);
    expect(document.documentElement.style.fontSize).toBe("24px");
  });
});
