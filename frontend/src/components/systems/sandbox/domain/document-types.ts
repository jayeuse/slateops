import type { DepartmentSetup, FieldConfig, FieldTypeName } from "./model";

/** The Sandbox document format version that this client reads and writes. */
export const SANDBOX_DOCUMENT_SCHEMA_VERSION = 5;
/** Shown when a file or saved design uses a format before version 5. */
export const SANDBOX_OLDER_FORMAT_MESSAGE =
  "This design uses an older format and cannot be opened.";

export const SANDBOX_DOCUMENT_LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  departments: 100,
  modules: 500,
  fields: 5_000,
  relationships: 1_000,
  fieldMappings: 1_000,
  versions: 50,
  nameCharacters: 80,
  textCharacters: 1_000,
  selectOptions: 100,
  selectOptionCharacters: 100,
  layoutCoordinate: 100_000,
} as const;

export type SandboxFieldValue = string | number | boolean | null;
export type SandboxLayoutBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type SandboxDocumentField = {
  id: string;
  name: string;
  type: FieldTypeName;
  required: boolean;
  closed: boolean;
  description?: string;
  config: FieldConfig;
};
export type SandboxDocumentDepartment = {
  id: string;
  name: string;
  closed: boolean;
  /** BE-SD5: absent unless set; a document without it keeps its stored form. */
  setup?: DepartmentSetup;
};
export type SandboxDocumentModule = {
  id: string;
  departmentId: string;
  name: string;
  closed: boolean;
  titleFieldId: string | null;
  fields: SandboxDocumentField[];
};
export type SandboxFieldMapping = {
  sourceFieldId: string;
  targetFieldId: string;
};
export type SandboxRelationship = {
  id: string;
  name: string;
  sourceModuleId: string;
  targetModuleId: string;
  cardinality: "one-to-one" | "one-to-many" | "many-to-many";
  fieldMappings: SandboxFieldMapping[];
};
export type SandboxFieldReference = {
  moduleId: string;
  fieldId: string;
  relationshipId?: string;
};
export type SandboxDocumentDesign = {
  departments: SandboxDocumentDepartment[];
  modules: SandboxDocumentModule[];
  relationships: SandboxRelationship[];
  layout: Record<string, SandboxLayoutBox>;
};
export type SandboxVersionSnapshot = {
  id: string;
  label: string;
  kind: "checkpoint" | "published" | "imported";
  document: Omit<SandboxDocument, "kind" | "schemaVersion" | "versions">;
  published: boolean;
  date: string;
  note?: string;
};
export type SandboxDocument = {
  kind: "slateops-sandbox";
  schemaVersion: typeof SANDBOX_DOCUMENT_SCHEMA_VERSION;
  design: SandboxDocumentDesign;
  versions?: SandboxVersionSnapshot[];
};
export type SandboxDocumentParseResult =
  { ok: true; document: SandboxDocument } | { ok: false; error: string };
