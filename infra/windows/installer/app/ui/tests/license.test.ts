import { describe, expect, it } from "vitest";
import { LICENSE_TEXT } from "../src/license";

// The real host never sends the license text: the UI carries LICENSE.txt itself.
describe("license text", () => {
  it("is the bundled LICENSE.txt", () => {
    expect(LICENSE_TEXT).toContain("Elastic License 2.0");
    expect(LICENSE_TEXT.length).toBeGreaterThan(1000);
  });
});
