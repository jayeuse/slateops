import { expect, test } from "@playwright/test";
import {
  mergeProjectedDesign,
  projectSandboxDocument,
} from "../../../src/components/systems/sandbox/domain/document-bridge";
import type { SandboxDocument } from "../../../src/components/systems/sandbox/domain/document";
import {
  documentSelectField,
  documentTextField,
} from "../../helpers/sandbox-fixtures";

const openOptionId = "00000000-0000-4000-8000-000000000041";
const closedOptionId = "00000000-0000-4000-8000-000000000042";

function fixture(): SandboxDocument {
  return {
    kind: "slateops-sandbox",
    schemaVersion: 5,
    design: {
      departments: [{ id: "operations", name: "Operations", closed: false }],
      modules: [
        {
          id: "requests",
          departmentId: "operations",
          name: "Requests",
          closed: false,
          titleFieldId: "title",
          fields: [
            documentTextField({ id: "title", name: "Title", required: true }),
            documentSelectField({
              id: "status",
              name: "Status",
              defaultValue: openOptionId,
              options: [
                { id: openOptionId, label: "Open" },
                { id: closedOptionId, label: "Closed" },
              ],
            }),
          ],
        },
        {
          id: "equipment",
          departmentId: "operations",
          name: "Equipment",
          closed: false,
          titleFieldId: null,
          fields: [documentTextField({ id: "asset-tag", name: "Asset tag" })],
        },
      ],
      relationships: [
        {
          id: "uses-equipment",
          name: "Uses equipment",
          sourceModuleId: "requests",
          targetModuleId: "equipment",
          cardinality: "one-to-many",
          fieldMappings: [
            { sourceFieldId: "title", targetFieldId: "asset-tag" },
          ],
        },
      ],
      layout: {
        operations: { x: 20, y: 10, width: 700, height: 320 },
        requests: { x: 48, y: 56, width: 280, height: 160 },
        equipment: { x: 376, y: 56, width: 280, height: 132 },
      },
    },
    versions: [
      {
        id: "checkpoint-1",
        label: "Initial checkpoint",
        kind: "checkpoint",
        published: false,
        date: "2026-09-20T00:00:00.000Z",
        document: {
          design: {
            departments: [],
            modules: [],
            relationships: [],
            layout: {},
          },
        },
      },
    ],
  };
}

test("v5 documents project structure to the Designer with no rules", () => {
  const document = fixture();
  const projected = projectSandboxDocument(document);

  expect(projected.modules[0].fields[1]).toMatchObject({
    type: "Select",
    value: openOptionId,
    options: "Open, Closed",
  });
  expect(projected.relationships[0].fieldMappings).toEqual([
    { sourceFieldId: "title", targetFieldId: "asset-tag" },
  ]);
  expect(projected.layout).toEqual(document.design.layout);
  expect(projected.rules).toEqual([]);
});

test("a graph edit merges as structure only and keeps versions", () => {
  const document = fixture();
  const projected = projectSandboxDocument(document);
  const next = structuredClone(projected);
  next.modules[0].name = "Service requests";

  const merged = mergeProjectedDesign(document, projected, next);

  expect(merged).toEqual({
    kind: "slateops-sandbox",
    schemaVersion: 5,
    design: {
      ...document.design,
      modules: document.design.modules.map((item) =>
        item.id === "requests" ? { ...item, name: "Service requests" } : item,
      ),
    },
    versions: document.versions,
  });
  expect(merged).not.toHaveProperty("triggers");
  expect(merged).not.toHaveProperty("scenarios");
});

// N14 (BE-SD5): every Build save rebuilds the design from its projection, so
// the projection carries the setup choice and an unrelated save keeps it; a
// department without one is saved without one.
test("a department's setup choice survives a later unrelated Build save", () => {
  const document = fixture();
  document.design.departments = [
    {
      id: "operations",
      name: "Operations",
      closed: false,
      setup: { groups: true, dashboard: true, category: true, channel: false },
    },
    { id: "finance", name: "Finance", closed: false },
  ];
  document.design.layout.finance = { x: 760, y: 10, width: 360, height: 240 };
  const projected = projectSandboxDocument(document);
  const renamed = structuredClone(projected);
  renamed.modules[0]!.name = "Service requests";

  const saved = mergeProjectedDesign(document, projected, renamed);

  expect(saved.design.modules[0]?.name).toBe("Service requests");
  expect(saved.design.departments[0]?.setup).toEqual({
    groups: true,
    dashboard: true,
    category: true,
    channel: false,
  });
  expect(saved.design.departments[1]).toEqual({
    id: "finance",
    name: "Finance",
    closed: false,
  });
});
