import type {
  GuardCondition,
  GuardKind,
  GuardMatch,
  GuardOperator,
  GuardSeverity,
  ModuleGuard,
  StatusMove,
} from "../adapters/guards-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { openViewEffectiveFieldType } from "./record-display";
import { selectOptions } from "./record-form";

/** A segment of a generated plain-English rule sentence. */
export type SentencePart = {
  text: string;
  /** Plain glue words, a referenced name/value, or a missing placeholder. */
  kind: "plain" | "name" | "missing";
};

export type GuardFieldLookup =
  | readonly OpenViewDataSourceField[]
  | ReadonlyMap<string, OpenViewDataSourceField>;

const plain = (text: string): SentencePart => ({ text, kind: "plain" });
const namePart = (text: string): SentencePart => ({ text, kind: "name" });
const missingPart = (text: string): SentencePart => ({ text, kind: "missing" });

const FIELD_REF_RE = /^\{f:([0-9a-f-]{36})\}$/i;
const ANY_FIELD_REF_RE = /\{f:([0-9a-f-]{36})\}/gi;
const NUMERIC_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "number",
  "decimal",
  "int",
]);
const TEXT_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "text",
  "long_text",
  "email",
  "url",
]);
const ORDER_INCOMPATIBLE_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "boolean",
  "select",
  "user",
]);

export const ALL_GUARD_OPERATORS: readonly GuardOperator[] = [
  "<",
  "<=",
  "=",
  "!=",
  ">",
  ">=",
  "empty",
  "not_empty",
];

export const UNORDERED_GUARD_OPERATORS: readonly GuardOperator[] = [
  "=",
  "!=",
  "empty",
  "not_empty",
];

export const GUARD_OPERATOR_LABELS: Record<GuardOperator, string> = {
  "<": "is less than (<)",
  "<=": "is at most (<=)",
  "=": "equals (=)",
  "!=": "does not equal (!=)",
  ">": "is greater than (>)",
  ">=": "is at least (>=)",
  empty: "is empty",
  not_empty: "is not empty",
};

/** Plain-language operator words used in guard sentences. */
export const GUARD_OPERATOR_WORDS: Record<GuardOperator, string> = {
  "<": "is less than",
  "<=": "is at most",
  "=": "equals",
  "!=": "does not equal",
  ">": "is greater than",
  ">=": "is at least",
  empty: "is empty",
  not_empty: "is not empty",
};

/** Whether a calculated field is currently flagged as Needs repair. */
export function isCalculatedFieldInRepair(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  return (
    field.type === "calculated" &&
    field.config.repair !== null &&
    field.config.repair !== undefined &&
    field.config.repair !== false
  );
}

/** Live module fields that may appear in a guard condition (excludes repaired calculated fields and links). */
export function isGuardConditionField(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  if ((field.type as string) === "relationship") return false;
  return !isCalculatedFieldInRepair(field);
}

/** Writable module fields that `required_when` may require. */
export function isGuardRequiredTargetField(
  field: Pick<OpenViewDataSourceField, "type">,
): boolean {
  return (
    field.type !== "calculated" && (field.type as string) !== "relationship"
  );
}

/** Operators allowed for a left-hand field's effective type (matches `guards/service.py`). */
export function guardOperatorsForType(
  fieldType: OpenViewDataSourceField["type"],
): readonly GuardOperator[] {
  return ORDER_INCOMPATIBLE_TYPES.has(fieldType)
    ? UNORDERED_GUARD_OPERATORS
    : ALL_GUARD_OPERATORS;
}

/**
 * The operator a new condition starts with: "is less than" for numbers and
 * dates, "equals" for everything else, where "less than" reads as a mistake.
 */
export function defaultGuardOperator(
  fieldType: OpenViewDataSourceField["type"],
): GuardOperator {
  return NUMERIC_TYPES.has(fieldType) ||
    fieldType === "date" ||
    fieldType === "datetime"
    ? "<"
    : "=";
}

/** Whether two effective field types can be compared to each other in a guard condition. */
export function areGuardTypesCompatible(
  leftType: OpenViewDataSourceField["type"],
  rightType: OpenViewDataSourceField["type"],
): boolean {
  if (NUMERIC_TYPES.has(leftType) && NUMERIC_TYPES.has(rightType)) return true;
  if (TEXT_TYPES.has(leftType) && TEXT_TYPES.has(rightType)) return true;
  return leftType === rightType;
}

/** Fields on the module compatible with `leftField` for field-to-field comparisons. */
export function compatibleCompareFields(
  leftField: Pick<OpenViewDataSourceField, "type" | "config"> | undefined,
  allFields: readonly OpenViewDataSourceField[],
): OpenViewDataSourceField[] {
  const candidates = allFields.filter(isGuardConditionField);
  if (!leftField) return candidates;
  const leftType = openViewEffectiveFieldType(leftField);
  return candidates.filter((candidate) =>
    areGuardTypesCompatible(leftType, openViewEffectiveFieldType(candidate)),
  );
}

function fieldNameById(
  fieldId: string,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const match = allFields.find(
    (field) => field.id.toLowerCase() === fieldId.toLowerCase(),
  );
  return match ? match.name : "Removed field";
}

function formatExprWords(
  expr: string,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const single = FIELD_REF_RE.exec(expr.trim());
  if (single) {
    return fieldNameById(single[1]!, allFields);
  }
  return expr.replace(ANY_FIELD_REF_RE, (_whole, id: string) =>
    fieldNameById(id, allFields),
  );
}

function formatLiteralWords(
  value: unknown,
  leftField: OpenViewDataSourceField | undefined,
): string {
  if (value === null || value === undefined) return "blank";
  if (leftField) {
    const effective = openViewEffectiveFieldType(leftField);
    if (effective === "select" && typeof value === "string") {
      const option = selectOptions(leftField).find((opt) => opt.id === value);
      if (option) return option.label;
    }
    if (effective === "boolean" && typeof value === "boolean") {
      return value ? "On" : "Off";
    }
  }
  return String(value);
}

function formatSingleCondition(
  condition: GuardCondition,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const leftMatch = FIELD_REF_RE.exec(condition.left.trim());
  const leftField = leftMatch
    ? allFields.find(
        (field) => field.id.toLowerCase() === leftMatch[1]!.toLowerCase(),
      )
    : undefined;
  const leftText = formatExprWords(condition.left, allFields);

  if (condition.operator === "empty") return `${leftText} is empty`;
  if (condition.operator === "not_empty") return `${leftText} is not empty`;

  let rightText = "";
  if (typeof condition.right === "string") {
    rightText = formatExprWords(condition.right, allFields);
  } else if (
    condition.right !== null &&
    typeof condition.right === "object" &&
    "literal" in condition.right
  ) {
    rightText = formatLiteralWords(condition.right.literal, leftField);
  }
  return rightText
    ? `${leftText} ${condition.operator} ${rightText}`
    : `${leftText} ${condition.operator}`;
}

/** One-line plain-language summary of a guard's rule for the Automations list. */
export function guardConditionSummary(
  guard: Pick<
    ModuleGuard,
    "kind" | "match" | "conditions" | "requiredFieldId"
  > &
    Partial<Pick<ModuleGuard, "statusFieldId" | "moves">>,
  allFields: readonly OpenViewDataSourceField[],
  groups?: readonly { id: string; name: string }[],
): string {
  if (guard.kind === "status_path") {
    return statusPathSentenceParts(
      {
        statusFieldId: guard.statusFieldId ?? null,
        moves: guard.moves ?? null,
      },
      allFields,
      groups,
    )
      .map((part) => part.text)
      .join("");
  }
  const joiner = guard.match === "any" ? " or " : " and ";
  const conditionsText = guard.conditions
    .map((condition) => formatSingleCondition(condition, allFields))
    .join(joiner);
  if (guard.kind === "required_when") {
    const requiredName = guard.requiredFieldId
      ? fieldNameById(guard.requiredFieldId, allFields)
      : "Field";
    return conditionsText
      ? `${requiredName} required when ${conditionsText}`
      : `${requiredName} required`;
  }
  return conditionsText;
}

function normalizeFieldList(
  fields: GuardFieldLookup,
): readonly OpenViewDataSourceField[] {
  return Array.isArray(fields)
    ? fields
    : Array.from(
        (fields as ReadonlyMap<string, OpenViewDataSourceField>).values(),
      );
}

function lookupFieldById(
  fieldId: string,
  fields: GuardFieldLookup,
): OpenViewDataSourceField | undefined {
  if (!Array.isArray(fields)) {
    const map = fields as ReadonlyMap<string, OpenViewDataSourceField>;
    const direct = map.get(fieldId);
    if (direct) return direct;
  }
  const lowered = fieldId.toLowerCase();
  return normalizeFieldList(fields).find(
    (field) => field.id.toLowerCase() === lowered,
  );
}

function fieldSentencePart(
  fieldId: string | null | undefined,
  fields: GuardFieldLookup,
): { part: SentencePart; field: OpenViewDataSourceField | undefined } {
  const trimmed = fieldId?.trim() ?? "";
  if (!trimmed) return { part: missingPart("a field"), field: undefined };
  const match = lookupFieldById(trimmed, fields);
  return match
    ? { part: namePart(match.name), field: match }
    : { part: missingPart("Removed field"), field: undefined };
}

function joinedSentenceParts(
  groups: SentencePart[][],
  word: string,
): SentencePart[] {
  return groups.flatMap((group, index) =>
    index ? [plain(word), ...group] : group,
  );
}

function wireConditionSentenceParts(
  condition: GuardCondition,
  fields: GuardFieldLookup,
): SentencePart[] {
  const trimmedLeft = condition.left.trim();
  let leftPart: SentencePart;
  let leftField: OpenViewDataSourceField | undefined;
  if (!trimmedLeft) {
    leftPart = missingPart("a field");
  } else {
    const leftMatch = FIELD_REF_RE.exec(trimmedLeft);
    if (leftMatch) {
      ({ part: leftPart, field: leftField } = fieldSentencePart(
        leftMatch[1],
        fields,
      ));
    } else {
      leftPart = namePart(
        formatExprWords(trimmedLeft, normalizeFieldList(fields)),
      );
    }
  }

  const opWord = GUARD_OPERATOR_WORDS[condition.operator];
  if (condition.operator === "empty" || condition.operator === "not_empty") {
    return [leftPart, plain(` ${opWord}`)];
  }

  let rightPart: SentencePart;
  if (typeof condition.right === "string") {
    const trimmedRight = condition.right.trim();
    if (!trimmedRight) {
      rightPart = missingPart("a value");
    } else {
      const rightMatch = FIELD_REF_RE.exec(trimmedRight);
      rightPart = rightMatch
        ? fieldSentencePart(rightMatch[1], fields).part
        : namePart(formatExprWords(trimmedRight, normalizeFieldList(fields)));
    }
  } else if (
    condition.right !== null &&
    typeof condition.right === "object" &&
    "literal" in condition.right
  ) {
    const lit = condition.right.literal;
    if (
      lit === null ||
      lit === undefined ||
      (typeof lit === "string" && lit.trim() === "")
    ) {
      rightPart = missingPart("a value");
    } else {
      rightPart = namePart(formatLiteralWords(lit, leftField));
    }
  } else {
    rightPart = missingPart("a value");
  }

  return [leftPart, plain(` ${opWord} `), rightPart];
}

function draftConditionSentenceParts(
  cond: GuardConditionDraft,
  fields: GuardFieldLookup,
): SentencePart[] {
  let leftPart: SentencePart;
  let leftField: OpenViewDataSourceField | undefined;
  if (cond.leftFieldId.trim()) {
    ({ part: leftPart, field: leftField } = fieldSentencePart(
      cond.leftFieldId,
      fields,
    ));
  } else if (cond.rawLeft?.trim()) {
    leftPart = namePart(
      formatExprWords(cond.rawLeft.trim(), normalizeFieldList(fields)),
    );
  } else {
    leftPart = missingPart("a field");
  }

  const opWord = GUARD_OPERATOR_WORDS[cond.operator];
  if (cond.operator === "empty" || cond.operator === "not_empty") {
    return [leftPart, plain(` ${opWord}`)];
  }

  let rightPart: SentencePart;
  if (cond.rightMode === "field") {
    rightPart = fieldSentencePart(cond.rightFieldId, fields).part;
  } else {
    const trimmed = cond.rightLiteral.trim();
    if (!trimmed) {
      rightPart = missingPart("a value");
    } else if (
      leftField &&
      openViewEffectiveFieldType(leftField) === "boolean"
    ) {
      rightPart = namePart(trimmed === "true" ? "On" : "Off");
    } else {
      rightPart = namePart(formatLiteralWords(trimmed, leftField));
    }
  }

  return [leftPart, plain(` ${opWord} `), rightPart];
}

export type GuardSentenceOptions = {
  /** Omit "Refuse the save" when a condition guard already has a Refuse badge. */
  omitRefuseLead?: boolean;
  /** Group catalog used to label group IDs on status-path guards. */
  groups?: readonly { id: string; name: string }[];
};

function statusOptionPart(
  optionId: string | null,
  statusField: OpenViewDataSourceField | undefined,
): SentencePart {
  if (optionId === null || optionId === "") {
    return namePart("(empty)");
  }
  if (statusField && openViewEffectiveFieldType(statusField) === "select") {
    const match = selectOptions(statusField).find((opt) => opt.id === optionId);
    if (match) return namePart(match.label);
  }
  return missingPart("(removed option)");
}

function statusMoveWhoParts(
  move: StatusMove,
  fields: GuardFieldLookup,
  groups?: readonly { id: string; name: string }[],
): SentencePart[] {
  const { groupIds, userFieldIds, exceptUserFieldIds } = move.who;
  if (
    groupIds.length === 0 &&
    userFieldIds.length === 0 &&
    exceptUserFieldIds.length === 0
  ) {
    return [plain(" by anyone")];
  }

  const positive: SentencePart[][] = [];
  for (const gid of groupIds) {
    if (groups) {
      const lowered = gid.toLowerCase();
      const group = groups.find((item) => item.id.toLowerCase() === lowered);
      positive.push([
        group ? namePart(group.name) : missingPart("Removed group"),
      ]);
    } else {
      positive.push([plain("a permitted group")]);
    }
  }
  for (const fid of userFieldIds) {
    positive.push([
      plain("the person in "),
      fieldSentencePart(fid, fields).part,
    ]);
  }

  const except: SentencePart[][] = exceptUserFieldIds.map((fid) => [
    plain("the person in "),
    fieldSentencePart(fid, fields).part,
  ]);

  if (positive.length > 0 && except.length > 0) {
    return [
      plain(" only by "),
      ...joinedSentenceParts(positive, " or "),
      plain(", never "),
      ...joinedSentenceParts(except, " or "),
    ];
  }
  if (positive.length > 0) {
    return [plain(" only by "), ...joinedSentenceParts(positive, " or ")];
  }
  return [plain(" by anyone, never "), ...joinedSentenceParts(except, " or ")];
}

/** Plain-language sentence parts for a `status_path` guard (spec 8.3). */
export function statusPathSentenceParts(
  guard: {
    statusFieldId?: string | null;
    moves?: readonly StatusMove[] | null;
  },
  fields: GuardFieldLookup,
  groups?: readonly { id: string; name: string }[],
): SentencePart[] {
  const { part: statusPart, field: statusField } = fieldSentencePart(
    guard.statusFieldId,
    fields,
  );
  const moves = guard.moves ?? [];
  if (moves.length === 0) {
    return [statusPart, plain(": "), missingPart("no moves")];
  }
  const moveGroups = moves.map((move) => [
    statusOptionPart(move.from, statusField),
    plain(" → "),
    statusOptionPart(move.to, statusField),
    ...statusMoveWhoParts(move, fields, groups),
  ]);
  return [statusPart, plain(": "), ...joinedSentenceParts(moveGroups, "; ")];
}

function buildGuardSentenceParts(
  guard: {
    kind: GuardKind;
    severity: GuardSeverity;
    match: GuardMatch;
    requiredFieldId: string | null;
    statusFieldId?: string | null;
    moves?: readonly StatusMove[] | null;
  },
  conditionGroups: SentencePart[][],
  fields: GuardFieldLookup,
  options?: GuardSentenceOptions,
): SentencePart[] {
  if (guard.kind === "status_path") {
    return statusPathSentenceParts(guard, fields, options?.groups);
  }
  const joinWord = guard.match === "any" ? " or " : " and ";
  const joinedConditions = joinedSentenceParts(conditionGroups, joinWord);
  const whenSuffix = joinedConditions.length
    ? [plain(" when "), ...joinedConditions]
    : [];

  if (guard.kind === "required_when") {
    const { part: requiredPart } = fieldSentencePart(
      guard.requiredFieldId,
      fields,
    );
    if (guard.severity === "warn") {
      return [
        plain("Warn if "),
        requiredPart,
        plain(" is missing"),
        ...whenSuffix,
      ];
    }
    return [plain("Require "), requiredPart, ...whenSuffix];
  }

  if (
    options?.omitRefuseLead &&
    guard.severity === "refuse" &&
    joinedConditions.length > 0
  ) {
    return [plain("When "), ...joinedConditions];
  }

  const lead = guard.severity === "warn" ? "Warn" : "Refuse the save";
  return [plain(lead), ...whenSuffix];
}

/** Plain-language guard rule sentence in parts, highlighting names and missing pieces. */
export function guardSentenceParts(
  guard: Pick<
    ModuleGuard,
    "kind" | "severity" | "match" | "conditions" | "requiredFieldId"
  > &
    Partial<Pick<ModuleGuard, "statusFieldId" | "moves">>,
  fields: GuardFieldLookup,
  options?: GuardSentenceOptions,
): SentencePart[] {
  return buildGuardSentenceParts(
    guard,
    guard.conditions.map((cond) => wireConditionSentenceParts(cond, fields)),
    fields,
    options,
  );
}

/** Plain-language guard rule sentence for lists and accessible labels. */
export function guardSentence(
  guard: Pick<
    ModuleGuard,
    "kind" | "severity" | "match" | "conditions" | "requiredFieldId"
  > &
    Partial<Pick<ModuleGuard, "statusFieldId" | "moves">>,
  fields: GuardFieldLookup,
  options?: GuardSentenceOptions,
): string {
  return guardSentenceParts(guard, fields, options)
    .map((part) => part.text)
    .join("");
}

/** Live plain-language sentence for the guard editor draft, following every edit. */
export function guardDraftSentenceParts(
  draft: {
    kind: GuardKind;
    severity: GuardSeverity;
    match: GuardMatch;
    requiredFieldId: string;
    conditions: readonly GuardConditionDraft[];
    statusFieldId?: string;
    moves?: readonly StatusMove[];
  },
  fields: GuardFieldLookup,
  options?: GuardSentenceOptions,
): SentencePart[] {
  return buildGuardSentenceParts(
    {
      kind: draft.kind,
      severity: draft.severity,
      match: draft.match,
      requiredFieldId: draft.requiredFieldId || null,
      statusFieldId: draft.statusFieldId || null,
      moves: draft.moves ?? null,
    },
    draft.conditions.map((cond) => draftConditionSentenceParts(cond, fields)),
    fields,
    options,
  );
}

export type GuardConditionDraft = {
  id: string;
  leftFieldId: string;
  /** Preserves a non-single-field expression from the server until replaced. */
  rawLeft?: string;
  operator: GuardOperator;
  rightMode: "literal" | "field";
  rightLiteral: string;
  rightFieldId: string;
};

/** Converts a stored wire condition into editor draft state. */
export function conditionDraftFromWire(
  condition: GuardCondition,
  allFields: readonly OpenViewDataSourceField[],
  draftId = "cond-0",
): GuardConditionDraft {
  const leftMatch = FIELD_REF_RE.exec(condition.left.trim());
  const leftFieldId = leftMatch ? leftMatch[1]! : "";
  const rawLeft = leftMatch ? undefined : condition.left;

  let rightMode: "literal" | "field" = "literal";
  let rightLiteral = "";
  let rightFieldId = "";

  if (typeof condition.right === "string") {
    const rightMatch = FIELD_REF_RE.exec(condition.right.trim());
    if (rightMatch) {
      rightMode = "field";
      rightFieldId = rightMatch[1]!;
    } else {
      rightMode = "literal";
      rightLiteral = condition.right;
    }
  } else if (
    condition.right !== null &&
    typeof condition.right === "object" &&
    "literal" in condition.right
  ) {
    const lit = condition.right.literal;
    rightLiteral = lit === null || lit === undefined ? "" : String(lit);
  }

  // Ensure boolean fields start with a valid "true"/"false" when coming from wire
  const leftField = leftFieldId
    ? allFields.find((f) => f.id === leftFieldId)
    : undefined;
  if (
    leftField &&
    openViewEffectiveFieldType(leftField) === "boolean" &&
    rightMode === "literal" &&
    rightLiteral === ""
  ) {
    rightLiteral = "true";
  }

  return {
    id: draftId,
    leftFieldId,
    ...(rawLeft !== undefined ? { rawLeft } : {}),
    operator: condition.operator,
    rightMode,
    rightLiteral,
    rightFieldId,
  };
}

export type ConditionSerializeResult =
  { ok: true; condition: GuardCondition } | { ok: false; error: string };

const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

/** Validates and converts one editor condition draft back to the wire format. */
export function conditionWireFromDraft(
  draft: GuardConditionDraft,
  allFields: readonly OpenViewDataSourceField[],
): ConditionSerializeResult {
  const leftField = draft.leftFieldId
    ? allFields.find((field) => field.id === draft.leftFieldId)
    : undefined;
  const left = draft.leftFieldId
    ? `{f:${draft.leftFieldId}}`
    : (draft.rawLeft?.trim() ?? "");

  if (!left) {
    return { ok: false, error: "Choose a field for each condition." };
  }

  if (draft.operator === "empty" || draft.operator === "not_empty") {
    return {
      ok: true,
      condition: { left, operator: draft.operator, right: null },
    };
  }

  if (draft.rightMode === "field") {
    if (!draft.rightFieldId) {
      return { ok: false, error: "Choose a field to compare against." };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: `{f:${draft.rightFieldId}}`,
      },
    };
  }

  const trimmed = draft.rightLiteral.trim();
  const effective = leftField
    ? openViewEffectiveFieldType(leftField)
    : "decimal";

  if (effective === "number") {
    if (!trimmed) return { ok: false, error: "Enter a numeric value." };
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: "Enter a valid number." };
    }
    return {
      ok: true,
      condition: { left, operator: draft.operator, right: { literal: parsed } },
    };
  }

  if (effective === "int") {
    if (!trimmed) return { ok: false, error: "Enter a whole number." };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      return { ok: false, error: "Enter a whole number." };
    }
    return {
      ok: true,
      condition: { left, operator: draft.operator, right: { literal: parsed } },
    };
  }

  if (effective === "decimal") {
    if (!trimmed || !DECIMAL_RE.test(trimmed)) {
      return {
        ok: false,
        error: "Enter a decimal number, such as 0 or 12.50.",
      };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: { literal: trimmed },
      },
    };
  }

  if (effective === "boolean") {
    if (trimmed !== "true" && trimmed !== "false") {
      return { ok: false, error: "Choose true or false." };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: { literal: trimmed === "true" },
      },
    };
  }

  if (effective === "select" || effective === "user") {
    if (!trimmed) {
      return {
        ok: false,
        error:
          effective === "select" ? "Choose an option." : "Enter a user ID.",
      };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: { literal: trimmed },
      },
    };
  }

  if (!trimmed) {
    return { ok: false, error: "Enter a value or use is empty." };
  }

  return {
    ok: true,
    condition: {
      left,
      operator: draft.operator,
      right: {
        literal: TEXT_TYPES.has(effective) ? draft.rightLiteral : trimmed,
      },
    },
  };
}

/** Places a server 422 `guard_invalid` message next to the field it names. */
export function guardDraftErrorTarget(
  message: string,
): "requiredField" | "conditions" | "form" {
  const lower = message.toLowerCase();
  if (lower.includes("required_field_id") || lower.includes("required field")) {
    return "requiredField";
  }
  if (
    lower.includes("condition") ||
    lower.includes("operator") ||
    lower.includes("literal") ||
    lower.includes("operand") ||
    lower.includes("needs repair") ||
    lower.includes("right-hand") ||
    lower.includes("left side")
  ) {
    return "conditions";
  }
  return "form";
}

export type StatusPathErrorTarget =
  "statusField" | "defaultMoveFrom" | "startPersonField" | "moves" | "form";

/** Maps a server 422 `guard_invalid` reason on a status path to the control that owns it. */
export function statusPathErrorTarget(
  reason: string | undefined,
  message: string,
): StatusPathErrorTarget {
  switch (reason) {
    case "status_field_invalid":
      return "statusField";
    case "default_not_allowed":
      return "defaultMoveFrom";
    case "start_person_field":
      return "startPersonField";
    case "move_invalid":
    case "user_field_invalid":
    case "group_not_manageable":
      return "moves";
    default: {
      const lower = message.toLowerCase();
      if (lower.includes("status_field_id") || lower.includes("status field")) {
        return "statusField";
      }
      if (lower.includes("default")) return "defaultMoveFrom";
      if (lower.includes("empty") && lower.includes("user field")) {
        return "startPersonField";
      }
      if (
        lower.includes("move") ||
        lower.includes("group") ||
        lower.includes("user field")
      ) {
        return "moves";
      }
      return "form";
    }
  }
}
