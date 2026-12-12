import type {
  SandboxDocumentDepartment,
  SandboxDocumentField,
  SandboxDocumentModule,
  SandboxRelationship,
  SandboxDocumentV4,
} from "./document-types";
import { SANDBOX_DOCUMENT_SCHEMA_VERSION } from "./document-types";
import {
  SANDBOX_TEMPLATE_DEFINITIONS,
  type CustomField,
  type ModuleDefinition,
  type RelationshipDefinition,
  type TemplateDefinition,
} from "./template-definitions";

export type SandboxOrganizationTemplate = {
  id: string;
  name: string;
  category: string;
  description: string;
  recommendedFor: string[];
  highlights: string[];
  document: SandboxDocumentV4;
  createDocument: () => SandboxDocumentV4;
};

const fieldId = (moduleId: string, key: string) => `${moduleId}-${key}`;

function singularModuleName(name: string): string {
  const compound: Record<string, string> = {
    "Bills of material": "Bill of material",
    "Returns and refunds": "Return and refund",
    "Stores and channels": "Store and channel",
  };
  return compound[name] ?? name.replace(/ies$/, "y").replace(/s$/, "");
}

function field(
  moduleId: string,
  [key, name, type, required = false, selectOptions = []]: CustomField,
): SandboxDocumentField {
  const base = {
    id: fieldId(moduleId, key),
    name,
    type,
    required,
    closed: false,
  };
  switch (type) {
    case "Text":
      return {
        ...base,
        config: { kind: "text", defaultValue: "", maxLength: 200 },
      };
    case "Long text":
      return {
        ...base,
        config: { kind: "long-text", defaultValue: "", maxLength: 1_000 },
      };
    case "Number":
      return {
        ...base,
        config: { kind: "number", defaultValue: null, step: 0.01 },
      };
    case "Integer":
      return {
        ...base,
        config: { kind: "integer", defaultValue: null, step: 1 },
      };
    case "Date":
      return { ...base, config: { kind: "date", defaultValue: null } };
    case "Date/Time":
      return { ...base, config: { kind: "datetime", defaultValue: null } };
    case "Checkbox":
      return { ...base, config: { kind: "checkbox", defaultValue: false } };
    case "Select":
      return {
        ...base,
        config: {
          kind: "select",
          defaultValue: null,
          options: selectOptions.map((label) => ({
            id: crypto.randomUUID(),
            label,
          })),
        },
      };
    case "User":
      return { ...base, config: { kind: "user" } };
    case "Email":
      return {
        ...base,
        config: { kind: "email", defaultValue: "", maxLength: 254 },
      };
    case "URL":
      return {
        ...base,
        config: { kind: "url", defaultValue: "", maxLength: 1_000 },
      };
  }
}

function buildModule(definition: ModuleDefinition): SandboxDocumentModule {
  const [id, departmentId, name, customFields] = definition;
  return {
    id,
    departmentId,
    name,
    closed: false,
    titleFieldId: null,
    fields: [
      field(id, ["id", `${singularModuleName(name)} ID`, "Text", true]),
      field(id, [
        "status",
        "Status",
        "Select",
        true,
        ["Draft", "Active", "On hold", "Complete", "Cancelled"],
      ]),
      field(id, ["needs-review", "Needs review", "Checkbox"]),
      ...customFields.map((item) => field(id, item)),
    ],
  };
}

function relationship([
  id,
  name,
  sourceModuleId,
  targetModuleId,
  cardinality = "one-to-many",
]: RelationshipDefinition): SandboxRelationship {
  return {
    id,
    name,
    sourceModuleId,
    targetModuleId,
    cardinality,
    fieldMappings: [],
  };
}

function layoutFor(
  departments: SandboxDocumentDepartment[],
  modules: SandboxDocumentModule[],
): SandboxDocumentV4["design"]["layout"] {
  return Object.fromEntries(
    departments.flatMap((item, departmentIndex) => {
      const children = modules.filter(
        (module) => module.departmentId === item.id,
      );
      const x = departmentIndex * 760;
      return [
        [
          item.id,
          {
            x,
            y: 0,
            width: 700,
            height: 100 + Math.ceil(children.length / 2) * 360,
          },
        ] as const,
        ...children.map(
          (child, childIndex) =>
            [
              child.id,
              {
                x: x + 30 + (childIndex % 2) * 330,
                y: 60 + Math.floor(childIndex / 2) * 360,
                width: 300,
                height: 300,
              },
            ] as const,
        ),
      ];
    }),
  );
}

function buildTemplate(
  definition: TemplateDefinition,
): SandboxOrganizationTemplate {
  const departments = definition.departments.map(([id, name]) => ({
    id,
    name,
    closed: false,
  }));
  const modules = definition.modules.map(buildModule);
  const relationships = definition.relationships.map(relationship);
  const document: SandboxDocumentV4 = {
    kind: "slateops-sandbox",
    schemaVersion: SANDBOX_DOCUMENT_SCHEMA_VERSION,
    design: {
      departments,
      modules,
      relationships,
      layout: layoutFor(departments, modules),
    },
    // Triggers retire (AC-2): an organization template creates none.
    triggers: [],
    scenarios: [],
  };
  return {
    id: definition.id,
    name: definition.name,
    category: definition.category,
    description: definition.description,
    recommendedFor: [...definition.recommendedFor],
    highlights: [...definition.highlights],
    document,
    createDocument: () => structuredClone(document),
  };
}

export const SANDBOX_ORGANIZATION_TEMPLATES =
  SANDBOX_TEMPLATE_DEFINITIONS.map(buildTemplate);

export function sandboxTemplateStats(template: SandboxOrganizationTemplate) {
  return {
    departments: template.document.design.departments.length,
    modules: template.document.design.modules.length,
    fields: template.document.design.modules.reduce(
      (total, item) => total + item.fields.length,
      0,
    ),
    relationships: template.document.design.relationships.length,
  };
}
