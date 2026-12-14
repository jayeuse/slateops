import { describe, expect, it } from "vitest";
import { isUsableInit } from "../src/ipc/init-check";

const good = {
  mode: "setup",
  version: "1.2.3",
  entry: { screen: "s01", next: null, welcomeBack: false, cleanup: false, newRecoveryKey: false, unsafeCode: null },
  runId: "install-20261214T000000Z-abc123",
};

describe("isUsableInit", () => {
  it("accepts a full host init", () => {
    expect(isUsableInit(good)).toBe(true);
  });

  it("rejects an init without an entry (the old host shape renders a blank window)", () => {
    const legacy: Record<string, unknown> = { ...good };
    delete legacy["entry"];
    expect(isUsableInit(legacy)).toBe(false);
  });

  it("rejects non-objects, a bad mode and a missing version", () => {
    expect(isUsableInit(null)).toBe(false);
    expect(isUsableInit("x")).toBe(false);
    expect(isUsableInit({ ...good, mode: "nope" })).toBe(false);
    expect(isUsableInit({ ...good, version: "" })).toBe(false);
  });
});
