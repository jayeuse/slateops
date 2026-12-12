import { expect, test } from "@playwright/test";

import { sandboxIssueDestination } from "../../../src/components/systems/sandbox/domain/issue-destination";

const issue = (code: string, targetId?: string, moduleId?: string) => ({
  code,
  severity: "error" as const,
  message: code,
  ...(targetId === undefined ? {} : { targetId }),
  ...(moduleId === undefined ? {} : { moduleId }),
});

test("an issue without a target opens the Build section", () => {
  expect(
    sandboxIssueDestination(
      issue("module.name_missing"),
      new URLSearchParams(),
    ),
  ).toEqual({ kind: "section", section: "Build" });
});

test("an issue with a target opens Build with the entity selected", () => {
  const destination = sandboxIssueDestination(
    issue("field.default_invalid", "status", "orders"),
    new URLSearchParams(),
  );

  expect(destination.kind).toBe("query");
  if (destination.kind !== "query") throw new Error("Expected a query");
  expect(destination.params.get("section")).toBe("build");
  expect(destination.params.get("inspect")).toBeTruthy();
});

// An issue link never carries the section filter, so it cannot hide the
// entity it opens.
test("an issue link drops the section filter", () => {
  const current = new URLSearchParams("section=build&status=off");
  for (const found of [
    issue("rule.field_missing", "urgent-alert"),
    issue("module.name_missing", "orders"),
  ]) {
    const destination = sandboxIssueDestination(found, current);
    if (destination.kind !== "query") throw new Error("Expected a query");
    expect(destination.params.get("status"), found.code).toBeNull();
  }
});
