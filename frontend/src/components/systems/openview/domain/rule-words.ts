import type { GuardCondition } from "../adapters/guards-api";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import type {
  AutomationAction,
  AutomationActionValue,
  AutomationCondition,
  AutomationConditionOperator,
  AutomationFieldCondition,
  AutomationMatch,
  AutomationRepairInfo,
  AutomationRunState,
  AutomationTargetField,
  AutomationTargets,
  AutomationTrialDraft,
  ModuleAutomation,
  ScheduleCadence,
  ScheduleMonthDay,
  ScheduleSpec,
  WhenKind,
  WhoFieldOperator,
  WhoGroupOperator,
} from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  calculatedEditorExpression,
  type CalculatedLinkContext,
} from "./calculated-expression";
import {
  conditionDraftFromWire,
  conditionWireFromDraft,
  GUARD_OPERATOR_WORDS,
  isGuardConditionField,
  type GuardConditionDraft,
  type GuardFieldLookup,
  type SentencePart,
} from "./guard-words";
import { openViewEffectiveFieldType } from "./record-display";
import { selectOptions } from "./record-form";
import { ordinal } from "./report-words";

export type { SentencePart };

export type RuleLinkLookup = Pick<
  DepartmentLinkField,
  "id" | "moduleId" | "name" | "targetModuleId"
>;

export type RuleLookupContext = {
  moduleName?: string | null;
  fields: GuardFieldLookup;
  targets?: Pick<
    AutomationTargets,
    "modules" | "channels" | "board" | "groups" | "people"
  >;
  links?: readonly RuleLinkLookup[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
  recordless?: boolean;
};

export const ISO_WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export type ScheduleDraft = {
  cadence: ScheduleCadence;
  time: string;
  weekday: number;
  monthDays: ScheduleMonthDay[];
};

export function defaultScheduleDraft(): ScheduleDraft {
  return {
    cadence: "daily",
    time: "08:00",
    weekday: 1,
    monthDays: [1],
  };
}

export type AutomationActionDraft =
  | {
      kind: "set_field";
      fieldId: string;
      valueMode: "literal" | "copy" | "expression";
      literal: string;
      copyFieldId: string;
      expression: string;
    }
  | {
      kind: "create_record";
      moduleId: string;
      linkFieldId: string;
      values: Array<{
        fieldId: string;
        valueMode: "literal" | "copy" | "expression";
        literal: string;
        copyFieldId: string;
        expression: string;
      }>;
    }
  | {
      kind: "notify";
      userIds: string[];
      groupIds: string[];
      userFieldIds: string[];
      message: string;
    }
  | {
      kind: "post";
      conversationId: string;
      message: string;
    }
  | {
      kind: "board_card";
      title: string;
      description: string;
      stageId: string;
    };

export type RuleThresholdConditionDraft = {
  id: string;
  leftFieldId: string;
  operator: AutomationConditionOperator;
  rightMode: "literal" | "field" | "expression";
  rightLiteral: string;
  rightFieldId: string;
};

export type WhoConditionOperator = WhoGroupOperator | WhoFieldOperator;

export const WHO_OPERATOR_LABELS: Record<WhoConditionOperator, string> = {
  in_group: "is in group",
  not_in_group: "is not in group",
  is_field: "is the person in",
  is_not_field: "is not the person in",
};

export type WhoConditionDraft = {
  id: string;
  kind: "who";
  whoOperator: WhoConditionOperator;
  groupId: string;
  fieldId: string;
};

export type ConditionRowDraft = GuardConditionDraft | WhoConditionDraft;

export function isWhoConditionDraft(
  cond: ConditionRowDraft | RuleThresholdConditionDraft,
): cond is WhoConditionDraft {
  return "kind" in cond && cond.kind === "who";
}

export type AutomationRuleDraft = {
  name: string;
  whenKind: WhenKind;
  whenFieldId: string;
  whenCondition: RuleThresholdConditionDraft | null;
  whenOffsetDays: number;
  schedule: ScheduleDraft | null;
  match: AutomationMatch;
  conditions: ConditionRowDraft[];
  actions: AutomationActionDraft[];
};

const plain = (text: string): SentencePart => ({ text, kind: "plain" });
const namePart = (text: string): SentencePart => ({ text, kind: "name" });
const missingPart = (text: string): SentencePart => ({ text, kind: "missing" });

const FIELD_REF_RE = /^\{f:([0-9a-f-]{36})\}$/i;
const ANY_FIELD_REF_RE = /\{f:([0-9a-f-]{36})\}/gi;
const LINK_OUT_RE = /^\{l:([0-9a-f-]{36}):out:([0-9a-f-]{36})\}$/i;
const TODAY_CALL_RE = /\bTODAY\s*\(\s*\)/i;
const SCHEDULE_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Ids of live unrepaired formula fields that call `TODAY()` or transitively
 * reference a time-based formula field on the same record (spec 3.2).
 */
export function timeBasedFieldIds(
  fields: readonly Pick<OpenViewDataSourceField, "id" | "type" | "config">[],
): Set<string> {
  const formulaExpressions = new Map<string, string>();
  const timeBasedLower = new Set<string>();
  const timeBased = new Set<string>();
  for (const field of fields) {
    if (
      field.type !== "calculated" ||
      field.config.kind !== "formula" ||
      (field.config.repair !== null &&
        field.config.repair !== undefined &&
        field.config.repair !== false)
    ) {
      continue;
    }
    const expr =
      typeof field.config.expression === "string"
        ? field.config.expression
        : "";
    formulaExpressions.set(field.id, expr);
    if (TODAY_CALL_RE.test(expr.replace(/\{[^}]*\}/g, " "))) {
      timeBased.add(field.id);
      timeBasedLower.add(field.id.toLowerCase());
    }
  }
  if (timeBased.size === 0) return timeBased;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, expr] of formulaExpressions) {
      if (timeBased.has(id)) continue;
      for (const match of expr.matchAll(ANY_FIELD_REF_RE)) {
        if (timeBasedLower.has(match[1]!.toLowerCase())) {
          timeBased.add(id);
          timeBasedLower.add(id.toLowerCase());
          changed = true;
          break;
        }
      }
    }
  }
  return timeBased;
}

function normalizeFields(
  fields: GuardFieldLookup,
): readonly OpenViewDataSourceField[] {
  return Array.isArray(fields)
    ? fields
    : Array.from(
        (fields as ReadonlyMap<string, OpenViewDataSourceField>).values(),
      );
}

function lookupField(
  fieldId: string,
  fields: GuardFieldLookup,
): OpenViewDataSourceField | undefined {
  if (!Array.isArray(fields)) {
    const direct = (fields as ReadonlyMap<string, OpenViewDataSourceField>).get(
      fieldId,
    );
    if (direct) return direct;
  }
  const lowered = fieldId.toLowerCase();
  return normalizeFields(fields).find(
    (field) => field.id.toLowerCase() === lowered,
  );
}

function fieldPart(
  fieldId: string | null | undefined,
  fields: GuardFieldLookup,
): { part: SentencePart; field: OpenViewDataSourceField | undefined } {
  const trimmed = fieldId?.trim() ?? "";
  if (!trimmed) return { part: missingPart("a field"), field: undefined };
  const match = lookupField(trimmed, fields);
  return match
    ? { part: namePart(match.name), field: match }
    : { part: missingPart("Removed field"), field: undefined };
}

function formatExpr(expr: string, fields: GuardFieldLookup): string {
  const all = normalizeFields(fields);
  const single = FIELD_REF_RE.exec(expr.trim());
  if (single) {
    return lookupField(single[1]!, fields)?.name ?? "Removed field";
  }
  return expr.replace(
    ANY_FIELD_REF_RE,
    (_whole, id: string) => lookupField(id, all)?.name ?? "Removed field",
  );
}

function formatLiteral(
  value: unknown,
  leftField: OpenViewDataSourceField | undefined,
): string {
  if (value === null || value === undefined) return "empty";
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

function joinedParts(groups: SentencePart[][], word: string): SentencePart[] {
  return groups.flatMap((group, index) =>
    index ? [plain(word), ...group] : group,
  );
}

function lookupNamed(
  list: readonly { id: string; name: string }[] | undefined,
  id: string,
): { id: string; name: string } | undefined {
  const lowered = id.toLowerCase();
  return list?.find((item) => item.id.toLowerCase() === lowered);
}

function resolveLinkPathLeft(
  rawLeft: string,
  context: RuleLookupContext,
): { part: SentencePart; field: OpenViewDataSourceField | undefined } {
  const match = LINK_OUT_RE.exec(rawLeft.trim());
  if (!match) {
    return {
      part: namePart(formatExpr(rawLeft, context.fields)),
      field: undefined,
    };
  }
  const linkId = match[1]!.toLowerCase();
  const fieldId = match[2]!.toLowerCase();
  const link = context.links?.find((item) => item.id.toLowerCase() === linkId);
  if (!link) return { part: missingPart("Removed link"), field: undefined };
  const targetFields = link.targetModuleId
    ? context.linkedFieldsByModule?.[link.targetModuleId]
    : undefined;
  const targetField = targetFields?.find(
    (item) => item.id.toLowerCase() === fieldId,
  );
  if (!targetField) {
    return { part: namePart(`${link.name} → Removed field`), field: undefined };
  }
  return {
    part: namePart(`${link.name} → ${targetField.name}`),
    field: targetField,
  };
}

function resolveWireConditionLeft(
  rawLeft: string,
  context: RuleLookupContext,
): { part: SentencePart; field: OpenViewDataSourceField | undefined } {
  const trimmed = rawLeft.trim();
  if (!trimmed) return { part: missingPart("a field"), field: undefined };
  const fieldMatch = FIELD_REF_RE.exec(trimmed);
  if (fieldMatch) {
    return fieldPart(fieldMatch[1], context.fields);
  }
  if (LINK_OUT_RE.test(trimmed)) {
    return resolveLinkPathLeft(trimmed, context);
  }
  return {
    part: namePart(formatExpr(trimmed, context.fields)),
    field: undefined,
  };
}

function resolveWireRightPart(
  right: AutomationFieldCondition["right"],
  leftField: OpenViewDataSourceField | undefined,
  fields: GuardFieldLookup,
): SentencePart {
  if (typeof right === "string") {
    const trimmed = right.trim();
    if (!trimmed) return missingPart("a value");
    const fieldMatch = FIELD_REF_RE.exec(trimmed);
    return fieldMatch
      ? fieldPart(fieldMatch[1], fields).part
      : namePart(formatExpr(trimmed, fields));
  }
  if (right !== null && typeof right === "object" && "literal" in right) {
    const lit = right.literal;
    if (
      lit === null ||
      lit === undefined ||
      (typeof lit === "string" && lit.trim() === "")
    ) {
      return missingPart("a value");
    }
    return namePart(formatLiteral(lit, leftField));
  }
  return missingPart("a value");
}

function thresholdPhrase(
  operator: AutomationConditionOperator,
  rightPart: SentencePart | null,
): SentencePart[] {
  switch (operator) {
    case "=":
      return [plain("changes to "), rightPart ?? missingPart("a value")];
    case "!=":
      return [plain("changes away from "), rightPart ?? missingPart("a value")];
    case ">":
      return [plain("rises above "), rightPart ?? missingPart("a value")];
    case ">=":
      return [plain("reaches at least "), rightPart ?? missingPart("a value")];
    case "<":
      return [plain("drops below "), rightPart ?? missingPart("a value")];
    case "<=":
      return [plain("drops to at most "), rightPart ?? missingPart("a value")];
    case "empty":
      return [plain("becomes empty")];
    case "not_empty":
      return [plain("is no longer empty")];
  }
}

function sortMonthDays(days: readonly ScheduleMonthDay[]): ScheduleMonthDay[] {
  const unique: ScheduleMonthDay[] = [];
  const seen = new Set<string>();
  for (const day of days) {
    const key = String(day);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(day);
    }
  }
  return unique.sort((a, b) => {
    if (a === "last") return 1;
    if (b === "last") return -1;
    return a - b;
  });
}

function monthDaysPhrase(days: readonly ScheduleMonthDay[]): SentencePart[] {
  const sorted = sortMonthDays(days);
  if (sorted.length === 0) return [missingPart("selected days")];
  const labels = sorted.map((d) =>
    d === "last" ? namePart("the last day") : namePart(ordinal(d)),
  );
  if (labels.length === 1) return [labels[0]!];
  if (labels.length === 2) return [labels[0]!, plain(" and "), labels[1]!];
  const out: SentencePart[] = [];
  for (let i = 0; i < labels.length; i += 1) {
    if (i > 0) {
      out.push(plain(i === labels.length - 1 ? ", and " : ", "));
    }
    out.push(labels[i]!);
  }
  return out;
}

function dateReachedParts(
  whenFieldId: string | null | undefined,
  whenOffsetDays: number | null | undefined,
  context: RuleLookupContext,
): SentencePart[] {
  const mod = context.moduleName?.trim() ?? "";
  const { part } = fieldPart(whenFieldId, context.fields);
  const lead = mod
    ? [plain("When a "), namePart(mod), plain("'s "), part, plain(" ")]
    : [plain("When "), part, plain(" ")];
  if (
    whenOffsetDays === null ||
    whenOffsetDays === undefined ||
    !Number.isFinite(whenOffsetDays)
  ) {
    return [...lead, plain("is "), missingPart("a date offset")];
  }
  const offset = Math.trunc(whenOffsetDays);
  if (offset === 0) {
    return [...lead, plain("is reached")];
  }
  const abs = Math.abs(offset);
  const unit = abs === 1 ? "day" : "days";
  return offset < 0
    ? [...lead, plain("is "), namePart(`${abs} ${unit}`), plain(" away")]
    : [...lead, plain("is "), namePart(`${abs} ${unit}`), plain(" past")];
}

function scheduleWhenParts(
  schedule:
    | {
        cadence: ScheduleCadence;
        time: string;
        weekday: number | null;
        monthDays: readonly ScheduleMonthDay[] | null;
      }
    | null
    | undefined,
): SentencePart[] {
  if (!schedule) return [plain("On "), missingPart("a schedule")];
  const timeText = schedule.time.trim();
  const timePart = timeText ? namePart(timeText) : missingPart("a time");
  if (schedule.cadence === "daily") {
    return [plain("Every day at "), timePart];
  }
  if (schedule.cadence === "weekly") {
    const dayName =
      schedule.weekday !== null &&
      schedule.weekday >= 1 &&
      schedule.weekday <= 7
        ? ISO_WEEKDAYS[schedule.weekday - 1]!
        : null;
    const dayPart = dayName ? namePart(dayName) : missingPart("a weekday");
    return [plain("Every "), dayPart, plain(" at "), timePart];
  }
  return [
    plain("On the "),
    ...monthDaysPhrase(schedule.monthDays ?? []),
    plain(" of each month at "),
    timePart,
  ];
}

function wireWhenParts(
  rule: {
    whenKind: WhenKind;
    whenFieldId: string | null;
    whenCondition: AutomationFieldCondition | null;
    whenOffsetDays?: number | null;
    schedule?: ScheduleSpec | null;
  },
  context: RuleLookupContext,
): SentencePart[] {
  const mod = context.moduleName?.trim() ?? "";
  if (rule.whenKind === "record-created") {
    return mod
      ? [plain("When a "), namePart(mod), plain(" is created")]
      : [plain("When a record is created")];
  }
  if (rule.whenKind === "field-changed") {
    if (!rule.whenFieldId?.trim()) {
      return mod
        ? [plain("When any field on a "), namePart(mod), plain(" changes")]
        : [plain("When any field changes")];
    }
    const { part } = fieldPart(rule.whenFieldId, context.fields);
    return mod
      ? [plain("When a "), namePart(mod), plain("'s "), part, plain(" changes")]
      : [plain("When "), part, plain(" changes")];
  }
  if (rule.whenKind === "date-reached") {
    return dateReachedParts(rule.whenFieldId, rule.whenOffsetDays, context);
  }
  if (rule.whenKind === "schedule") {
    return scheduleWhenParts(rule.schedule);
  }
  const { part: whenFieldPart, field: whenField } = fieldPart(
    rule.whenFieldId,
    context.fields,
  );
  const lead = mod
    ? [plain("When a "), namePart(mod), plain("'s "), whenFieldPart, plain(" ")]
    : [plain("When "), whenFieldPart, plain(" ")];
  if (!rule.whenCondition) {
    return [...lead, plain("reaches "), missingPart("a value")];
  }
  const rightPart =
    rule.whenCondition.operator === "empty" ||
    rule.whenCondition.operator === "not_empty"
      ? null
      : resolveWireRightPart(
          rule.whenCondition.right,
          whenField,
          context.fields,
        );
  return [...lead, ...thresholdPhrase(rule.whenCondition.operator, rightPart)];
}

function whoConditionParts(
  input:
    | { who: WhoGroupOperator; groupId: string }
    | { who: WhoFieldOperator; fieldId: string },
  context: RuleLookupContext,
): SentencePart[] {
  switch (input.who) {
    case "in_group":
    case "not_in_group": {
      const trimmed = input.groupId.trim();
      const group = trimmed
        ? lookupNamed(context.targets?.groups, trimmed)
        : undefined;
      const groupPart = !trimmed
        ? missingPart("a group")
        : group
          ? namePart(group.name)
          : missingPart("Removed group");
      return [
        plain(
          input.who === "in_group"
            ? "the change was made by someone in "
            : "the change was not made by someone in ",
        ),
        groupPart,
      ];
    }
    case "is_field":
    case "is_not_field": {
      const { part } = fieldPart(input.fieldId, context.fields);
      return [
        plain(
          input.who === "is_field"
            ? "the change was made by the person in "
            : "the change was not made by the person in ",
        ),
        part,
      ];
    }
  }
}

function wireConditionParts(
  condition: AutomationCondition,
  context: RuleLookupContext,
): SentencePart[] {
  if ("who" in condition) {
    return whoConditionParts(condition, context);
  }
  const { part: leftPart, field: leftField } = resolveWireConditionLeft(
    condition.left,
    context,
  );
  const opWord = GUARD_OPERATOR_WORDS[condition.operator];
  if (condition.operator === "empty" || condition.operator === "not_empty") {
    return [leftPart, plain(` ${opWord}`)];
  }
  const rightPart = resolveWireRightPart(
    condition.right,
    leftField,
    context.fields,
  );
  return [leftPart, plain(` ${opWord} `), rightPart];
}

function wireActionValuePart(
  value: AutomationActionValue,
  targetField: OpenViewDataSourceField | undefined,
  fields: GuardFieldLookup,
): SentencePart {
  if ("literal" in value) {
    if (
      value.literal === null ||
      value.literal === undefined ||
      value.literal === ""
    ) {
      return value.literal === null
        ? namePart("empty")
        : missingPart("a value");
    }
    return namePart(formatLiteral(value.literal, targetField));
  }
  if ("copy" in value) {
    return fieldPart(value.copy, fields).part;
  }
  const trimmed = value.expression.trim();
  return trimmed
    ? namePart(formatExpr(trimmed, fields))
    : missingPart("an expression");
}

function notifyRecipientParts(
  action: {
    userIds: readonly string[];
    groupIds: readonly string[];
    userFieldIds: readonly string[];
  },
  context: RuleLookupContext,
): SentencePart[] {
  const entries: SentencePart[][] = [];
  for (const uid of action.userIds) {
    const person = lookupNamed(context.targets?.people, uid);
    entries.push([
      person ? namePart(person.name) : missingPart("Removed person"),
    ]);
  }
  for (const gid of action.groupIds) {
    const group = lookupNamed(context.targets?.groups, gid);
    entries.push([group ? namePart(group.name) : missingPart("Removed group")]);
  }
  for (const fid of action.userFieldIds) {
    entries.push([
      plain("the person in "),
      fieldPart(fid, context.fields).part,
    ]);
  }
  if (entries.length === 0) return [missingPart("recipients")];
  if (entries.length <= 2) return joinedParts(entries, ", ");
  return [
    ...entries[0]!,
    plain(", "),
    ...entries[1]!,
    plain(` + ${entries.length - 2} more`),
  ];
}

function wireActionParts(
  action: AutomationAction,
  context: RuleLookupContext,
): SentencePart[] {
  switch (action.kind) {
    case "set_field": {
      const { part: targetPart, field: targetField } = fieldPart(
        action.fieldId,
        context.fields,
      );
      const valuePart = wireActionValuePart(
        action.value,
        targetField,
        context.fields,
      );
      if ("copy" in action.value) {
        return [
          plain("set "),
          targetPart,
          plain(" to the value of "),
          valuePart,
        ];
      }
      return [plain("set "), targetPart, plain(" to "), valuePart];
    }
    case "create_record": {
      const mod = action.moduleId.trim()
        ? lookupNamed(context.targets?.modules, action.moduleId)
        : undefined;
      const modPart = !action.moduleId.trim()
        ? missingPart("a module")
        : mod
          ? namePart(mod.name)
          : missingPart("Removed module");
      if (context.recordless && !action.linkFieldId?.trim()) {
        return [plain("create a "), modPart];
      }
      return action.linkFieldId?.trim()
        ? [plain("create a "), modPart, plain(" linked to it")]
        : [
            plain("create a "),
            modPart,
            plain(" linked via "),
            missingPart("a link"),
          ];
    }
    case "notify":
      return [plain("notify "), ...notifyRecipientParts(action, context)];
    case "post": {
      const channel = action.conversationId.trim()
        ? lookupNamed(context.targets?.channels, action.conversationId)
        : undefined;
      const channelPart = !action.conversationId.trim()
        ? missingPart("a channel")
        : channel
          ? namePart(`#${channel.name}`)
          : missingPart("Removed channel");
      return [plain("post in "), channelPart];
    }
    case "board_card": {
      if (!action.stageId) return [plain("add a Board card")];
      const stage = lookupNamed(context.targets?.board?.stages, action.stageId);
      return [
        plain("add a Board card in "),
        stage ? namePart(stage.name) : missingPart("Removed stage"),
      ];
    }
  }
}

function draftConditionParts(
  cond: ConditionRowDraft,
  context: RuleLookupContext,
): { parts: SentencePart[]; leftField: OpenViewDataSourceField | undefined } {
  if (isWhoConditionDraft(cond)) {
    const input =
      cond.whoOperator === "in_group" || cond.whoOperator === "not_in_group"
        ? { who: cond.whoOperator, groupId: cond.groupId }
        : { who: cond.whoOperator, fieldId: cond.fieldId };
    return {
      parts: whoConditionParts(input, context),
      leftField: undefined,
    };
  }
  let leftPart: SentencePart;
  let leftField: OpenViewDataSourceField | undefined;
  if (cond.leftFieldId.trim()) {
    ({ part: leftPart, field: leftField } = fieldPart(
      cond.leftFieldId,
      context.fields,
    ));
  } else if (cond.rawLeft?.trim()) {
    ({ part: leftPart, field: leftField } = resolveWireConditionLeft(
      cond.rawLeft,
      context,
    ));
  } else {
    leftPart = missingPart("a field");
  }

  const opWord = GUARD_OPERATOR_WORDS[cond.operator];
  if (cond.operator === "empty" || cond.operator === "not_empty") {
    return { parts: [leftPart, plain(` ${opWord}`)], leftField };
  }

  let rightPart: SentencePart;
  if (cond.rightMode === "field") {
    rightPart = fieldPart(cond.rightFieldId, context.fields).part;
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
      rightPart = namePart(formatLiteral(trimmed, leftField));
    }
  }
  return { parts: [leftPart, plain(` ${opWord} `), rightPart], leftField };
}

function draftWhenParts(
  draft: AutomationRuleDraft,
  context: RuleLookupContext,
): SentencePart[] {
  const mod = context.moduleName?.trim() ?? "";
  if (draft.whenKind === "record-created") {
    return mod
      ? [plain("When a "), namePart(mod), plain(" is created")]
      : [plain("When a record is created")];
  }
  if (draft.whenKind === "field-changed") {
    if (!draft.whenFieldId.trim()) {
      return mod
        ? [plain("When any field on a "), namePart(mod), plain(" changes")]
        : [plain("When any field changes")];
    }
    const { part } = fieldPart(draft.whenFieldId, context.fields);
    return mod
      ? [plain("When a "), namePart(mod), plain("'s "), part, plain(" changes")]
      : [plain("When "), part, plain(" changes")];
  }
  if (draft.whenKind === "date-reached") {
    return dateReachedParts(draft.whenFieldId, draft.whenOffsetDays, context);
  }
  if (draft.whenKind === "schedule") {
    return scheduleWhenParts(draft.schedule);
  }
  const { part: whenFieldPart, field: whenField } = fieldPart(
    draft.whenFieldId,
    context.fields,
  );
  const lead = mod
    ? [plain("When a "), namePart(mod), plain("'s "), whenFieldPart, plain(" ")]
    : [plain("When "), whenFieldPart, plain(" ")];
  if (!draft.whenCondition) {
    return [...lead, plain("reaches "), missingPart("a value")];
  }
  const cond = draft.whenCondition;
  let rightPart: SentencePart | null = null;
  if (cond.operator !== "empty" && cond.operator !== "not_empty") {
    if (cond.rightMode === "field") {
      rightPart = fieldPart(cond.rightFieldId, context.fields).part;
    } else if (cond.rightMode === "expression") {
      const trimmed = cond.rightLiteral.trim();
      rightPart = trimmed
        ? namePart(formatExpr(trimmed, context.fields))
        : missingPart("an expression");
    } else {
      const trimmed = cond.rightLiteral.trim();
      rightPart = trimmed
        ? namePart(formatLiteral(trimmed, whenField))
        : missingPart("a value");
    }
  }
  return [...lead, ...thresholdPhrase(cond.operator, rightPart)];
}

function draftActionParts(
  action: AutomationActionDraft,
  context: RuleLookupContext,
): SentencePart[] {
  switch (action.kind) {
    case "set_field": {
      const { part: targetPart, field: targetField } = fieldPart(
        action.fieldId,
        context.fields,
      );
      let valuePart: SentencePart;
      if (action.valueMode === "copy") {
        return [
          plain("set "),
          targetPart,
          plain(" to the value of "),
          fieldPart(action.copyFieldId, context.fields).part,
        ];
      }
      if (action.valueMode === "expression") {
        const trimmed = action.expression.trim();
        valuePart = trimmed
          ? namePart(formatExpr(trimmed, context.fields))
          : missingPart("an expression");
      } else {
        const trimmed = action.literal.trim();
        valuePart = trimmed
          ? namePart(formatLiteral(trimmed, targetField))
          : missingPart("a value");
      }
      return [plain("set "), targetPart, plain(" to "), valuePart];
    }
    case "create_record": {
      const mod = action.moduleId.trim()
        ? lookupNamed(context.targets?.modules, action.moduleId)
        : undefined;
      const modPart = !action.moduleId.trim()
        ? missingPart("a module")
        : mod
          ? namePart(mod.name)
          : missingPart("Removed module");
      if (context.recordless && !action.linkFieldId?.trim()) {
        return [plain("create a "), modPart];
      }
      return action.linkFieldId?.trim()
        ? [plain("create a "), modPart, plain(" linked to it")]
        : [
            plain("create a "),
            modPart,
            plain(" linked via "),
            missingPart("a link"),
          ];
    }
    case "notify":
      return [plain("notify "), ...notifyRecipientParts(action, context)];
    case "post": {
      const channel = action.conversationId.trim()
        ? lookupNamed(context.targets?.channels, action.conversationId)
        : undefined;
      const channelPart = !action.conversationId.trim()
        ? missingPart("a channel")
        : channel
          ? namePart(`#${channel.name}`)
          : missingPart("Removed channel");
      return [plain("post in "), channelPart];
    }
    case "board_card": {
      if (!action.stageId.trim()) return [plain("add a Board card")];
      const stage = lookupNamed(context.targets?.board?.stages, action.stageId);
      return [
        plain("add a Board card in "),
        stage ? namePart(stage.name) : missingPart("Removed stage"),
      ];
    }
  }
}

/** Plain-language automation rule sentence in parts, highlighting names and missing pieces. */
export function ruleSentenceParts(
  rule: Pick<
    ModuleAutomation,
    | "whenKind"
    | "whenFieldId"
    | "whenCondition"
    | "match"
    | "conditions"
    | "actions"
  > & {
    moduleName?: string | null;
    whenOffsetDays?: number | null;
    schedule?: ScheduleSpec | null;
  },
  context: RuleLookupContext,
): SentencePart[] {
  const effectiveContext: RuleLookupContext = {
    ...context,
    moduleName: context.moduleName ?? rule.moduleName,
    recordless: rule.whenKind === "schedule",
  };
  const when = wireWhenParts(rule, effectiveContext);
  const joinWord = rule.match === "any" ? " or " : " and ";
  const condGroups = rule.conditions.map((cond) =>
    wireConditionParts(cond, effectiveContext),
  );
  const condClause = condGroups.length
    ? [plain(", if "), ...joinedParts(condGroups, joinWord)]
    : [];
  const actionGroups = rule.actions.map((action) =>
    wireActionParts(action, effectiveContext),
  );
  const thenClause = actionGroups.length
    ? joinedParts(actionGroups, " and ")
    : [missingPart("no action yet")];
  return [...when, ...condClause, plain(" → "), ...thenClause];
}

/** Plain-language automation rule sentence for lists and accessible labels. */
export function ruleSentence(
  rule: Pick<
    ModuleAutomation,
    | "whenKind"
    | "whenFieldId"
    | "whenCondition"
    | "match"
    | "conditions"
    | "actions"
  > & {
    moduleName?: string | null;
    whenOffsetDays?: number | null;
    schedule?: ScheduleSpec | null;
  },
  context: RuleLookupContext,
): string {
  return ruleSentenceParts(rule, context)
    .map((part) => part.text)
    .join("");
}

/** Live plain-language sentence for the rule editor draft, following every edit. */
export function ruleDraftSentenceParts(
  draft: AutomationRuleDraft,
  context: RuleLookupContext,
): SentencePart[] {
  const effectiveContext: RuleLookupContext = {
    ...context,
    recordless: draft.whenKind === "schedule",
  };
  const when = draftWhenParts(draft, effectiveContext);
  const joinWord = draft.match === "any" ? " or " : " and ";
  const condGroups = draft.conditions.map(
    (cond) => draftConditionParts(cond, effectiveContext).parts,
  );
  const condClause = condGroups.length
    ? [plain(", if "), ...joinedParts(condGroups, joinWord)]
    : [];
  const actionGroups = draft.actions.map((action) =>
    draftActionParts(action, effectiveContext),
  );
  const thenClause = actionGroups.length
    ? joinedParts(actionGroups, " and ")
    : [missingPart("no action yet")];
  return [...when, ...condClause, plain(" → "), ...thenClause];
}

/** Plain-language labels for every automation run state (spec 7.2). */
export const AUTOMATION_RUN_STATE_LABELS: Record<AutomationRunState, string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  stopped_loop: "Stopped: loop",
  skipped: "Skipped: conditions not met",
  refused: "Refused: outside the department",
};

/** Returns the display label for an automation run state. */
export function automationRunStateLabel(state: AutomationRunState): string {
  return AUTOMATION_RUN_STATE_LABELS[state];
}

/**
 * Formats the run reason shown in the runs list, preserving guard refusal
 * names ("Refused by guard <name>") and loop stop detail.
 */
export function automationRunReasonText(run: {
  state: AutomationRunState;
  message: string | null;
}): string {
  const trimmed = run.message?.trim() ?? "";
  if (run.state === "failed" && trimmed) return trimmed;
  if (run.state === "stopped_loop" && trimmed) return trimmed;
  if (run.state === "refused") return AUTOMATION_RUN_STATE_LABELS.refused;
  if (run.state === "skipped") {
    return trimmed && trimmed !== "Conditions not met"
      ? trimmed
      : AUTOMATION_RUN_STATE_LABELS.skipped;
  }
  return trimmed || AUTOMATION_RUN_STATE_LABELS[run.state];
}

export type ConditionLinkedOperandItem = {
  path: string;
  label: string;
  field: OpenViewDataSourceField;
};

export type TemplateChipItem = {
  id: string;
  label: string;
  snippet: string;
};

export type RuleTemplateLinkInput = Pick<
  DepartmentLinkField,
  "id" | "moduleId" | "name" | "targetModuleId" | "multipleTargets"
> & { isDeleted?: boolean };

/**
 * Builds single-valued outgoing link operands (`{l:<link>:out:<field>}`) for
 * CO-2 conditions and template linked chips.
 */
export function buildConditionLinkedOperands(input: {
  moduleId: string;
  links?: readonly RuleTemplateLinkInput[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
}): ConditionLinkedOperandItem[] {
  if (!input.links || !input.linkedFieldsByModule) return [];
  const items: ConditionLinkedOperandItem[] = [];
  for (const link of input.links) {
    if (
      link.isDeleted ||
      link.moduleId !== input.moduleId ||
      link.multipleTargets ||
      !link.targetModuleId
    ) {
      continue;
    }
    const targetFields = input.linkedFieldsByModule[link.targetModuleId] ?? [];
    for (const field of targetFields) {
      if (!isGuardConditionField(field)) continue;
      items.push({
        path: `{l:${link.id}:out:${field.id}}`,
        label: `${link.name} → ${field.name}`,
        field,
      });
    }
  }
  return items;
}

/** Builds `{Field}` and `{Link → Field}` insert chips for template inputs. */
export function templateInsertables(input: {
  moduleId: string;
  fields: readonly OpenViewDataSourceField[];
  links?: readonly RuleTemplateLinkInput[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
}): { own: TemplateChipItem[]; linked: TemplateChipItem[] } {
  const own = input.fields.filter(isGuardConditionField).map((field) => ({
    id: field.id,
    label: field.name,
    snippet: `{${field.name}}`,
  }));
  const linked = buildConditionLinkedOperands({
    moduleId: input.moduleId,
    links: input.links,
    linkedFieldsByModule: input.linkedFieldsByModule,
  }).map((item) => ({
    id: item.path.slice(3, -1),
    label: item.label,
    snippet: `{${item.label}}`,
  }));
  return { own, linked };
}

/** Converts a stored template (`{f:...}`, `{l:...}`) into readable `{Field}` / `{Link → Field}` text. */
export function templateToEditorText(
  stored: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
  linkContext?: CalculatedLinkContext,
): string {
  return calculatedEditorExpression(stored, fields, linkContext);
}

export type TemplateValidationResult = {
  ok: boolean;
  message?: string;
  invalidTokens: string[];
};

/** Validates template braces and `{Field}` / `{Link → Field}` tokens against live fields and single-valued links. */
export function validateAutomationTemplate(
  text: string,
  context: {
    moduleId: string;
    fields: readonly OpenViewDataSourceField[];
    links?: readonly RuleTemplateLinkInput[];
    linkedFieldsByModule?: Readonly<
      Record<string, readonly OpenViewDataSourceField[]>
    >;
  },
): TemplateValidationResult {
  const tokens: string[] = [];
  let idx = 0;
  while (idx < text.length) {
    const openPos = text.indexOf("{", idx);
    const closePos = text.indexOf("}", idx);
    if (closePos !== -1 && (openPos === -1 || closePos < openPos)) {
      return {
        ok: false,
        message: "Unexpected '}' in template.",
        invalidTokens: [],
      };
    }
    if (openPos === -1) break;
    const endPos = text.indexOf("}", openPos + 1);
    if (endPos === -1) {
      return {
        ok: false,
        message: "Template reference is missing a closing '}'.",
        invalidTokens: [],
      };
    }
    const rawToken = text.slice(openPos + 1, endPos);
    if (rawToken.includes("{")) {
      return {
        ok: false,
        message: "Nested '{' is not allowed in templates.",
        invalidTokens: [],
      };
    }
    const token = rawToken.trim();
    if (!token) {
      return {
        ok: false,
        message: "Template reference '{}' cannot be empty.",
        invalidTokens: [],
      };
    }
    tokens.push(token);
    idx = endPos + 1;
  }

  const ownFields = context.fields.filter(isGuardConditionField);
  const ownByName = new Set(
    ownFields.map((field) => field.name.trim().toLowerCase()),
  );
  const ownById = new Set(ownFields.map((field) => field.id.toLowerCase()));
  const linkedItems = buildConditionLinkedOperands(context);
  const linkedByLabel = new Set(
    linkedItems.map((item) => item.label.trim().toLowerCase()),
  );
  const linkedByPath = new Set(
    linkedItems.map((item) => item.path.slice(1, -1).toLowerCase()),
  );

  const invalidTokens: string[] = [];
  for (const token of tokens) {
    const folded = token.toLowerCase();
    if (token.startsWith("f:") && ownById.has(folded.slice(2).trim())) {
      continue;
    }
    if (token.startsWith("l:") && linkedByPath.has(folded)) {
      continue;
    }
    if (ownByName.has(folded) || linkedByLabel.has(folded)) {
      continue;
    }
    if (!invalidTokens.includes(token)) {
      invalidTokens.push(token);
    }
  }

  if (invalidTokens.length > 0) {
    return {
      ok: false,
      message: `Unknown template token {${invalidTokens[0]}}.`,
      invalidTokens,
    };
  }
  return { ok: true, invalidTokens: [] };
}

export type RuleConditionSerializeResult =
  { ok: true; condition: AutomationCondition } | { ok: false; error: string };

/**
 * Validates and serializes a rule condition draft, supporting CO-1 own fields,
 * CO-2 single-valued outgoing link paths, CO-3 who conditions, and threshold expressions.
 */
export function ruleConditionWireFromDraft(
  draft: ConditionRowDraft | RuleThresholdConditionDraft,
  allFields: readonly OpenViewDataSourceField[],
  linkedOperands: readonly ConditionLinkedOperandItem[] = [],
): RuleConditionSerializeResult {
  if (isWhoConditionDraft(draft)) {
    if (
      draft.whoOperator === "in_group" ||
      draft.whoOperator === "not_in_group"
    ) {
      if (!draft.groupId.trim()) {
        return { ok: false, error: "Choose a group for each condition." };
      }
      return {
        ok: true,
        condition: { who: draft.whoOperator, groupId: draft.groupId },
      };
    }
    if (!draft.fieldId.trim()) {
      return {
        ok: false,
        error: "Choose a person field for each condition.",
      };
    }
    return {
      ok: true,
      condition: { who: draft.whoOperator, fieldId: draft.fieldId },
    };
  }
  if (draft.rightMode === "expression") {
    const leftField = draft.leftFieldId
      ? allFields.find((field) => field.id === draft.leftFieldId)
      : undefined;
    if (!leftField) {
      return { ok: false, error: "Choose a field for the threshold." };
    }
    if (draft.operator === "empty" || draft.operator === "not_empty") {
      return {
        ok: true,
        condition: {
          left: `{f:${leftField.id}}`,
          operator: draft.operator,
          right: null,
        },
      };
    }
    const expr = draft.rightLiteral.trim();
    if (!expr) {
      return { ok: false, error: "Enter an expression." };
    }
    return {
      ok: true,
      condition: {
        left: `{f:${leftField.id}}`,
        operator: draft.operator,
        right: expr,
      },
    };
  }

  if (!draft.leftFieldId && "rawLeft" in draft && draft.rawLeft?.trim()) {
    const lowered = draft.rawLeft.trim().toLowerCase();
    const linked = linkedOperands.find(
      (item) => item.path.toLowerCase() === lowered,
    );
    if (linked) {
      const syntheticField: OpenViewDataSourceField = {
        ...linked.field,
        id: linked.field.id,
      };
      const result = conditionWireFromDraft(
        {
          ...(draft as GuardConditionDraft),
          leftFieldId: syntheticField.id,
          rawLeft: undefined,
        },
        [...allFields, syntheticField],
      );
      if (!result.ok) return result;
      return {
        ok: true,
        condition: {
          ...result.condition,
          left: linked.path,
        },
      };
    }
  }

  return conditionWireFromDraft(draft as GuardConditionDraft, allFields);
}

function actionValueDraftFromWire(
  value: AutomationActionValue,
  sourceFields: readonly OpenViewDataSourceField[],
): {
  valueMode: "literal" | "copy" | "expression";
  literal: string;
  copyFieldId: string;
  expression: string;
} {
  if ("copy" in value) {
    return {
      valueMode: "copy",
      literal: "",
      copyFieldId: value.copy,
      expression: "",
    };
  }
  if ("expression" in value) {
    return {
      valueMode: "expression",
      literal: "",
      copyFieldId: "",
      expression: calculatedEditorExpression(value.expression, sourceFields),
    };
  }
  const lit = value.literal;
  return {
    valueMode: "literal",
    literal: lit === null || lit === undefined ? "" : String(lit),
    copyFieldId: "",
    expression: "",
  };
}

function asGuardCondition(cond: AutomationFieldCondition): GuardCondition {
  if (
    cond.right !== null &&
    typeof cond.right === "object" &&
    "literal" in cond.right
  ) {
    const lit = cond.right.literal;
    const scalar =
      typeof lit === "string" ||
      typeof lit === "number" ||
      typeof lit === "boolean" ||
      lit === null
        ? lit
        : JSON.stringify(lit);
    return {
      left: cond.left,
      operator: cond.operator,
      right: { literal: scalar },
    };
  }
  return {
    left: cond.left,
    operator: cond.operator,
    right: typeof cond.right === "string" ? cond.right : null,
  };
}

/** Converts a stored `ModuleAutomation` into an editable `AutomationRuleDraft`. */
export function ruleDraftFromAutomation(
  rule: ModuleAutomation,
  context: {
    moduleId: string;
    fields: readonly OpenViewDataSourceField[];
    links?: readonly RuleTemplateLinkInput[];
    linkedFieldsByModule?: Readonly<
      Record<string, readonly OpenViewDataSourceField[]>
    >;
  },
): AutomationRuleDraft {
  const linkContext: CalculatedLinkContext | undefined = context.links
    ? {
        moduleId: context.moduleId,
        links: context.links.map((link) => ({
          id: link.id,
          moduleId: link.moduleId,
          name: link.name,
          targetModuleId: link.targetModuleId,
          multipleTargets: Boolean(link.multipleTargets),
          isDeleted: Boolean(link.isDeleted),
        })),
        fieldsByModule: context.linkedFieldsByModule ?? {},
        modules: [],
      }
    : undefined;

  let whenCondition: RuleThresholdConditionDraft | null = null;
  if (rule.whenKind === "threshold-crossed") {
    if (rule.whenCondition) {
      const base = conditionDraftFromWire(
        asGuardCondition(rule.whenCondition),
        context.fields,
        "when-cond",
      );
      const isRightExpression =
        typeof rule.whenCondition.right === "string" &&
        !FIELD_REF_RE.test(rule.whenCondition.right.trim());
      whenCondition = {
        id: base.id,
        leftFieldId: base.leftFieldId || (rule.whenFieldId ?? ""),
        operator: base.operator,
        rightMode: isRightExpression ? "expression" : base.rightMode,
        rightLiteral: isRightExpression
          ? calculatedEditorExpression(
              rule.whenCondition.right as string,
              context.fields,
            )
          : base.rightLiteral,
        rightFieldId: base.rightFieldId,
      };
    } else {
      whenCondition = {
        id: "when-cond",
        leftFieldId: rule.whenFieldId ?? "",
        operator: "<",
        rightMode: "literal",
        rightLiteral: "",
        rightFieldId: "",
      };
    }
  }

  return {
    name: rule.name,
    whenKind: rule.whenKind,
    whenFieldId: rule.whenFieldId ?? "",
    whenCondition,
    whenOffsetDays: rule.whenOffsetDays ?? 0,
    schedule: rule.schedule
      ? {
          cadence: rule.schedule.cadence,
          time: rule.schedule.time,
          weekday: rule.schedule.weekday ?? 1,
          monthDays: rule.schedule.monthDays
            ? [...rule.schedule.monthDays]
            : [1],
        }
      : null,
    match: rule.match,
    conditions: rule.conditions.map((cond, index): ConditionRowDraft => {
      if ("who" in cond) {
        return {
          id: `init-${index}`,
          kind: "who",
          whoOperator: cond.who,
          groupId: "groupId" in cond ? cond.groupId : "",
          fieldId: "fieldId" in cond ? cond.fieldId : "",
        };
      }
      return conditionDraftFromWire(
        asGuardCondition(cond),
        context.fields,
        `init-${index}`,
      );
    }),
    actions: rule.actions.map((action): AutomationActionDraft => {
      switch (action.kind) {
        case "set_field":
          return {
            kind: "set_field",
            fieldId: action.fieldId,
            ...actionValueDraftFromWire(action.value, context.fields),
          };
        case "create_record":
          return {
            kind: "create_record",
            moduleId: action.moduleId,
            linkFieldId: action.linkFieldId ?? "",
            values: action.values.map((entry) => ({
              fieldId: entry.fieldId,
              ...actionValueDraftFromWire(entry.value, context.fields),
            })),
          };
        case "notify":
          return {
            kind: "notify",
            userIds: [...action.userIds],
            groupIds: [...action.groupIds],
            userFieldIds: [...action.userFieldIds],
            message: templateToEditorText(
              action.message,
              context.fields,
              linkContext,
            ),
          };
        case "post":
          return {
            kind: "post",
            conversationId: action.conversationId,
            message: templateToEditorText(
              action.message,
              context.fields,
              linkContext,
            ),
          };
        case "board_card":
          return {
            kind: "board_card",
            title: templateToEditorText(
              action.title,
              context.fields,
              linkContext,
            ),
            description: action.description
              ? templateToEditorText(
                  action.description,
                  context.fields,
                  linkContext,
                )
              : "",
            stageId: action.stageId ?? "",
          };
      }
    }),
  };
}

export type RuleDraftValidationTarget =
  | { area: "name" }
  | { area: "whenField" }
  | { area: "whenCondition" }
  | { area: "whenOffset" }
  | { area: "whenSchedule"; field?: "time" | "weekday" | "monthDays" }
  | { area: "conditions"; index?: number }
  | { area: "action"; index: number; field?: string }
  | { area: "form" };

type ActionTargetFieldLike =
  | Pick<
      OpenViewDataSourceField,
      "id" | "name" | "type" | "required" | "config"
    >
  | Pick<
      AutomationTargetField,
      "id" | "name" | "type" | "required" | "options"
    >;

function serializeActionValueDraft(
  entry: {
    valueMode: "literal" | "copy" | "expression";
    literal: string;
    copyFieldId: string;
    expression: string;
  },
  targetField: ActionTargetFieldLike,
  sourceFields: readonly OpenViewDataSourceField[],
): { ok: true; value: AutomationActionValue } | { ok: false; error: string } {
  if (entry.valueMode === "copy") {
    if (!entry.copyFieldId.trim()) {
      return { ok: false, error: "Choose a field to copy from." };
    }
    return { ok: true, value: { copy: entry.copyFieldId } };
  }
  if (entry.valueMode === "expression") {
    const expr = entry.expression.trim();
    if (!expr) {
      return { ok: false, error: "Enter an expression." };
    }
    return { ok: true, value: { expression: expr } };
  }

  const config =
    "config" in targetField
      ? targetField.config
      : { options: targetField.options ?? [] };
  const effective = openViewEffectiveFieldType({
    type: targetField.type as OpenViewDataSourceField["type"],
    config,
  });
  const syntheticField: OpenViewDataSourceField = {
    id: targetField.id,
    moduleId: sourceFields[0]?.moduleId ?? targetField.id,
    name: targetField.name,
    type: effective,
    required: targetField.required,
    position: 0,
    config,
  };
  const serialized = conditionWireFromDraft(
    {
      id: "val",
      leftFieldId: syntheticField.id,
      operator: "=",
      rightMode: "literal",
      rightLiteral: entry.literal,
      rightFieldId: "",
    },
    [syntheticField],
  );
  if (!serialized.ok) {
    return { ok: false, error: serialized.error };
  }
  const right = serialized.condition.right;
  if (right && typeof right === "object" && "literal" in right) {
    return { ok: true, value: { literal: right.literal } };
  }
  return { ok: false, error: "Enter a value." };
}

export type RulePayloadResult =
  | { ok: true; payload: AutomationTrialDraft }
  | { ok: false; error: string; target: RuleDraftValidationTarget };

/**
 * Validates an editor `AutomationRuleDraft` and builds the API create/trial payload,
 * returning inline target info on the first incomplete piece.
 */
export function rulePayloadFromDraft(
  draft: AutomationRuleDraft,
  context: {
    fields: readonly OpenViewDataSourceField[];
    linkedOperands?: readonly ConditionLinkedOperandItem[];
    targets?: AutomationTargets;
    allowBlankNameForTrial?: boolean;
  },
): RulePayloadResult {
  const trimmedName = draft.name.trim();
  if (!trimmedName && !context.allowBlankNameForTrial) {
    return {
      ok: false,
      error: "Enter a rule name.",
      target: { area: "name" },
    };
  }

  let whenFieldId: string | null = null;
  let whenCondition: AutomationCondition | null = null;
  let whenOffsetDays: number | null = null;
  let schedule: ScheduleSpec | null = null;

  if (draft.whenKind === "field-changed") {
    whenFieldId = draft.whenFieldId.trim() ? draft.whenFieldId : null;
  } else if (draft.whenKind === "date-reached") {
    if (!draft.whenFieldId.trim()) {
      return {
        ok: false,
        error: "Choose a date field.",
        target: { area: "whenField" },
      };
    }
    if (
      !Number.isInteger(draft.whenOffsetDays) ||
      draft.whenOffsetDays < -365 ||
      draft.whenOffsetDays > 365
    ) {
      return {
        ok: false,
        error: "Enter whole days from -365 to 365.",
        target: { area: "whenOffset" },
      };
    }
    whenFieldId = draft.whenFieldId;
    whenOffsetDays = draft.whenOffsetDays;
  } else if (draft.whenKind === "schedule") {
    const sched = draft.schedule;
    if (!sched || !SCHEDULE_TIME_RE.test(sched.time.trim())) {
      return {
        ok: false,
        error: "Choose a time of day.",
        target: { area: "whenSchedule", field: "time" },
      };
    }
    const time = sched.time.trim();
    if (sched.cadence === "daily") {
      schedule = { cadence: "daily", time, weekday: null, monthDays: null };
    } else if (sched.cadence === "weekly") {
      if (
        !Number.isInteger(sched.weekday) ||
        sched.weekday < 1 ||
        sched.weekday > 7
      ) {
        return {
          ok: false,
          error: "Choose a day of the week.",
          target: { area: "whenSchedule", field: "weekday" },
        };
      }
      schedule = {
        cadence: "weekly",
        time,
        weekday: sched.weekday,
        monthDays: null,
      };
    } else {
      const days = sortMonthDays(sched.monthDays);
      if (days.length === 0) {
        return {
          ok: false,
          error: "Choose at least one day of the month.",
          target: { area: "whenSchedule", field: "monthDays" },
        };
      }
      schedule = { cadence: "monthly", time, weekday: null, monthDays: days };
    }
  } else if (draft.whenKind === "threshold-crossed") {
    if (!draft.whenFieldId.trim()) {
      return {
        ok: false,
        error: "Choose a field to watch.",
        target: { area: "whenField" },
      };
    }
    whenFieldId = draft.whenFieldId;
    const cond = draft.whenCondition;
    if (!cond) {
      return {
        ok: false,
        error: "Set the limit to watch for.",
        target: { area: "whenCondition" },
      };
    }
    const serialized = ruleConditionWireFromDraft(
      { ...cond, leftFieldId: whenFieldId },
      context.fields,
    );
    if (!serialized.ok) {
      return {
        ok: false,
        error: serialized.error,
        target: { area: "whenCondition" },
      };
    }
    if (serialized.condition && "who" in serialized.condition) {
      return {
        ok: false,
        error: "Who conditions are not allowed in When.",
        target: { area: "whenCondition" },
      };
    }
    whenCondition = serialized.condition;
  }

  const isSchedule = draft.whenKind === "schedule";
  if (isSchedule && draft.conditions.length > 0) {
    return {
      ok: false,
      error: "Not available on a schedule.",
      target: { area: "conditions", index: 0 },
    };
  }

  const wireConditions: AutomationCondition[] = [];
  for (let idx = 0; idx < draft.conditions.length; idx += 1) {
    const result = ruleConditionWireFromDraft(
      draft.conditions[idx]!,
      context.fields,
      context.linkedOperands,
    );
    if (!result.ok) {
      return {
        ok: false,
        error: result.error,
        target: { area: "conditions", index: idx },
      };
    }
    wireConditions.push(result.condition);
  }

  if (draft.actions.length === 0) {
    return {
      ok: false,
      error: "Add at least one action.",
      target: { area: "form" },
    };
  }

  const wireActions: AutomationTrialDraft["actions"] = [];
  for (let idx = 0; idx < draft.actions.length; idx += 1) {
    const action = draft.actions[idx]!;
    switch (action.kind) {
      case "set_field": {
        if (isSchedule) {
          return {
            ok: false,
            error: "Not available on a schedule.",
            target: { area: "action", index: idx, field: "form" },
          };
        }
        const targetField = context.fields.find(
          (item) => item.id === action.fieldId,
        );
        if (!targetField) {
          return {
            ok: false,
            error: "Choose a field to update.",
            target: { area: "action", index: idx, field: "fieldId" },
          };
        }
        const val = serializeActionValueDraft(
          action,
          targetField,
          context.fields,
        );
        if (!val.ok) {
          return {
            ok: false,
            error: val.error,
            target: { area: "action", index: idx, field: "value" },
          };
        }
        wireActions.push({
          kind: "set_field",
          fieldId: targetField.id,
          value: val.value,
        });
        break;
      }
      case "create_record": {
        if (!action.moduleId.trim()) {
          return {
            ok: false,
            error: "Choose a module to create a record in.",
            target: { area: "action", index: idx, field: "moduleId" },
          };
        }
        if (!isSchedule && !action.linkFieldId.trim()) {
          return {
            ok: false,
            error: "Choose the link back to this module.",
            target: { area: "action", index: idx, field: "linkFieldId" },
          };
        }
        const targetModule = context.targets?.modules.find(
          (mod) => mod.id === action.moduleId,
        );
        const serializedValues: Array<{
          fieldId: string;
          value: AutomationActionValue;
        }> = [];
        for (const entry of action.values) {
          const targetField = targetModule?.fields.find(
            (item) => item.id === entry.fieldId,
          );
          if (!targetField) {
            return {
              ok: false,
              error: "Choose a target field for each value row.",
              target: { area: "action", index: idx, field: "values" },
            };
          }
          const val = serializeActionValueDraft(
            entry,
            targetField,
            context.fields,
          );
          if (!val.ok) {
            return {
              ok: false,
              error: val.error,
              target: { area: "action", index: idx, field: "values" },
            };
          }
          serializedValues.push({ fieldId: targetField.id, value: val.value });
        }
        wireActions.push({
          kind: "create_record",
          moduleId: action.moduleId,
          linkFieldId: isSchedule ? null : action.linkFieldId,
          values: serializedValues,
        });
        break;
      }
      case "notify": {
        if (
          action.userIds.length === 0 &&
          action.groupIds.length === 0 &&
          action.userFieldIds.length === 0
        ) {
          return {
            ok: false,
            error: "Choose at least one recipient.",
            target: { area: "action", index: idx, field: "recipients" },
          };
        }
        if (!action.message.trim()) {
          return {
            ok: false,
            error: "Enter a notification message.",
            target: { area: "action", index: idx, field: "message" },
          };
        }
        wireActions.push({
          kind: "notify",
          userIds: action.userIds,
          groupIds: action.groupIds,
          userFieldIds: action.userFieldIds,
          message: action.message.trim(),
        });
        break;
      }
      case "post": {
        if (!action.conversationId.trim()) {
          return {
            ok: false,
            error: "Choose a channel.",
            target: { area: "action", index: idx, field: "conversationId" },
          };
        }
        if (!action.message.trim()) {
          return {
            ok: false,
            error: "Enter a post message.",
            target: { area: "action", index: idx, field: "message" },
          };
        }
        wireActions.push({
          kind: "post",
          conversationId: action.conversationId,
          message: action.message.trim(),
        });
        break;
      }
      case "board_card": {
        if (!action.title.trim()) {
          return {
            ok: false,
            error: "Enter a card title.",
            target: { area: "action", index: idx, field: "title" },
          };
        }
        wireActions.push({
          kind: "board_card",
          title: action.title.trim(),
          description: action.description.trim()
            ? action.description.trim()
            : null,
          stageId: action.stageId.trim() ? action.stageId : null,
        });
        break;
      }
    }
  }

  return {
    ok: true,
    payload: {
      name: trimmedName || "Draft rule",
      whenKind: draft.whenKind,
      whenFieldId,
      whenCondition,
      whenOffsetDays,
      schedule,
      match: draft.match,
      conditions: wireConditions,
      actions: wireActions,
    },
  };
}

/** Maps a server 422 `automation_invalid` path (`actions[2].message`, etc.) to an editor control. */
export function mapAutomationRefusalTarget(
  path: string,
): RuleDraftValidationTarget {
  const trimmed = path.trim();
  if (trimmed === "when_field_id") return { area: "whenField" };
  if (trimmed === "when_offset_days") return { area: "whenOffset" };
  if (trimmed === "schedule") return { area: "whenSchedule" };
  if (trimmed === "schedule.time") {
    return { area: "whenSchedule", field: "time" };
  }
  if (trimmed === "schedule.weekday") {
    return { area: "whenSchedule", field: "weekday" };
  }
  if (trimmed === "schedule.month_days") {
    return { area: "whenSchedule", field: "monthDays" };
  }
  if (trimmed.startsWith("when_condition")) return { area: "whenCondition" };
  const condMatch = /^conditions\[(\d+)\]/.exec(trimmed);
  if (condMatch) {
    return { area: "conditions", index: Number(condMatch[1]) };
  }
  if (trimmed === "conditions") return { area: "conditions" };
  const actionMatch = /^actions\[(\d+)\](?:\.(.+))?$/.exec(trimmed);
  if (actionMatch) {
    const rawSubfield = actionMatch[2] ?? "";
    let field: string | undefined;
    if (rawSubfield.startsWith("field_id")) field = "fieldId";
    else if (rawSubfield.startsWith("module_id")) field = "moduleId";
    else if (rawSubfield.startsWith("link_field_id")) field = "linkFieldId";
    else if (rawSubfield.startsWith("values")) field = "values";
    else if (
      rawSubfield.startsWith("user_ids") ||
      rawSubfield.startsWith("group_ids") ||
      rawSubfield.startsWith("user_field_ids")
    ) {
      field = "recipients";
    } else if (rawSubfield.startsWith("conversation_id")) {
      field = "conversationId";
    } else if (rawSubfield.startsWith("stage_id")) field = "stageId";
    else if (rawSubfield.startsWith("title")) field = "title";
    else if (rawSubfield.startsWith("description")) field = "description";
    else if (rawSubfield.startsWith("message")) field = "message";
    else if (rawSubfield.startsWith("value")) field = "value";
    return { area: "action", index: Number(actionMatch[1]), field };
  }
  return { area: "form" };
}

/** Plain-language banner text for a rule's `repair` payload. */
export function formatAutomationRepairMessage(
  repair: AutomationRepairInfo,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
  modules?: readonly { id: string; name: string }[],
): string {
  const lowered = repair.fieldId.toLowerCase();
  const fieldName = fields.find(
    (item) => item.id.toLowerCase() === lowered,
  )?.name;
  const modName = modules?.find(
    (item) => item.id.toLowerCase() === lowered,
  )?.name;
  const target = fieldName ?? modName;
  switch (repair.reason) {
    case "field_closed":
      return target
        ? `${target} was closed. Fix the broken reference and save to re-enable.`
        : "A field used by this rule was closed. Fix the broken reference and save to re-enable.";
    case "field_retyped":
      return target
        ? `${target} changed type. Fix the broken reference and save to re-enable.`
        : "A field used by this rule changed type. Fix the broken reference and save to re-enable.";
    case "module_closed":
      return target
        ? `${target} was closed. Fix the broken reference and save to re-enable.`
        : "A target module used by this rule was closed. Fix the broken reference and save to re-enable.";
    case "link_closed":
      return target
        ? `Link ${target} was closed. Fix the broken reference and save to re-enable.`
        : "A link used by this rule was closed. Fix the broken reference and save to re-enable.";
    default:
      return "Update the broken reference and save to re-enable.";
  }
}
