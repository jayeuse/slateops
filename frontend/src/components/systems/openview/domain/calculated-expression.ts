import {
  getCalculatedExpressionError,
  type CalculatedExpressionErrorDetail,
  type CalculatedFieldWarning,
} from "../adapters/calculated-fields-api";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { EXPRESSION_FUNCTIONS } from "./sheet-expression";

// Pure helpers for the calculated-field editor (docs/specs/automations-calculated-fields-ui.md
// section 2 and automations-calculated-fields.md section 2). The stored form
// uses `{f:<uuid>}`, `{l:<link>:in:<field>}`, `{l:<link>:in}`, and
// `{l:<link>:out:<field>}` with "." as the decimal mark; the editor shows
// `{Name}` or path tokens (`{Paylist → Salary}`, `{Paylist}`, `{Receivable → Budget}`).

export const REMOVED_FIELD_NAME = "Removed field";
export const REMOVED_LINK_NAME = "Removed link";

export const CALCULATED_FIELD_FUNCTIONS = [
  ...EXPRESSION_FUNCTIONS,
  "COUNT",
] as const;

const NUMERIC_OPERAND_TYPES: ReadonlySet<OpenViewDataSourceField["type"]> =
  new Set(["number", "decimal", "int"]);

const LOOKUP_OPERAND_TYPES: ReadonlySet<OpenViewDataSourceField["type"]> =
  new Set([
    "text",
    "long_text",
    "email",
    "url",
    "number",
    "decimal",
    "int",
    "boolean",
    "date",
    "datetime",
    "select",
    "user",
  ]);

export type CalculatedFieldLike = Pick<
  OpenViewDataSourceField,
  "id" | "name" | "type" | "config"
> & { isDeleted?: boolean };

export type CalculatedLinkContext = {
  moduleId: string;
  links: readonly Pick<
    DepartmentLinkField,
    | "id"
    | "moduleId"
    | "name"
    | "targetModuleId"
    | "multipleTargets"
    | "isDeleted"
  >[];
  fieldsByModule: Readonly<
    Record<string, readonly (CalculatedFieldLike & { moduleId?: string })[]>
  >;
  modules: readonly { id: string; name: string; departmentId?: string }[];
};

export type LinkInsertable = {
  id: string;
  label: string;
  snippet: string;
  kind: "count" | "rollup" | "lookup";
  replace: boolean;
};

export type RefusalMarkResult = {
  names: string[];
  message: string;
};

function isLiveFormula(field: CalculatedFieldLike): boolean {
  return (
    field.type === "calculated" &&
    field.config.kind === "formula" &&
    field.config.repair === null
  );
}

function incomingDisplayLabel(
  link: Pick<
    DepartmentLinkField,
    "id" | "moduleId" | "name" | "targetModuleId"
  >,
  incomingCountBySource: ReadonlyMap<string, number>,
  moduleNames: ReadonlyMap<string, string>,
): string {
  const sourceName = moduleNames.get(link.moduleId) ?? link.name;
  const count = incomingCountBySource.get(link.moduleId) ?? 0;
  return count > 1 ? `${sourceName} via ${link.name}` : sourceName;
}

function resolveLinkToken(
  token: string,
  context: CalculatedLinkContext | undefined,
): string | null {
  if (!context || !token.startsWith("l:")) return null;
  const parts = token.slice(2).split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  const [linkIdRaw, direction, fieldIdRaw] = parts;
  const linkId = linkIdRaw.trim().toLowerCase();
  const link = context.links.find((item) => item.id.toLowerCase() === linkId);
  if (!link) return REMOVED_LINK_NAME;

  const moduleNames = new Map(
    context.modules.map((item) => [item.id.toLowerCase(), item.name]),
  );
  const incomingCountBySource = new Map<string, number>();
  for (const item of context.links) {
    if (item.targetModuleId !== context.moduleId || item.isDeleted) continue;
    const key = item.moduleId.toLowerCase();
    incomingCountBySource.set(key, (incomingCountBySource.get(key) ?? 0) + 1);
  }

  if (direction === "in") {
    const sourceNames = new Map(Array.from(incomingCountBySource.entries()));
    const modName = moduleNames.get(link.moduleId.toLowerCase()) ?? link.name;
    const prefix =
      (sourceNames.get(link.moduleId.toLowerCase()) ?? 0) > 1
        ? `${modName} via ${link.name}`
        : modName;
    if (parts.length === 2) return prefix;
    const sourceFields = context.fieldsByModule[link.moduleId] ?? [];
    const targetId = fieldIdRaw.trim().toLowerCase();
    const fieldName =
      sourceFields.find((item) => item.id.toLowerCase() === targetId)?.name ??
      REMOVED_FIELD_NAME;
    return `${prefix} → ${fieldName}`;
  }

  if (direction === "out" && parts.length === 3 && link.targetModuleId) {
    const targetFields = context.fieldsByModule[link.targetModuleId] ?? [];
    const targetId = fieldIdRaw.trim().toLowerCase();
    const fieldName =
      targetFields.find((item) => item.id.toLowerCase() === targetId)?.name ??
      REMOVED_FIELD_NAME;
    return `${link.name} → ${fieldName}`;
  }

  return REMOVED_LINK_NAME;
}

/**
 * Maps a stored calculated-field expression (`{f:<uuid>}` and `{l:...}` link
 * paths) into the editor form, replacing unknown ids with `{Removed field}`
 * or `{Removed link}`.
 */
export function calculatedEditorExpression(
  stored: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
  linkContext?: CalculatedLinkContext,
): string {
  const names = new Map(
    fields.map((field) => [field.id.toLowerCase(), field.name]),
  );
  let out = "";
  let index = 0;
  while (index < stored.length) {
    const char = stored[index];
    if (char === "{") {
      const end = stored.indexOf("}", index);
      if (end < 0) return out + stored.slice(index);
      const token = stored.slice(index + 1, end);
      if (token.startsWith("f:")) {
        const id = token.slice(2).trim().toLowerCase();
        out += `{${names.get(id) ?? REMOVED_FIELD_NAME}}`;
      } else {
        const resolvedLink = resolveLinkToken(token, linkContext);
        out += `{${resolvedLink ?? token}}`;
      }
      index = end + 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * Returns only the live operands accepted by the calculated-field route:
 * `number`, `decimal`, `int`, and live formula calculated fields with no
 * pending repair (`config.kind === "formula" && config.repair === null`),
 * excluding `selfId`.
 */
export function operandOptions<F extends CalculatedFieldLike>(
  fields: readonly F[],
  selfId?: string,
): F[] {
  return fields.filter((field) => {
    if (field.isDeleted === true) return false;
    if (selfId !== undefined && field.id === selfId) return false;
    if (NUMERIC_OPERAND_TYPES.has(field.type)) return true;
    return isLiveFormula(field);
  });
}

function isEligibleLookupField(field: CalculatedFieldLike): boolean {
  if (field.isDeleted === true) return false;
  if (LOOKUP_OPERAND_TYPES.has(field.type)) return true;
  return isLiveFormula(field);
}

/**
 * Builds the "Linked records" insert chips for the module's same-department
 * incoming and outgoing links (automations-calculated-fields.md section 2).
 */
export function linkInsertables({
  moduleId,
  departmentId,
  links,
  fieldsByModule,
  modules,
}: {
  moduleId: string;
  departmentId?: string;
  links: readonly Pick<
    DepartmentLinkField,
    | "id"
    | "moduleId"
    | "name"
    | "targetModuleId"
    | "multipleTargets"
    | "isDeleted"
  >[];
  fieldsByModule: Readonly<Record<string, readonly CalculatedFieldLike[]>>;
  modules: readonly { id: string; name: string; departmentId?: string }[];
}): LinkInsertable[] {
  const modulesById = new Map(modules.map((item) => [item.id, item]));
  const moduleNames = new Map(modules.map((item) => [item.id, item.name]));
  const ownModule = modulesById.get(moduleId);
  const effectiveDepartmentId = departmentId ?? ownModule?.departmentId;

  const sameDepartmentLinks = links.filter((link) => {
    if (link.isDeleted || !link.targetModuleId) return false;
    if (link.moduleId !== moduleId && link.targetModuleId !== moduleId) {
      return false;
    }
    const sourceMod = modulesById.get(link.moduleId);
    const targetMod = modulesById.get(link.targetModuleId);
    if (!sourceMod || !targetMod) return false;
    if (effectiveDepartmentId !== undefined) {
      return (
        sourceMod.departmentId === effectiveDepartmentId &&
        targetMod.departmentId === effectiveDepartmentId
      );
    }
    return true;
  });

  const incomingCountBySource = new Map<string, number>();
  for (const link of sameDepartmentLinks) {
    if (link.targetModuleId === moduleId) {
      incomingCountBySource.set(
        link.moduleId,
        (incomingCountBySource.get(link.moduleId) ?? 0) + 1,
      );
    }
  }

  const chips: LinkInsertable[] = [];
  for (const link of sameDepartmentLinks) {
    if (link.targetModuleId === moduleId) {
      const prefix = incomingDisplayLabel(
        link,
        incomingCountBySource,
        moduleNames,
      );
      chips.push({
        id: `${link.id}:in`,
        label: `COUNT({${prefix}})`,
        snippet: `COUNT({${prefix}})`,
        kind: "count",
        replace: false,
      });
      const sourceFields = operandOptions(fieldsByModule[link.moduleId] ?? []);
      for (const field of sourceFields) {
        const snippet = `SUM({${prefix} → ${field.name}})`;
        chips.push({
          id: `${link.id}:in:${field.id}`,
          label: snippet,
          snippet,
          kind: "rollup",
          replace: false,
        });
      }
      continue;
    }

    if (link.moduleId === moduleId && link.targetModuleId) {
      const targetFields = fieldsByModule[link.targetModuleId] ?? [];
      if (link.multipleTargets) {
        for (const field of operandOptions(targetFields)) {
          const snippet = `SUM({${link.name} → ${field.name}})`;
          chips.push({
            id: `${link.id}:out:${field.id}`,
            label: snippet,
            snippet,
            kind: "rollup",
            replace: false,
          });
        }
      } else {
        for (const field of targetFields.filter(isEligibleLookupField)) {
          const snippet = `{${link.name} → ${field.name}}`;
          chips.push({
            id: `${link.id}:out:${field.id}`,
            label: snippet,
            snippet,
            kind: "lookup",
            replace: true,
          });
        }
      }
    }
  }
  return chips;
}

/** Formats one D9 disclosure warning for the editor status region (AC-8). */
export function formatD9Warning(
  warning: Pick<CalculatedFieldWarning, "code" | "moduleName">,
  moduleName: string,
): string {
  if (warning.code === "readers_cannot_read_source") {
    return `Some readers of ${moduleName} cannot see ${warning.moduleName}; they still see this value.`;
  }
  return `${warning.moduleName}: ${warning.code}`;
}

function asExpressionDetail(
  error: unknown,
): CalculatedExpressionErrorDetail | null {
  const fromApi = getCalculatedExpressionError(error);
  if (fromApi) return fromApi;
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as Record<string, unknown>;
  if (candidate.code !== undefined && candidate.code !== "expression_invalid") {
    return null;
  }
  if (
    typeof candidate.reason === "string" &&
    typeof candidate.reference === "string" &&
    typeof candidate.message === "string"
  ) {
    return {
      code: "expression_invalid",
      reason: candidate.reason,
      reference: candidate.reference,
      message: candidate.message,
    };
  }
  return null;
}

function bracedNamesFromMessage(message: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const match of message.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1];
    const folded = name.trim().toLowerCase();
    if (!folded || seen.has(folded)) continue;
    seen.add(folded);
    names.push(name);
  }
  return names;
}

function bracedNamesFromText(text: string, message: string): string[] {
  const lowerMessage = message.toLowerCase();
  const seen = new Set<string>();
  const names: string[] = [];
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1];
    const folded = name.trim().toLowerCase();
    if (!folded || !lowerMessage.includes(folded) || seen.has(folded)) {
      continue;
    }
    seen.add(folded);
    names.push(name);
  }
  return names;
}

function matchingLinkedPathTokens(text: string, fieldName: string): string[] {
  const wanted = fieldName.trim().toLowerCase();
  const seen = new Set<string>();
  const matches: string[] = [];
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    const token = match[1];
    const arrowIndex = token.indexOf(" → ");
    if (arrowIndex < 0) continue;
    const part = token
      .slice(arrowIndex + 3)
      .trim()
      .toLowerCase();
    if (part !== wanted) continue;
    const folded = token.trim().toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    matches.push(token);
  }
  return matches;
}

/**
 * Maps a 422 `expression_invalid` refusal to the typed field names to highlight
 * and the refusal message (spec section 2 "Refusal marking"). Returns `null`
 * when the error is not an `expression_invalid` refusal.
 */
export function refusalMarks(
  error: unknown,
  fields: readonly (Pick<OpenViewDataSourceField, "id" | "name"> & {
    moduleId?: string;
  })[],
  text?: string,
  moduleId?: string,
): RefusalMarkResult | null {
  const detail = asExpressionDetail(error);
  if (!detail) return null;

  const { reason, reference, message } = detail;
  if (
    reason === "not_numeric" ||
    reason === "unknown_column" ||
    reason === "unsupported_type"
  ) {
    if (reference.startsWith("f:")) {
      const targetId = reference.slice(2).trim().toLowerCase();
      const field = fields.find((item) => item.id.toLowerCase() === targetId);
      if (!field) return { names: [], message };
      if (
        text !== undefined &&
        moduleId !== undefined &&
        field.moduleId !== undefined &&
        field.moduleId !== moduleId
      ) {
        const pathMatches = matchingLinkedPathTokens(text, field.name);
        if (pathMatches.length > 0) {
          return { names: pathMatches, message };
        }
      }
      return { names: [field.name], message };
    }
    if (reason === "unknown_column" && reference === "") {
      return {
        names:
          text !== undefined
            ? bracedNamesFromText(text, message)
            : bracedNamesFromMessage(message),
        message,
      };
    }
  }

  return { names: [], message };
}
