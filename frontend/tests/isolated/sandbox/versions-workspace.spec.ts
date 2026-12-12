import { expect, test } from "@playwright/test";
import {
  canonicalVersionChanges,
  versionCompareHint,
} from "../../../src/components/systems/sandbox/components/versions-workspace";
import type { SandboxVersion } from "../../../src/components/systems/sandbox/state/api";
import type { SandboxDocument } from "../../../src/components/systems/sandbox/domain/document";

function document(): SandboxDocument {
  return {
    kind: "slateops-sandbox",
    schemaVersion: 5,
    design: {
      departments: [{ id: "ops", name: "Operations", closed: false }],
      modules: [],
      relationships: [],
      layout: { ops: { x: 0, y: 0, width: 360, height: 240 } },
    },
  };
}

test("version comparison reports structural changes", () => {
  const before = document();
  const after = structuredClone(before);
  after.design.departments[0].name = "Field operations";

  expect(canonicalVersionChanges(before, after)).toContain(
    "Department changed: Operations → Field operations",
  );
});

test("version comparison reports no structural changes as the empty state", () => {
  expect(canonicalVersionChanges(document(), document())).toEqual([
    "No structural changes since the last publication.",
  ]);
});

test("the compare hint names the chosen pair instead of asking for two versions", () => {
  const versions = [
    { id: "first", label: "Before import", sequence: 2 },
    { id: "second", label: "Published", sequence: 5 },
  ] as SandboxVersion[];

  expect(versionCompareHint(versions.slice(0, 1), "first", "first")).toBe(
    "Save at least two versions to compare them.",
  );
  expect(versionCompareHint(versions, "first", "first")).toBe(
    "Choose two different versions to compare.",
  );
  expect(versionCompareHint(versions, "first", "second")).toBe(
    "Ready to compare Before import (v2) with Published (v5).",
  );
});
