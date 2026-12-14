import { describe, expect, it } from "vitest";
import { checkPrimary, checkShellBusy } from "../src/screens/check-primary";

describe("s02 check screen while the check runs", () => {
  const lines = {
    verdictLine: "Fix 0 things, then setup can continue.",
    checkingLine: "Checking the PC…",
    nextLabel: "Next",
    checkAgainLabel: "Check again",
  };

  it("shows the checking reason, not the verdict line, while running", () => {
    const primary = checkPrimary({ running: true, verdict: "", busy: false, ...lines });
    expect(primary.disabled).toBe(true);
    expect(primary.disabledReason).toBe("Checking the PC…");
  });

  it("still shows the verdict line when idle with issues", () => {
    const primary = checkPrimary({ running: false, verdict: "needs", busy: false, ...lines });
    expect(primary.disabled).toBe(true);
    expect(primary.disabledReason).toBe("Fix 0 things, then setup can continue.");
  });

  it("marks the shell busy for the whole check job window", () => {
    expect(checkShellBusy(true, false)).toBe(true);
    expect(checkShellBusy(false, true)).toBe(true);
    expect(checkShellBusy(false, false)).toBe(false);
  });
});
