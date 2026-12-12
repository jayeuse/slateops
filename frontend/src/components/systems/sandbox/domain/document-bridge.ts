import type { SandboxCanvasLayout } from "@/lib/sandbox/model";
import {
  canonicalFieldType,
  normalizeField,
  type Design,
  type Field,
  type FieldConfig,
} from "./model";
import type {
  SandboxDocumentDesign,
  SandboxDocumentField,
  SandboxDocument,
  SandboxLayoutBox,
  SandboxRelationship,
} from "./document";
import { SANDBOX_DOCUMENT_SCHEMA_VERSION } from "./document";

function legacyFieldValue(config: FieldConfig): string {
  if (
    config.kind === "text" ||
    config.kind === "long-text" ||
    config.kind === "email" ||
    config.kind === "url"
  )
    return config.defaultValue;
  if (config.kind === "number" || config.kind === "integer")
    return config.defaultValue === null ? "" : String(config.defaultValue);
  if (config.kind === "date" || config.kind === "datetime")
    return config.defaultValue ?? "";
  if (config.kind === "checkbox") return String(config.defaultValue);
  if (config.kind === "select") return config.defaultValue ?? "";
  return "";
}

function legacyFieldOptions(config: FieldConfig): string {
  return config.kind === "select"
    ? config.options.map((option) => option.label).join(", ")
    : "";
}

function documentFieldToLegacy(field: SandboxDocumentField): Field {
  return {
    id: field.id,
    name: field.name,
    type: field.type,
    required: field.required,
    value: legacyFieldValue(field.config),
    options: legacyFieldOptions(field.config),
    closed: field.closed,
    ...(field.description === undefined
      ? {}
      : { description: field.description }),
    config: structuredClone(field.config),
  };
}

function legacyCardinality(
  cardinality: SandboxRelationship["cardinality"],
): "One-to-one" | "One-to-many" | "Many-to-many" {
  switch (cardinality) {
    case "one-to-one":
      return "One-to-one";
    case "one-to-many":
      return "One-to-many";
    case "many-to-many":
      return "Many-to-many";
  }
}

function documentCardinality(
  cardinality: string,
): SandboxRelationship["cardinality"] {
  if (cardinality === "One-to-one") return "one-to-one";
  if (cardinality === "Many-to-many") return "many-to-many";
  return "one-to-many";
}

/**
 * Adapts the persisted document for the Designer UI. The Sandbox holds
 * structure only, so the projection carries no rules.
 */
export function projectSandboxDocument(document: SandboxDocument): Design {
  const layout = structuredClone(document.design.layout) as SandboxCanvasLayout;
  const designWithoutRules: Omit<Design, "rules"> = {
    layout,
    // N14: the projection carries the setup choice, so every save keeps it.
    departments: document.design.departments.map((department) => ({
      id: department.id,
      name: department.name,
      closed: department.closed,
      ...(department.setup === undefined
        ? {}
        : { setup: { ...department.setup } }),
    })),
    modules: document.design.modules.map((sandboxModule) => ({
      id: sandboxModule.id,
      department: sandboxModule.departmentId,
      name: sandboxModule.name,
      closed: sandboxModule.closed,
      titleFieldId: sandboxModule.titleFieldId,
      fields: sandboxModule.fields.map((field) => documentFieldToLegacy(field)),
      x: document.design.layout[sandboxModule.id]?.x ?? 0,
      y: document.design.layout[sandboxModule.id]?.y ?? 0,
    })),
    relationships: document.design.relationships.map((relationship) => ({
      id: relationship.id,
      name: relationship.name,
      source: relationship.sourceModuleId,
      target: relationship.targetModuleId,
      cardinality: legacyCardinality(relationship.cardinality),
      fieldMappings: relationship.fieldMappings.map((mapping) => ({
        ...mapping,
      })),
    })),
  };
  return { ...designWithoutRules, rules: [] };
}

/**
 * Applies Designer edits to the persisted document. The document holds
 * structure only: designing never reads or writes triggers.
 */
export function mergeProjectedDesign(
  document: SandboxDocument,
  previousProjected: Design,
  nextDesign: Design,
): SandboxDocument {
  void previousProjected;
  return {
    kind: "slateops-sandbox",
    schemaVersion: SANDBOX_DOCUMENT_SCHEMA_VERSION,
    design: documentDesign(nextDesign),
    ...(document.versions === undefined
      ? {}
      : { versions: structuredClone(document.versions) }),
  };
}
