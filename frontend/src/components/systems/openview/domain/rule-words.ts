import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import type {
  AutomationAction,
  AutomationActionValue,
  AutomationCondition,
  AutomationConditionOperator,
  AutomationMatch,
  AutomationRunState,
  AutomationTargets,
  ModuleAutomation,
  WhenKind,
} from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  GUARD_OPERATOR_WORDS,
  type GuardConditionDraft,
  type GuardFieldLookup,
  type SentencePart,
} from "./guard-words";
import { openViewEffectiveFieldType } from "./record-display";
import { selectOptions } from "./record-form";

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
};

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

export type AutomationRuleDraft = {
  name: string;
  whenKind: WhenKind;
  whenFieldId: string;
  whenCondition: GuardConditionDraft | null;
  match: AutomationMatch;
  conditions: GuardConditionDraft[];
  actions: AutomationActionDraft[];
};

const plain = (text: string): SentencePart => ({ text, kind: "plain" });
const namePart = (text: string): SentencePart => ({ text, kind: "name" });
const missingPart = (text: string): SentencePart => ({ text, kind: "missing" });

const FIELD_REF_RE = /^\{f:([0-9a-f-]{36})\}$/i;
const ANY_FIELD_REF_RE = /\{f:([0-9a-f-]{36})\}/gi;
const LINK_OUT_RE = /^\{l:([0-9a-f-]{36}):out:([0-9a-f-]{36})\}$/i;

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
  right: AutomationCondition["right"],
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

function wireWhenParts(
  rule: {
    whenKind: WhenKind;
    whenFieldId: string | null;
    whenCondition: AutomationCondition | null;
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

function wireConditionParts(
  condition: AutomationCondition,
  context: RuleLookupContext,
): SentencePart[] {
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
      return action.linkFieldId.trim()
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
  cond: GuardConditionDraft,
  context: RuleLookupContext,
): { parts: SentencePart[]; leftField: OpenViewDataSourceField | undefined } {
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
      return action.linkFieldId.trim()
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
  > & { moduleName?: string | null },
  context: RuleLookupContext,
): SentencePart[] {
  const effectiveContext: RuleLookupContext = {
    ...context,
    moduleName: context.moduleName ?? rule.moduleName,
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
  > & { moduleName?: string | null },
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
  const when = draftWhenParts(draft, context);
  const joinWord = draft.match === "any" ? " or " : " and ";
  const condGroups = draft.conditions.map(
    (cond) => draftConditionParts(cond, context).parts,
  );
  const condClause = condGroups.length
    ? [plain(", if "), ...joinedParts(condGroups, joinWord)]
    : [];
  const actionGroups = draft.actions.map((action) =>
    draftActionParts(action, context),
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
  if (run.state === "skipped") return AUTOMATION_RUN_STATE_LABELS.skipped;
  return trimmed || AUTOMATION_RUN_STATE_LABELS[run.state];
}
