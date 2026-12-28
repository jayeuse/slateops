import { expect, test } from "@playwright/test";
import { sectionFromSearch } from "../../../src/components/systems/sandbox/domain/section";

test("legacy section addresses open Build while build and history open their sections", () => {
  const addresses: Array<[string | null, string]> = [
    [null, "Build"],
    ["build", "Build"],
    ["history", "History"],
    ["triggers", "Build"],
    ["test", "Build"],
    ["trigger", "Build"],
    ["simulation", "Build"],
    ["designer", "Build"],
    ["preview", "Build"],
    ["versions", "History"],
    ["History", "History"],
    ["unknown", "Build"],
  ];
  for (const [section, expected] of addresses)
    expect(sectionFromSearch(section), String(section)).toBe(expected);
  expect(
    sectionFromSearch(new URLSearchParams("rule=sample-quiet").get("section")),
  ).toBe("Build");
});
