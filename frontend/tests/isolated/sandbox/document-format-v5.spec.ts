import { expect, test } from "@playwright/test";
import {
  exportSandboxDocument,
  parseSandboxDocument,
  parseSandboxDocumentForApi,
  SANDBOX_OLDER_FORMAT_MESSAGE,
  type SandboxDocument,
} from "../../../src/components/systems/sandbox/domain/document";
import { parseSandboxExportDocument } from "../../../src/components/systems/sandbox/domain/document-parser";
import {
  configuredSandboxDesign,
  documentSelectField,
  documentTextField,
} from "../../helpers/sandbox-fixtures";

const openOptionId = "00000000-0000-4000-8000-000000000031";
const closedOptionId = "00000000-0000-4000-8000-000000000032";

function documentFixture(): SandboxDocument {
  return {
    kind: "slateops-sandbox",
    schemaVersion: 5,
    design: {
      departments: [{ id: "ops", name: "Operations", closed: false }],
      modules: [
        {
          id: "requests",
          departmentId: "ops",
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
      ],
      relationships: [],
      layout: {
        ops: { x: 0, y: 0, width: 360, height: 240 },
        requests: { x: 24, y: 48, width: 280, height: 160 },
      },
    },
  };
}

test("v5 sandbox documents serialize canonically without editor or run state", () => {
  const document = documentFixture();
  const serialized = exportSandboxDocument({
    ...document,
    versions: [
      {
        id: "checkpoint-1",
        label: "Before changes",
        kind: "checkpoint",
        published: false,
        date: "2026-09-20T00:00:00.000Z",
        document: {
          design: document.design,
        },
      },
    ],
  });

  const parsed = parseSandboxDocument(serialized);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.error);
  expect(parsed.document).toEqual(JSON.parse(serialized));
  expect(serialized).not.toContain("undo");
  expect(serialized).not.toContain("runs");
  expect(serialized).not.toContain("trigger");
  expect(serialized).not.toContain("scenario");
});

test("v5 compares Date/Time bounds and values as instants", () => {
  const document = documentFixture();
  document.design.modules[0].titleFieldId = null;
  document.design.modules[0].fields[0] = {
    ...document.design.modules[0].fields[0],
    type: "Date/Time",
    config: {
      kind: "datetime",
      defaultValue: "2024-12-31T23:30:00Z",
      earliest: "2025-01-01T01:00:00+02:00",
      latest: "2025-01-01T00:00:00Z",
    },
  };
  expect(parseSandboxDocument(JSON.stringify(document)).ok).toBe(true);
});

test("v5 accepts compatible text mappings", () => {
  const document = documentFixture();
  document.design.modules.push({
    id: "triage",
    departmentId: "ops",
    name: "Triage",
    closed: false,
    titleFieldId: null,
    fields: [
      {
        id: "notes",
        name: "Notes",
        type: "Long text",
        required: false,
        closed: false,
        config: { kind: "long-text", defaultValue: "" },
      },
    ],
  });
  document.design.layout.triage = {
    x: 400,
    y: 48,
    width: 280,
    height: 160,
  };
  document.design.relationships = [
    {
      id: "request-triage",
      name: "Routes to triage",
      sourceModuleId: "requests",
      targetModuleId: "triage",
      cardinality: "one-to-many",
      fieldMappings: [{ sourceFieldId: "title", targetFieldId: "notes" }],
    },
  ];
  expect(parseSandboxDocument(exportSandboxDocument(document))).toEqual({
    ok: true,
    document,
  });
});

test("API document parsing admits repairable graph defects but portable parsing rejects them", () => {
  const document = documentFixture();
  document.design.departments.push({
    ...document.design.departments[0],
    name: "Duplicate operations",
  });
  document.design.modules[0].departmentId = "missing-department";
  document.design.modules[0].fields.push({
    ...document.design.modules[0].fields[0],
    name: "Duplicate title",
  });
  document.design.relationships = [
    {
      id: "duplicate-relationship",
      name: "One",
      sourceModuleId: "requests",
      targetModuleId: "requests",
      cardinality: "one-to-many",
      fieldMappings: [],
    },
    {
      id: "duplicate-relationship",
      name: "Two",
      sourceModuleId: "requests",
      targetModuleId: "requests",
      cardinality: "one-to-many",
      fieldMappings: [],
    },
  ];
  delete document.design.layout.requests;
  document.design.layout.orphan = { x: 0, y: 0, width: 100, height: 100 };

  const text = JSON.stringify(document);
  expect(parseSandboxDocument(text).ok).toBe(false);
  expect(parseSandboxDocumentForApi(text).ok).toBe(true);
});

test("v5 validates field defaults", () => {
  const variants = [
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Text",
        config: { kind: "text", defaultValue: "four", maxLength: 3 },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Email",
        config: { kind: "email", defaultValue: "not-an-email" },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Text",
        config: { kind: "text", defaultValue: "x".repeat(1_001) },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Email",
        config: { kind: "email", defaultValue: "x".repeat(1_001) },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "URL",
        config: { kind: "url", defaultValue: "x".repeat(1_001) },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Number",
        config: {
          kind: "number",
          defaultValue: 3,
          min: 0,
          max: 10,
          step: 2,
        },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Date",
        config: {
          kind: "date",
          defaultValue: "2025-12-31",
          earliest: "2026-01-01",
          latest: "2026-12-31",
        },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Date",
        config: {
          kind: "date",
          defaultValue: null,
          earliest: "2026-13-01",
        },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Date",
        config: {
          kind: "date",
          defaultValue: null,
          latest: "2026-02-30",
        },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Date/Time",
        config: {
          kind: "datetime",
          defaultValue: null,
          earliest: "2026-01-01T9:00",
        },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "Date/Time",
        config: {
          kind: "datetime",
          defaultValue: null,
          latest: "2026-01-01T09:60",
        },
      };
    },
    (document: SandboxDocument) => {
      document.design.modules[0].fields[0] = {
        ...document.design.modules[0].fields[0],
        type: "URL",
        config: { kind: "url", defaultValue: "ftp://example.test" },
      };
    },
  ];

  for (const mutate of variants) {
    const document = documentFixture();
    mutate(document);
    expect(parseSandboxDocument(JSON.stringify(document)).ok).toBe(false);
  }

  const duplicate = documentFixture();
  duplicate.design.modules.push({
    id: "duplicate-target",
    departmentId: "ops",
    name: "Duplicate target",
    closed: false,
    titleFieldId: null,
    fields: [documentTextField({ id: "duplicate-title", name: "Title" })],
  });
  duplicate.design.layout["duplicate-target"] = {
    x: 400,
    y: 48,
    width: 280,
    height: 160,
  };
  duplicate.design.relationships = [
    {
      id: "duplicate-link",
      name: "Duplicate link",
      sourceModuleId: "requests",
      targetModuleId: "duplicate-target",
      cardinality: "many-to-many",
      fieldMappings: [],
    },
  ];
  duplicate.design.relationships[0].fieldMappings = [
    { sourceFieldId: "title", targetFieldId: "duplicate-title" },
    { sourceFieldId: "title", targetFieldId: "duplicate-title" },
  ];
  expect(parseSandboxDocument(JSON.stringify(duplicate)).ok).toBe(false);
});

test("v5 validates nested version documents", () => {
  const invalidVersion = documentFixture();
  const badDesign = structuredClone(invalidVersion.design);
  badDesign.modules[0].departmentId = "missing-department";
  invalidVersion.versions = [
    {
      id: "bad-version",
      label: "Bad version",
      kind: "checkpoint",
      published: false,
      date: "2026-09-20T00:00:00.000Z",
      document: {
        design: badDesign,
      },
    },
  ];
  expect(parseSandboxDocument(JSON.stringify(invalidVersion)).ok).toBe(false);
});

test("v5 portable history accepts the published kind emitted by the backend", () => {
  const document = documentFixture();
  document.versions = [
    {
      id: "published-version",
      label: "Published structure",
      kind: "published",
      published: true,
      date: "2026-09-20T00:00:00.000Z",
      document: {
        design: document.design,
      },
    },
  ];

  expect(parseSandboxDocument(exportSandboxDocument(document))).toEqual({
    ok: true,
    document,
  });
});

function documentWithSnapshots(count: number): SandboxDocument {
  const document = documentFixture();
  document.versions = Array.from({ length: count }, (_, index) => ({
    id: `version-${index + 1}`,
    label: `Checkpoint ${index + 1}`,
    kind: index === count - 1 ? "published" : "checkpoint",
    published: index === count - 1,
    date: "2026-09-20T00:00:00.000Z",
    document: {
      design: document.design,
    },
  }));
  return document;
}

// Import admission counts every snapshot against the 50-version limit; an
// export attachment can hold 50 checkpoints plus a publication.
for (const row of [
  {
    name: "an import admits 50 snapshots",
    parse: parseSandboxDocument,
    count: 50,
    refused: false,
  },
  {
    name: "an import refuses 51 snapshots",
    parse: parseSandboxDocument,
    count: 51,
    refused: true,
  },
  {
    name: "an export attachment admits 51 snapshots",
    parse: parseSandboxExportDocument,
    count: 51,
    refused: false,
  },
]) {
  test(`version history limit: ${row.name}`, () => {
    const document = documentWithSnapshots(row.count);
    expect(row.parse(JSON.stringify(document))).toEqual(
      row.refused
        ? { ok: false, error: "Version limit exceeded" }
        : { ok: true, document },
    );
  });
}

test("older format files are refused with one clear message and are not converted", () => {
  const versionOne = {
    kind: "slateops-sandbox",
    schemaVersion: 1,
    design: structuredClone(configuredSandboxDesign),
  };
  // A version 4 file (structure plus triggers and scenarios) is refused with
  // the older-format message, not converted.
  const versionFour = {
    ...documentFixture(),
    schemaVersion: 4,
    triggers: [],
    scenarios: [],
  };

  for (const older of [versionOne, versionFour]) {
    expect(parseSandboxDocument(JSON.stringify(older))).toEqual({
      ok: false,
      error: SANDBOX_OLDER_FORMAT_MESSAGE,
    });
  }
  expect(SANDBOX_OLDER_FORMAT_MESSAGE).toBe(
    "This design uses an older format and cannot be opened.",
  );
});

test("v5 parser fails closed for future versions, broken references, incompatible mappings, and runtime state", () => {
  const document = documentFixture();
  const relationshipDocument = structuredClone(document);
  relationshipDocument.design.relationships = [
    {
      id: "bad-mapping",
      name: "Bad mapping",
      sourceModuleId: "requests",
      targetModuleId: "requests",
      cardinality: "one-to-many",
      fieldMappings: [{ sourceFieldId: "title", targetFieldId: "status" }],
    },
  ];

  for (const value of [
    { ...document, schemaVersion: 6 },
    // Unknown top-level keys fail closed, including the removed ones.
    { ...document, triggers: [] },
    { ...document, scenarios: [] },
    relationshipDocument,
    { ...document, runs: [] },
  ]) {
    const result = parseSandboxDocument(JSON.stringify(value));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Invalid documents must be rejected");
  }
});
