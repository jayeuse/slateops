import {
  canonicalFieldType,
  normalizeField,
  relationshipFieldTypesAreCompatible,
  type Design,
} from "./model";
import {
  fieldDefaultMatches,
  validateFieldConfig,
  validateFieldValue,
} from "./field-validation";
import {
  issue,
  SANDBOX_LIMITS,
  type SandboxValidationIssue,
} from "./validation-types";

export { validateFieldValue } from "./field-validation";
export {
  SANDBOX_LIMITS,
  type SandboxValidationIssue,
} from "./validation-types";

function validateName(
  value: string,
  targetId: string,
  kind: string,
): SandboxValidationIssue[] {
  if (!value.trim())
    return [issue(`${kind}.name_required`, "Name is required", targetId)];
  if (value.length > SANDBOX_LIMITS.nameCharacters)
    return [
      issue(
        `${kind}.name_too_long`,
        "Name is longer than 80 characters",
        targetId,
      ),
    ];
  return [];
}

function validateId(value: string, kind: string): SandboxValidationIssue[] {
  if (!value.trim())
    return [issue(`${kind}.id_required`, `${kind} ID is required`)];
  if (value.length > SANDBOX_LIMITS.textCharacters)
    return [issue(`${kind}.id_too_long`, `${kind} ID is too long`, value)];
  return [];
}

function duplicateIds(ids: string[], kind: string): SandboxValidationIssue[] {
  const seen = new Set<string>();
  const issues: SandboxValidationIssue[] = [];
  for (const id of ids) {
    if (seen.has(id))
      issues.push(issue(`${kind}.id_duplicate`, `Duplicate ${kind} ID`, id));
    seen.add(id);
  }
  return issues;
}

export function validateSandboxDesign(
  design: Design,
): SandboxValidationIssue[] {
  const issues: SandboxValidationIssue[] = [];
  const fields = design.modules.flatMap((module) => module.fields);
  if (design.departments.length > SANDBOX_LIMITS.departments)
    issues.push(issue("design.department_limit", "Department limit exceeded"));
  if (design.modules.length > SANDBOX_LIMITS.modules)
    issues.push(issue("design.module_limit", "Module limit exceeded"));
  if (fields.length > SANDBOX_LIMITS.fields)
    issues.push(issue("design.field_limit", "Field limit exceeded"));
  if (design.relationships.length > SANDBOX_LIMITS.relationships)
    issues.push(
      issue("design.relationship_limit", "Relationship limit exceeded"),
    );

  issues.push(
    ...duplicateIds(
      design.departments.map((item) => item.id),
      "department",
    ),
  );
  issues.push(
    ...duplicateIds(
      design.modules.map((item) => item.id),
      "module",
    ),
  );
  issues.push(
    ...duplicateIds(
      design.relationships.map((item) => item.id),
      "relationship",
    ),
  );

  const departmentIds = new Set(design.departments.map((item) => item.id));
  const moduleIds = new Set(design.modules.map((item) => item.id));
  for (const department of design.departments) {
    issues.push(...validateId(department.id, "department"));
    issues.push(...validateName(department.name, department.id, "department"));
  }
  for (const sandboxModule of design.modules) {
    issues.push(...validateId(sandboxModule.id, "module"));
    issues.push(
      ...validateName(sandboxModule.name, sandboxModule.id, "module"),
    );
    issues.push(
      ...duplicateIds(
        sandboxModule.fields.map((item) => item.id),
        "field",
      ),
    );
    if (!departmentIds.has(sandboxModule.department))
      issues.push(
        issue(
          "module.department_missing",
          "Module department does not exist",
          sandboxModule.id,
        ),
      );
    for (const value of [sandboxModule.x, sandboxModule.y])
      if (
        !Number.isFinite(value) ||
        Math.abs(value) > SANDBOX_LIMITS.layoutCoordinate
      )
        issues.push(
          issue(
            "module.position_invalid",
            "Module position is outside the supported range",
            sandboxModule.id,
          ),
        );
    for (const field of sandboxModule.fields) {
      const fieldIssueStart = issues.length;
      issues.push(...validateId(field.id, "field"));
      issues.push(...validateName(field.name, field.id, "field"));
      const type = canonicalFieldType(field.type);
      if (!type)
        issues.push(
          issue(
            "field.type_unsupported",
            "Field type is unsupported",
            field.id,
          ),
        );
      else if (
        field.config &&
        field.config.kind !==
          normalizeField({ ...field, config: undefined }).config.kind
      )
        issues.push(
          issue(
            "field.config_type_mismatch",
            "Field configuration does not match its type",
            field.id,
          ),
        );
      else if (!fieldDefaultMatches(field))
        issues.push(
          issue(
            "field.default_type_mismatch",
            "Field default does not match its type or options",
            field.id,
          ),
        );
      issues.push(...validateFieldConfig(field));
      if ((field.description?.length ?? 0) > SANDBOX_LIMITS.textCharacters)
        issues.push(
          issue(
            "field.description_too_long",
            "Description is too long",
            field.id,
          ),
        );
      if (field.value.length > SANDBOX_LIMITS.textCharacters)
        issues.push(
          issue(
            "field.default_too_long",
            "Default value is too long",
            field.id,
          ),
        );
      const normalized = normalizeField(field);
      if (normalized.config.kind === "select") {
        if (normalized.config.options.length > SANDBOX_LIMITS.selectOptions)
          issues.push(
            issue(
              "field.options_limit",
              "Select option limit exceeded",
              field.id,
            ),
          );
        if (
          normalized.config.options.some(
            (option) =>
              option.label.length > SANDBOX_LIMITS.selectOptionCharacters,
          )
        )
          issues.push(
            issue(
              "field.option_too_long",
              "A select option is too long",
              field.id,
            ),
          );
      }
      for (let index = fieldIssueStart; index < issues.length; index += 1)
        issues[index] = { ...issues[index], moduleId: sandboxModule.id };
    }
  }

  const relationshipKeys = new Set<string>();
  for (const relationship of design.relationships) {
    issues.push(...validateId(relationship.id, "relationship"));
    issues.push(
      ...validateName(relationship.name, relationship.id, "relationship"),
    );
    if (!moduleIds.has(relationship.source))
      issues.push(
        issue(
          "relationship.source_missing",
          "Relationship source module does not exist",
          relationship.id,
        ),
      );
    if (!moduleIds.has(relationship.target))
      issues.push(
        issue(
          "relationship.target_missing",
          "Relationship target module does not exist",
          relationship.id,
        ),
      );
    if (relationship.source === relationship.target)
      issues.push(
        issue(
          "relationship.self_link",
          "Relationship cannot link a module to itself",
          relationship.id,
        ),
      );
    const key = `${relationship.source}\u0000${relationship.target}`;
    if (relationshipKeys.has(key))
      issues.push(
        issue(
          "relationship.duplicate",
          "Relationship duplicates an existing link",
          relationship.id,
        ),
      );
    relationshipKeys.add(key);
    if (
      !["One-to-one", "One-to-many", "Many-to-many"].includes(
        relationship.cardinality,
      )
    )
      issues.push(
        issue(
          "relationship.cardinality_invalid",
          "Relationship cardinality is invalid",
          relationship.id,
        ),
      );
    if (relationship.fieldMappings.length > SANDBOX_LIMITS.relationshipMappings)
      issues.push(
        issue(
          "relationship.mapping_limit",
          "Too many linked fields on one relationship",
          relationship.id,
        ),
      );
    const sourceModule = design.modules.find(
      (item) => item.id === relationship.source,
    );
    const targetModule = design.modules.find(
      (item) => item.id === relationship.target,
    );
    const mappingKeys = new Set<string>();
    for (const mapping of relationship.fieldMappings) {
      const sourceField = sourceModule?.fields.find(
        (item) => item.id === mapping.sourceFieldId,
      );
      const targetField = targetModule?.fields.find(
        (item) => item.id === mapping.targetFieldId,
      );
      if (!sourceField)
        issues.push(
          issue(
            "relationship.mapping_source_missing",
            "Relationship mapping source field does not exist",
            relationship.id,
          ),
        );
      else if (sourceField.closed)
        issues.push(
          issue(
            "relationship.mapping_source_closed",
            "Relationship mapping source field is closed",
            relationship.id,
          ),
        );
      if (!targetField)
        issues.push(
          issue(
            "relationship.mapping_target_missing",
            "Relationship mapping target field does not exist",
            relationship.id,
          ),
        );
      else if (targetField.closed)
        issues.push(
          issue(
            "relationship.mapping_target_closed",
            "Relationship mapping target field is closed",
            relationship.id,
          ),
        );
      if (
        sourceField &&
        targetField &&
        !relationshipFieldTypesAreCompatible(sourceField, targetField)
      )
        issues.push(
          issue(
            "relationship.mapping_type_incompatible",
            "Relationship mapping fields must have compatible types",
            relationship.id,
          ),
        );
      const mappingKey = `${mapping.sourceFieldId}\u0000${mapping.targetFieldId}`;
      if (mappingKeys.has(mappingKey))
        issues.push(
          issue(
            "relationship.mapping_duplicate",
            "This linked field is already on the relationship",
            relationship.id,
          ),
        );
      mappingKeys.add(mappingKey);
    }
  }
  for (const [targetId, box] of Object.entries(design.layout ?? {})) {
    for (const value of [box.x, box.y, box.width, box.height])
      if (
        !Number.isFinite(value) ||
        Math.abs(value) > SANDBOX_LIMITS.layoutCoordinate
      )
        issues.push(
          issue(
            "layout.value_invalid",
            "Layout value is outside the supported range",
            targetId,
          ),
        );
    if (box.width <= 0 || box.height <= 0)
      issues.push(
        issue("layout.size_invalid", "Layout size must be positive", targetId),
      );
  }
  return issues;
}
