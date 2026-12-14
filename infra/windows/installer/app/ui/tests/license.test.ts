import { describe, expect, it } from "vitest";
import { LICENSE_TEXT, licenseFor } from "../src/license";

// The real host never sends the license text: the UI carries LICENSE.txt itself.
describe("license text", () => {
  it("is the bundled LICENSE.txt", () => {
    expect(LICENSE_TEXT).toContain("Elastic License 2.0");
    expect(LICENSE_TEXT.length).toBeGreaterThan(1000);
  });

  it("falls back to the bundled text when the host seed has none", () => {
    expect(licenseFor({})).toBe(LICENSE_TEXT);
    expect(licenseFor({ license: "" })).toBe(LICENSE_TEXT);
  });

  it("keeps a license the seed does carry (mock scenarios)", () => {
    expect(licenseFor({ license: "Mock license." })).toBe("Mock license.");
  });
});
