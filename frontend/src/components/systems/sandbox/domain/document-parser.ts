import {
  dateRangeFits,
  dateTimeInstant,
  dateValueInRange,
} from "./date-values";
import {
  canonicalFieldType,
  normalizeField,
  type DepartmentSetup,
  type FieldConfig,
} from "./model";
import {
  SANDBOX_DOCUMENT_LIMITS,
  type SandboxDocumentParseResult,
  type SandboxFieldValue,
  type SandboxLayoutBox,
  type SandboxFieldMapping,
  type SandboxDocument,
  type SandboxDocumentField,
  type SandboxDocumentDesign,
  type SandboxDocumentDepartment,
  type SandboxDocumentModule,
  type SandboxRelationship,
  type SandboxVersionSnapshot,
  SANDBOX_DOCUMENT_SCHEMA_VERSION,
  SANDBOX_OLDER_FORMAT_MESSAGE,
} from "./document-types";

type UnknownRecord = Record<string, unknown>;

function exactKeys(
  source: UnknownRecord,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(source).find((key) => !allowed.includes(key));
  if (unknown) throw new Error(`${label} contains unknown property ${unknown}`);
}

function record(value: unknown, label: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as UnknownRecord;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

function uuid(value: unknown, label: string): string {
  const parsed = string(value, label);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      parsed,
    )
  )
    throw new Error(`${label} must be a UUID`);
  return parsed;
}

function boundedString(
  value: unknown,
  label: string,
  max: number = SANDBOX_DOCUMENT_LIMITS.textCharacters,
): string {
  const parsed = string(value, label);
  if (!parsed.trim()) throw new Error(`${label} is required`);
  if (parsed.length > max) throw new Error(`${label} is too long`);
  return parsed;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${label} must be a finite number`);
  return value;
}

function optionalFiniteNumber(
  value: unknown,
  label: string,
): number | undefined {
  return value === undefined || value === null
    ? undefined
    : finiteNumber(value, label);
}

function parseFieldConfig(value: unknown): FieldConfig {
  const source = record(value, "field config");
  const kind = string(source.kind, "field config kind");
  if (["text", "long-text", "email", "url"].includes(kind)) {
    exactKeys(source, ["kind", "defaultValue", "maxLength"], "field config");
    const maxLength = optionalFiniteNumber(
      source.maxLength,
      "field config maxLength",
    );
    if (
      maxLength !== undefined &&
      (!Number.isInteger(maxLength) ||
        maxLength < 1 ||
        maxLength > SANDBOX_DOCUMENT_LIMITS.textCharacters)
    )
      throw new Error("field config maxLength is invalid");
    const defaultValue = string(
      source.defaultValue,
      "field config defaultValue",
    );
    if (defaultValue.length > SANDBOX_DOCUMENT_LIMITS.textCharacters)
      throw new Error("field config defaultValue is too long");
    return {
      kind: kind as "text" | "long-text" | "email" | "url",
      defaultValue,
      ...(maxLength === undefined ? {} : { maxLength }),
    };
  }
  if (kind === "number" || kind === "integer") {
    exactKeys(
      source,
      ["kind", "defaultValue", "min", "max", "step"],
      "field config",
    );
    const defaultValue = source.defaultValue;
    if (
      defaultValue !== null &&
      (typeof defaultValue !== "number" || !Number.isFinite(defaultValue))
    )
      throw new Error(
        "field config defaultValue must be a finite number or null",
      );
    const min = optionalFiniteNumber(source.min, "field config min");
    const max = optionalFiniteNumber(source.max, "field config max");
    const step = optionalFiniteNumber(source.step, "field config step");
    if (
      (min !== undefined && max !== undefined && min > max) ||
      (step !== undefined && step <= 0)
    )
      throw new Error("field config numeric bounds are invalid");
    if (
      kind === "integer" &&
      [defaultValue, min, max, step].some(
        (item) =>
          item !== undefined && item !== null && !Number.isInteger(item),
      )
    )
      throw new Error("integer field config must use whole numbers");
    return {
      kind,
      defaultValue,
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
      ...(step === undefined ? {} : { step }),
    };
  }
  if (kind === "date" || kind === "datetime") {
    exactKeys(
      source,
      ["kind", "defaultValue", "earliest", "latest"],
      "field config",
    );
    const defaultValue = source.defaultValue;
    if (defaultValue !== null && typeof defaultValue !== "string")
      throw new Error("field config defaultValue must be a string or null");
    const earliest =
      source.earliest === undefined || source.earliest === null
        ? undefined
        : string(source.earliest, "field config earliest");
    const latest =
      source.latest === undefined || source.latest === null
        ? undefined
        : string(source.latest, "field config latest");
    const valid = kind === "date" ? validDate : validDateTime;
    if (
      (earliest !== undefined && !valid(earliest)) ||
      (latest !== undefined && !valid(latest))
    )
      throw new Error("field config date bounds are invalid");
    if (earliest !== undefined && latest !== undefined) {
      const earliestInstant = dateTimeInstant(earliest);
      const latestInstant = dateTimeInstant(latest);
      const ordered =
        kind === "date"
          ? earliest <= latest
          : earliestInstant !== undefined &&
            latestInstant !== undefined &&
            earliestInstant <= latestInstant;
      if (!ordered) throw new Error("field config date bounds are invalid");
    }
    return {
      kind,
      defaultValue,
      ...(earliest === undefined ? {} : { earliest }),
      ...(latest === undefined ? {} : { latest }),
    };
  }
  if (kind === "checkbox") {
    exactKeys(source, ["kind", "defaultValue"], "field config");
    return {
      kind,
      defaultValue: boolean(source.defaultValue, "field config defaultValue"),
    };
  }
  if (kind === "user") {
    exactKeys(source, ["kind"], "field config");
    return { kind };
  }
  if (kind === "select") {
    exactKeys(source, ["kind", "defaultValue", "options"], "field config");
    if (source.defaultValue !== null && typeof source.defaultValue !== "string")
      throw new Error("field config defaultValue must be a string or null");
    const options = array(source.options, "field config options").map(
      (item) => {
        const option = record(item, "field config option");
        exactKeys(option, ["id", "label"], "field config option");
        return {
          id: uuid(option.id, "field config option id"),
          label: boundedString(
            option.label,
            "field config option label",
            SANDBOX_DOCUMENT_LIMITS.selectOptionCharacters,
          ),
        };
      },
    );
    if (
      options.length > SANDBOX_DOCUMENT_LIMITS.selectOptions ||
      new Set(options.map((option) => option.id)).size !== options.length ||
      new Set(options.map((option) => option.label)).size !== options.length
    )
      throw new Error("field config options are invalid");
    if (
      source.defaultValue !== null &&
      !options.some((option) => option.id === source.defaultValue)
    )
      throw new Error("field config defaultValue must be a select option");
    return {
      kind,
      defaultValue: source.defaultValue as string | null,
      options,
    };
  }
  throw new Error("field config kind is invalid");
}

function parseField(value: unknown): SandboxDocumentField {
  const source = record(value, "field");
  exactKeys(
    source,
    ["id", "name", "type", "required", "closed", "description", "config"],
    "field",
  );
  const type = canonicalFieldType(string(source.type, "field type"));
  if (!type) throw new Error("field type is unsupported");
  const config = parseFieldConfig(source.config);
  const expectedKind = normalizeField({
    id: "type",
    name: "type",
    type,
    required: false,
    value: "",
    options: "",
    closed: false,
  }).config.kind;
  if (config.kind !== expectedKind)
    throw new Error("field config does not match field type");
  const description =
    source.description === undefined || source.description === null
      ? undefined
      : string(source.description, "field description");
  if ((description?.length ?? 0) > SANDBOX_DOCUMENT_LIMITS.textCharacters)
    throw new Error("field description is too long");
  const field: SandboxDocumentField = {
    id: boundedString(source.id, "field id"),
    name: boundedString(
      source.name,
      "field name",
      SANDBOX_DOCUMENT_LIMITS.nameCharacters,
    ),
    type,
    required: boolean(source.required, "field required"),
    closed: boolean(source.closed, "field closed"),
    ...(description === undefined ? {} : { description }),
    config,
  };
  if (
    config.kind !== "user" &&
    !valueMatchesField(config.defaultValue, field, false)
  )
    throw new Error("field config defaultValue does not match its field");
  return field;
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.valueOf()) && parsed.toISOString().startsWith(value)
  );
}

function validDateTime(value: string): boolean {
  return dateTimeInstant(value) !== undefined;
}

function validHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function valueMatchesField(
  value: SandboxFieldValue,
  field: SandboxDocumentField,
  enforceRequired = true,
): boolean {
  if (value === null) return !enforceRequired || !field.required;
  if (
    enforceRequired &&
    field.required &&
    typeof value === "string" &&
    !value.trim()
  )
    return false;
  switch (field.config.kind) {
    case "number": {
      if (typeof value !== "number") return false;
      if (field.config.min !== undefined && value < field.config.min)
        return false;
      if (field.config.max !== undefined && value > field.config.max)
        return false;
      if (field.config.step !== undefined) {
        const steps = (value - (field.config.min ?? 0)) / field.config.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-9) return false;
      }
      return true;
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) return false;
      if (field.config.min !== undefined && value < field.config.min)
        return false;
      if (field.config.max !== undefined && value > field.config.max)
        return false;
      const step = field.config.step ?? 1;
      const steps = (value - (field.config.min ?? 0)) / step;
      return Math.abs(steps - Math.round(steps)) <= 1e-9;
    }
    case "checkbox":
      return typeof value === "boolean";
    case "select":
      return (
        typeof value === "string" &&
        field.config.options.some((option) => option.id === value)
      );
    case "user":
      return (
        typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        )
      );
    case "date":
      return (
        typeof value === "string" &&
        validDate(value) &&
        (field.config.earliest === undefined ||
          value >= field.config.earliest) &&
        (field.config.latest === undefined || value <= field.config.latest)
      );
    case "datetime":
      return (
        typeof value === "string" &&
        dateValueInRange(
          "datetime",
          value,
          field.config.earliest,
          field.config.latest,
        )
      );
    case "email":
      return (
        typeof value === "string" &&
        (value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) &&
        (field.config.maxLength === undefined ||
          value.length <= field.config.maxLength)
      );
    case "url":
      return (
        typeof value === "string" &&
        (value === "" || validHttpUrl(value)) &&
        (field.config.maxLength === undefined ||
          value.length <= field.config.maxLength)
      );
    case "text":
    case "long-text":
      return (
        typeof value === "string" &&
        (field.config.maxLength === undefined ||
          value.length <= field.config.maxLength)
      );
  }
}

function parseLayout(value: unknown): Record<string, SandboxLayoutBox> {
  const source = record(value, "layout");
  return Object.fromEntries(
    Object.entries(source).map(([id, rawBox]) => {
      const box = record(rawBox, "layout box");
      exactKeys(box, ["x", "y", "width", "height"], "layout box");
      const parsed: SandboxLayoutBox = {
        x: finiteNumber(box.x, "layout x"),
        y: finiteNumber(box.y, "layout y"),
        width: finiteNumber(box.width, "layout width"),
        height: finiteNumber(box.height, "layout height"),
      };
      if (
        Object.values(parsed).some(
          (item) => Math.abs(item) > SANDBOX_DOCUMENT_LIMITS.layoutCoordinate,
        ) ||
        parsed.width <= 0 ||
        parsed.height <= 0
      )
        throw new Error("layout box is outside the supported range");
      return [boundedString(id, "layout ID"), parsed];
    }),
  );
}

const DEPARTMENT_SETUP_ITEMS = [
  "groups",
  "dashboard",
  "category",
  "channel",
] as const;

/**
 * BE-SD5: an optional object of strict booleans, each on unless it says
 * false; null, like a missing value, means every item is on.
 */
function parseDepartmentSetup(value: unknown): DepartmentSetup | undefined {
  if (value === undefined || value === null) return undefined;
  const source = record(value, "department setup");
  exactKeys(source, DEPARTMENT_SETUP_ITEMS, "department setup");
  const item = (key: (typeof DEPARTMENT_SETUP_ITEMS)[number]) =>
    source[key] === undefined
      ? true
      : boolean(source[key], `department setup ${key}`);
  return {
    groups: item("groups"),
    dashboard: item("dashboard"),
    category: item("category"),
    channel: item("channel"),
  };
}

function parseDesign(value: unknown, semantic = true): SandboxDocumentDesign {
  const source = record(value, "design");
  exactKeys(
    source,
    ["departments", "modules", "relationships", "layout"],
    "design",
  );
  const departments = array(source.departments, "departments");
  const modules = array(source.modules, "modules");
  const relationships = array(source.relationships, "relationships");
  if (
    departments.length > SANDBOX_DOCUMENT_LIMITS.departments ||
    modules.length > SANDBOX_DOCUMENT_LIMITS.modules ||
    relationships.length > SANDBOX_DOCUMENT_LIMITS.relationships
  )
    throw new Error("design entity limit exceeded");
  const parsedDepartments = departments.map(
    (item): SandboxDocumentDepartment => {
      const source = record(item, "department");
      exactKeys(source, ["id", "name", "closed", "setup"], "department");
      const setup = parseDepartmentSetup(source.setup);
      return {
        id: boundedString(source.id, "department id"),
        name: boundedString(
          source.name,
          "department name",
          SANDBOX_DOCUMENT_LIMITS.nameCharacters,
        ),
        closed: boolean(source.closed, "department closed"),
        // Absent stays absent, so the document keeps its stored form.
        ...(setup === undefined ? {} : { setup }),
      };
    },
  );
  const parsedModules = modules.map((item): SandboxDocumentModule => {
    const source = record(item, "module");
    exactKeys(
      source,
      ["id", "departmentId", "name", "closed", "titleFieldId", "fields"],
      "module",
    );
    const fields = array(source.fields, "module fields").map(parseField);
    const titleFieldId =
      source.titleFieldId === null
        ? null
        : boundedString(source.titleFieldId, "module titleFieldId");
    return {
      id: boundedString(source.id, "module id"),
      departmentId: boundedString(source.departmentId, "module departmentId"),
      name: boundedString(
        source.name,
        "module name",
        SANDBOX_DOCUMENT_LIMITS.nameCharacters,
      ),
      closed: boolean(source.closed, "module closed"),
      titleFieldId,
      fields,
    };
  });
  if (
    parsedModules.reduce((count, item) => count + item.fields.length, 0) >
    SANDBOX_DOCUMENT_LIMITS.fields
  )
    throw new Error("Field limit exceeded");
  if (semantic) {
    assertUnique(
      parsedDepartments.map((item) => item.id),
      "department IDs",
    );
    assertUnique(
      parsedModules.map((item) => item.id),
      "module IDs",
    );
  }
  for (const sandboxModule of parsedModules) {
    if (
      semantic &&
      !parsedDepartments.some(
        (department) => department.id === sandboxModule.departmentId,
      )
    )
      throw new Error("Module department does not exist");
    if (semantic)
      assertUnique(
        sandboxModule.fields.map((field) => field.id),
        "field IDs",
      );
    if (semantic && sandboxModule.titleFieldId !== null) {
      const titleField = sandboxModule.fields.find(
        (field) => field.id === sandboxModule.titleFieldId,
      );
      if (
        !titleField ||
        titleField.closed ||
        ![
          "Text",
          "Long text",
          "Email",
          "URL",
          "Integer",
          "Number",
          "Select",
        ].includes(titleField.type)
      )
        throw new Error(
          "module titleFieldId must refer to an active title field",
        );
    }
  }
  const parsedRelationships = relationships.map((item): SandboxRelationship => {
    const source = record(item, "relationship");
    exactKeys(
      source,
      [
        "id",
        "name",
        "sourceModuleId",
        "targetModuleId",
        "cardinality",
        "fieldMappings",
      ],
      "relationship",
    );
    const cardinality = string(source.cardinality, "relationship cardinality");
    if (!["one-to-one", "one-to-many", "many-to-many"].includes(cardinality))
      throw new Error("relationship cardinality is invalid");
    const fieldMappings = array(
      source.fieldMappings,
      "relationship fieldMappings",
    ).map((mapping): SandboxFieldMapping => {
      const source = record(mapping, "field mapping");
      exactKeys(source, ["sourceFieldId", "targetFieldId"], "field mapping");
      return {
        sourceFieldId: boundedString(source.sourceFieldId, "sourceFieldId"),
        targetFieldId: boundedString(source.targetFieldId, "targetFieldId"),
      };
    });
    if (fieldMappings.length > SANDBOX_DOCUMENT_LIMITS.fieldMappings)
      throw new Error("field mapping limit exceeded");
    return {
      id: boundedString(source.id, "relationship id"),
      name: boundedString(
        source.name,
        "relationship name",
        SANDBOX_DOCUMENT_LIMITS.nameCharacters,
      ),
      sourceModuleId: boundedString(
        source.sourceModuleId,
        "relationship sourceModuleId",
      ),
      targetModuleId: boundedString(
        source.targetModuleId,
        "relationship targetModuleId",
      ),
      cardinality: cardinality as SandboxRelationship["cardinality"],
      fieldMappings,
    };
  });
  if (semantic)
    assertUnique(
      parsedRelationships.map((item) => item.id),
      "relationship IDs",
    );
  if (semantic)
    for (const relationship of parsedRelationships)
      validateRelationship(relationship, parsedModules);
  const layout = parseLayout(source.layout);
  const layoutIds = new Set(Object.keys(layout));
  const expectedLayoutIds = [...parsedDepartments, ...parsedModules].map(
    (item) => item.id,
  );
  if (
    semantic &&
    (layoutIds.size !== expectedLayoutIds.length ||
      expectedLayoutIds.some((id) => !layoutIds.has(id)))
  )
    throw new Error("layout must contain exactly every department and module");
  return {
    departments: parsedDepartments,
    modules: parsedModules,
    relationships: parsedRelationships,
    layout,
  };
}

function assertUnique(ids: readonly string[], label: string): void {
  if (new Set(ids).size !== ids.length)
    throw new Error(`${label} must be unique`);
}

function compatibleFields(
  source: SandboxDocumentField,
  target: SandboxDocumentField,
): boolean {
  if (!source.required && target.required) return false;
  const sourceKind = source.config.kind;
  const targetKind = target.config.kind;
  const sourceMaximum =
    sourceKind === "text" ||
    sourceKind === "long-text" ||
    sourceKind === "email" ||
    sourceKind === "url"
      ? source.config.maxLength
      : undefined;
  const targetMaximum =
    targetKind === "text" ||
    targetKind === "long-text" ||
    targetKind === "email" ||
    targetKind === "url"
      ? target.config.maxLength
      : undefined;
  const maximumFits =
    targetMaximum === undefined ||
    (sourceMaximum !== undefined && sourceMaximum <= targetMaximum);
  const rangeFits = <T extends string | number>(
    sourceMinimum: T | undefined,
    sourceMaximum: T | undefined,
    targetMinimum: T | undefined,
    targetMaximum: T | undefined,
  ) =>
    (targetMinimum === undefined ||
      (sourceMinimum !== undefined && sourceMinimum >= targetMinimum)) &&
    (targetMaximum === undefined ||
      (sourceMaximum !== undefined && sourceMaximum <= targetMaximum));
  const numericStepFits = (
    sourceMinimum: number | undefined,
    sourceStep: number | undefined,
    targetMinimum: number | undefined,
    targetStep: number | undefined,
  ) => {
    if (targetStep === undefined) return true;
    if (sourceStep === undefined) return false;
    const quotient = sourceStep / targetStep;
    const base = ((sourceMinimum ?? 0) - (targetMinimum ?? 0)) / targetStep;
    return (
      Math.abs(quotient - Math.round(quotient)) <= 1e-9 &&
      Math.abs(base - Math.round(base)) <= 1e-9
    );
  };
  if (sourceKind === "select") {
    if (targetKind !== "select") return false;
    const targetOptions = target.config.options;
    return source.config.options.every((item) =>
      targetOptions.some((candidate) => candidate.label === item.label),
    );
  }
  if (sourceKind === "number" || sourceKind === "integer") {
    if (targetKind !== "number" && sourceKind !== targetKind) return false;
    return (
      rangeFits(
        source.config.min,
        source.config.max,
        target.config.min,
        target.config.max,
      ) &&
      numericStepFits(
        source.config.min,
        source.config.step ?? (sourceKind === "integer" ? 1 : undefined),
        target.config.min,
        target.config.step,
      )
    );
  }
  if (sourceKind === "date" || sourceKind === "datetime") {
    if (targetKind !== sourceKind) return false;
    return dateRangeFits(
      sourceKind,
      source.config.earliest,
      source.config.latest,
      target.config.earliest,
      target.config.latest,
    );
  }
  if (sourceKind === targetKind)
    return sourceMaximum === undefined && targetMaximum === undefined
      ? true
      : maximumFits;
  if (
    ["text", "long-text", "email", "url"].includes(sourceKind) &&
    ["text", "long-text"].includes(targetKind)
  )
    return maximumFits;
  return false;
}

function validateRelationship(
  relationship: SandboxRelationship,
  modules: readonly SandboxDocumentModule[],
): void {
  const source = modules.find(
    (item) => item.id === relationship.sourceModuleId,
  );
  const target = modules.find(
    (item) => item.id === relationship.targetModuleId,
  );
  if (!source || !target || source.id === target.id)
    throw new Error("relationship modules are invalid");
  const mappingKeys = new Set<string>();
  for (const mapping of relationship.fieldMappings) {
    const sourceField = source.fields.find(
      (item) => item.id === mapping.sourceFieldId,
    );
    const targetField = target.fields.find(
      (item) => item.id === mapping.targetFieldId,
    );
    if (
      !sourceField ||
      !targetField ||
      sourceField.closed ||
      targetField.closed ||
      !compatibleFields(sourceField, targetField)
    )
      throw new Error("relationship field mapping is invalid");
    const key = `${mapping.sourceFieldId}\u0000${mapping.targetFieldId}`;
    if (mappingKeys.has(key))
      throw new Error("relationship field mappings must be unique");
    mappingKeys.add(key);
  }
}

function parseDocumentContents(
  source: UnknownRecord,
  semantic = true,
): Omit<SandboxDocument, "kind" | "schemaVersion" | "versions"> {
  return {
    design: parseDesign(source.design, semantic),
  };
}

function parseVersion(value: unknown, semantic = true): SandboxVersionSnapshot {
  const source = record(value, "version snapshot");
  exactKeys(
    source,
    ["id", "label", "kind", "document", "published", "date", "note"],
    "version snapshot",
  );
  const kind = string(source.kind, "version snapshot kind");
  if (!["checkpoint", "published", "imported"].includes(kind))
    throw new Error("version snapshot kind is invalid");
  const documentSource = record(source.document, "version document");
  exactKeys(documentSource, ["design"], "version document");
  const contents = parseDocumentContents(documentSource, semantic);
  const note =
    source.note === undefined || source.note === null
      ? undefined
      : string(source.note, "version snapshot note");
  if ((note?.length ?? 0) > SANDBOX_DOCUMENT_LIMITS.textCharacters)
    throw new Error("version snapshot note is too long");
  return {
    id: boundedString(source.id, "version snapshot id"),
    label: boundedString(
      source.label,
      "version snapshot label",
      SANDBOX_DOCUMENT_LIMITS.nameCharacters,
    ),
    kind: kind as SandboxVersionSnapshot["kind"],
    document: contents,
    published: boolean(source.published, "version snapshot published"),
    date: boundedString(source.date, "version snapshot date"),
    ...(note === undefined ? {} : { note }),
  };
}

function parseDocument(
  value: unknown,
  semantic = true,
  enforceImportHistoryLimit = true,
): SandboxDocument {
  const source = record(value, "sandbox document");
  if (
    typeof source.schemaVersion === "number" &&
    source.schemaVersion < SANDBOX_DOCUMENT_SCHEMA_VERSION
  )
    throw new Error(SANDBOX_OLDER_FORMAT_MESSAGE);
  exactKeys(
    source,
    ["kind", "schemaVersion", "design", "versions"],
    "sandbox document",
  );
  if (source.kind !== "slateops-sandbox")
    throw new Error("File kind must be slateops-sandbox");
  if (source.schemaVersion !== SANDBOX_DOCUMENT_SCHEMA_VERSION)
    throw new Error("Sandbox schema version is not supported");
  const contents = parseDocumentContents(source, semantic);
  const versions =
    source.versions === undefined || source.versions === null
      ? undefined
      : array(source.versions, "versions").map((item) =>
          parseVersion(item, semantic),
        );
  if (
    enforceImportHistoryLimit &&
    (versions?.length ?? 0) > SANDBOX_DOCUMENT_LIMITS.versions
  )
    throw new Error("Version limit exceeded");
  assertUnique(versions?.map((item) => item.id) ?? [], "version snapshot IDs");
  return {
    kind: "slateops-sandbox",
    schemaVersion: SANDBOX_DOCUMENT_SCHEMA_VERSION,
    ...contents,
    ...(versions === undefined ? {} : { versions }),
  };
}

/** Parses an already-decoded document at the strict schema boundary. */
export function parseSandboxDocumentValue(
  value: unknown,
  semantic = true,
): SandboxDocument {
  return parseDocument(value, semantic);
}

/** Parses an authenticated draft response without rejecting repairable graph issues. */
export function parseSandboxDocumentForApi(
  text: string,
): SandboxDocumentParseResult {
  try {
    if (
      new TextEncoder().encode(text).byteLength >
      SANDBOX_DOCUMENT_LIMITS.fileBytes
    )
      throw new Error("Sandbox document exceeds the 5 MiB limit");
    return {
      ok: true,
      document: parseDocument(JSON.parse(text) as unknown, false),
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error ? error.message : "Sandbox document is invalid",
    };
  }
}

/** Validates an export attachment; published history is outside import admission. */
export function parseSandboxExportDocument(
  text: string,
): SandboxDocumentParseResult {
  try {
    if (
      new TextEncoder().encode(text).byteLength >
      SANDBOX_DOCUMENT_LIMITS.fileBytes
    )
      throw new Error("Sandbox document exceeds the 5 MiB limit");
    return {
      ok: true,
      document: parseDocument(JSON.parse(text) as unknown, true, false),
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error ? error.message : "Sandbox document is invalid",
    };
  }
}
