import { z } from "zod";
import { ApiError, apiContractError, apiFetch } from "@/lib/api";
import { isEditionRefusal } from "@/lib/api-errors";
import { automationApprovalSummarySchema } from "./automation-approvals-api";
import { type OpenViewPage, uuidSchema } from "./views-schemas";

// Manager-added module automations (docs/specs/automations-engine.md section 6).
// Routes require department `manage` and the Office edition (`automations`
// feature), so reads use `apiFetch` rather than `openViewReadFetch` (a 403
// edition/manage refusal must not trip the OpenView records.read latch).

const timestampSchema = z.iso.datetime({ offset: true });

export const whenKindSchema = z.enum([
  "record-created",
  "field-changed",
  "threshold-crossed",
  "date-reached",
  "schedule",
]);
export const scheduleCadenceSchema = z.enum(["daily", "weekly", "monthly"]);
export const scheduleMonthDaySchema = z.union([
  z.number().int().min(1).max(28),
  z.literal("last"),
]);
export const automationMatchSchema = z.enum(["all", "any"]);
export const conditionOperatorSchema = z.enum([
  "<",
  "<=",
  "=",
  "!=",
  ">",
  ">=",
  "empty",
  "not_empty",
]);
export const whoGroupOperatorSchema = z.enum(["in_group", "not_in_group"]);
export const whoFieldOperatorSchema = z.enum(["is_field", "is_not_field"]);
export const automationRunStateSchema = z.enum([
  "succeeded",
  "failed",
  "stopped_loop",
  "skipped",
  "refused",
]);
export const automationPostStateSchema = z.enum(["pending", "sent", "failed"]);

export type WhenKind = z.output<typeof whenKindSchema>;
export type ScheduleCadence = z.output<typeof scheduleCadenceSchema>;
export type ScheduleMonthDay = z.output<typeof scheduleMonthDaySchema>;
export type AutomationMatch = z.output<typeof automationMatchSchema>;
export type AutomationConditionOperator = z.output<
  typeof conditionOperatorSchema
>;
export type WhoGroupOperator = z.output<typeof whoGroupOperatorSchema>;
export type WhoFieldOperator = z.output<typeof whoFieldOperatorSchema>;
export type AutomationRunState = z.output<typeof automationRunStateSchema>;
export type AutomationPostState = z.output<typeof automationPostStateSchema>;

const jsonScalarSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    jsonScalarSchema,
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const conditionLiteralSchema = z
  .object({
    literal: jsonValueSchema,
  })
  .strict();

const fieldConditionSchema = z
  .object({
    left: z.string().min(1).max(2000),
    operator: conditionOperatorSchema,
    right: z
      .union([z.string(), conditionLiteralSchema, z.null()])
      .optional()
      .transform((value) => value ?? null),
  })
  .strict();

const wireWhoGroupConditionSchema = z
  .object({
    who: whoGroupOperatorSchema,
    group_id: uuidSchema,
  })
  .strict()
  .transform(({ who, group_id }) => ({
    who,
    groupId: group_id,
  }));

const wireWhoFieldConditionSchema = z
  .object({
    who: whoFieldOperatorSchema,
    field_id: uuidSchema,
  })
  .strict()
  .transform(({ who, field_id }) => ({
    who,
    fieldId: field_id,
  }));

const wireAutomationConditionSchema = z.union([
  fieldConditionSchema,
  wireWhoGroupConditionSchema,
  wireWhoFieldConditionSchema,
]);

const whoGroupConditionInputSchema = z
  .object({
    who: whoGroupOperatorSchema,
    groupId: uuidSchema,
  })
  .strict();

const whoFieldConditionInputSchema = z
  .object({
    who: whoFieldOperatorSchema,
    fieldId: uuidSchema,
  })
  .strict();

const automationConditionInputSchema = z.union([
  fieldConditionSchema,
  whoGroupConditionInputSchema,
  whoFieldConditionInputSchema,
]);

export type AutomationFieldCondition = z.output<typeof fieldConditionSchema>;
export type WhoGroupCondition = z.output<typeof wireWhoGroupConditionSchema>;
export type WhoFieldCondition = z.output<typeof wireWhoFieldConditionSchema>;
export type WhoCondition = WhoGroupCondition | WhoFieldCondition;
export type AutomationCondition = z.output<
  typeof wireAutomationConditionSchema
>;

const literalValueSpecSchema = z
  .object({
    literal: jsonValueSchema,
  })
  .strict();

const copyValueSpecSchema = z
  .object({
    copy: uuidSchema,
  })
  .strict();

const expressionValueSpecSchema = z
  .object({
    expression: z.string().min(1).max(2000),
  })
  .strict();

const actionValueSpecSchema = z.union([
  literalValueSpecSchema,
  copyValueSpecSchema,
  expressionValueSpecSchema,
]);

export type AutomationActionValue = z.output<typeof actionValueSpecSchema>;

const wireCreateRecordValueSchema = z
  .object({
    field_id: uuidSchema,
    value: actionValueSpecSchema,
  })
  .strict()
  .transform(({ field_id, value }) => ({
    fieldId: field_id,
    value,
  }));

const wireSetFieldActionSchema = z
  .object({
    kind: z.literal("set_field"),
    field_id: uuidSchema,
    value: actionValueSpecSchema,
  })
  .strict()
  .transform(({ kind, field_id, value }) => ({
    kind,
    fieldId: field_id,
    value,
  }));

const wireCreateRecordActionSchema = z
  .object({
    kind: z.literal("create_record"),
    module_id: uuidSchema,
    link_field_id: uuidSchema.nullable().optional(),
    values: z.array(wireCreateRecordValueSchema).max(200).default([]),
    // A1: the response marks an action whose target module is in another
    // department; the editor tells the manager it saves off for approval.
    cross_department: z.boolean().optional(),
  })
  .strict()
  .transform(
    ({ kind, module_id, link_field_id, values, cross_department }) => ({
      kind,
      moduleId: module_id,
      linkFieldId: link_field_id ?? null,
      values,
      ...(cross_department ? { crossDepartment: true as const } : {}),
    }),
  );

const wireNotifyActionSchema = z
  .object({
    kind: z.literal("notify"),
    user_ids: z.array(uuidSchema).max(200).default([]),
    group_ids: z.array(uuidSchema).max(200).default([]),
    user_field_ids: z.array(uuidSchema).max(200).default([]),
    message: z.string().min(1).max(300),
  })
  .strict()
  .transform(({ kind, user_ids, group_ids, user_field_ids, message }) => ({
    kind,
    userIds: user_ids,
    groupIds: group_ids,
    userFieldIds: user_field_ids,
    message,
  }));

const wirePostActionSchema = z
  .object({
    kind: z.literal("post"),
    conversation_id: uuidSchema,
    message: z.string().min(1).max(1000),
  })
  .strict()
  .transform(({ kind, conversation_id, message }) => ({
    kind,
    conversationId: conversation_id,
    message,
  }));

const wireBoardCardActionSchema = z
  .object({
    kind: z.literal("board_card"),
    title: z.string().min(1).max(200),
    description: z.string().max(5000).nullable().optional(),
    stage_id: uuidSchema.nullable().optional(),
  })
  .strict()
  .transform(({ kind, title, description, stage_id }) => ({
    kind,
    title,
    description: description ?? null,
    stageId: stage_id ?? null,
  }));

const wireAutomationActionSchema = z.discriminatedUnion("kind", [
  wireSetFieldActionSchema,
  wireCreateRecordActionSchema,
  wireNotifyActionSchema,
  wirePostActionSchema,
  wireBoardCardActionSchema,
]);

export type AutomationAction = z.output<typeof wireAutomationActionSchema>;

const automationRepairSchema = z
  .object({
    reason: z.string().min(1),
    field_id: z.string().min(1),
  })
  .strict()
  .transform(({ reason, field_id }) => ({
    reason,
    fieldId: field_id,
  }));

export type AutomationRepairInfo = z.output<typeof automationRepairSchema>;

const automationLastRunSchema = z
  .object({
    state: automationRunStateSchema,
    created_at: timestampSchema,
  })
  .strict()
  .transform(({ state, created_at }) => ({
    state,
    createdAt: created_at,
  }));

export type AutomationLastRunInfo = z.output<typeof automationLastRunSchema>;

const wireScheduleSpecSchema = z
  .object({
    cadence: scheduleCadenceSchema,
    time: z.string(),
    weekday: z.number().int().min(1).max(7).nullable().optional(),
    month_days: z.array(scheduleMonthDaySchema).nullable().optional(),
  })
  .strict()
  .transform(({ cadence, time, weekday, month_days }) => ({
    cadence,
    time,
    weekday: weekday ?? null,
    monthDays: month_days ?? null,
  }));

const scheduleSpecInputSchema = z
  .object({
    cadence: scheduleCadenceSchema,
    time: z.string(),
    weekday: z.number().int().min(1).max(7).nullable().optional(),
    monthDays: z.array(scheduleMonthDaySchema).nullable().optional(),
  })
  .strict();

export type ScheduleSpec = z.output<typeof wireScheduleSpecSchema>;

const automationResponseSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    module_name: z.string(),
    name: z.string().min(1).max(120),
    enabled: z.boolean(),
    enabled_by: uuidSchema.nullable(),
    when_kind: whenKindSchema,
    when_field_id: uuidSchema.nullable(),
    when_condition: fieldConditionSchema.nullable().optional(),
    when_offset_days: z.number().int().min(-365).max(365).nullable().optional(),
    schedule: wireScheduleSpecSchema.nullable().optional(),
    match: automationMatchSchema,
    conditions: z.array(wireAutomationConditionSchema),
    actions: z.array(wireAutomationActionSchema),
    repair: automationRepairSchema.nullable().optional(),
    position: z.number().int().min(0),
    last_run: automationLastRunSchema.nullable().optional(),
    approvals: z.array(automationApprovalSummarySchema).default([]),
    created_at: timestampSchema,
    updated_at: timestampSchema,
    performed_by: uuidSchema.nullable(),
  })
  .strict()
  .transform((rule) => ({
    id: rule.id,
    moduleId: rule.module_id,
    moduleName: rule.module_name,
    name: rule.name,
    enabled: rule.enabled,
    enabledBy: rule.enabled_by,
    whenKind: rule.when_kind,
    whenFieldId: rule.when_field_id,
    whenCondition: rule.when_condition ?? null,
    whenOffsetDays: rule.when_offset_days ?? null,
    schedule: rule.schedule ?? null,
    match: rule.match,
    conditions: rule.conditions,
    actions: rule.actions,
    repair: rule.repair ?? null,
    position: rule.position,
    lastRun: rule.last_run ?? null,
    approvals: rule.approvals,
    createdAt: rule.created_at,
    updatedAt: rule.updated_at,
    performedBy: rule.performed_by,
  }));

export type ModuleAutomation = z.output<typeof automationResponseSchema>;

const paginationSchema = z
  .object({
    limit: z.number().int().min(1).max(100),
    offset: z.number().int().min(0),
    count: z.number().int().min(0),
    total: z.number().int().min(0),
    has_more: z.boolean(),
    total_is_capped: z.boolean().default(false),
  })
  .strict()
  .transform(({ has_more, total_is_capped, ...pagination }) => ({
    ...pagination,
    hasMore: has_more,
    totalIsCapped: total_is_capped,
  }));

function listResponseSchema<Item extends z.ZodType>(item: Item) {
  return z
    .object({ items: z.array(item), pagination: paginationSchema })
    .strict();
}

const automationRunPostSchema = z
  .object({
    state: automationPostStateSchema,
    failure: z.string().nullable().optional(),
  })
  .strict()
  .transform(({ state, failure }) => ({
    state,
    failure: failure ?? null,
  }));

export type AutomationRunPostInfo = z.output<typeof automationRunPostSchema>;

const automationRunSchema = z
  .object({
    id: uuidSchema,
    created_at: timestampSchema,
    record_id: uuidSchema.nullable(),
    record_title: z.string().nullable().optional(),
    state: automationRunStateSchema,
    message: z.string().nullable().optional(),
    summary: z.array(z.record(z.string(), z.unknown())),
    posts: z.array(automationRunPostSchema).default([]),
  })
  .strict()
  .transform((run) => ({
    id: run.id,
    createdAt: run.created_at,
    recordId: run.record_id,
    recordTitle: run.record_title ?? null,
    state: run.state,
    message: run.message ?? null,
    summary: run.summary,
    posts: run.posts,
  }));

export type AutomationRun = z.output<typeof automationRunSchema>;

const automationTargetFieldSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    type: z.string(),
    required: z.boolean(),
    options: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  })
  .strict()
  .transform((field) => ({
    id: field.id,
    name: field.name,
    type: field.type,
    required: field.required,
    options: field.options ?? null,
  }));

const automationTargetLinkSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    multiple_targets: z.boolean(),
    multiple_sources: z.boolean(),
  })
  .strict()
  .transform((link) => ({
    id: link.id,
    name: link.name,
    multipleTargets: link.multiple_targets,
    multipleSources: link.multiple_sources,
  }));

const automationTargetModuleSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    // A1: the targets response now offers other departments' modules for the
    // create-record action. Both fields stay optional so a response that omits
    // them is still read, and absence means the automation's own department.
    department_id: uuidSchema.optional(),
    department_name: z.string().optional(),
    fields: z.array(automationTargetFieldSchema),
    links_to_this: z.array(automationTargetLinkSchema),
  })
  .strict()
  .transform(
    ({ id, name, fields, links_to_this, department_id, department_name }) => ({
      id,
      name,
      ...(department_id ? { departmentId: department_id } : {}),
      ...(department_name ? { departmentName: department_name } : {}),
      fields,
      linksToThis: links_to_this,
    }),
  );

const automationTargetNamedSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
  })
  .strict();

const automationTargetBoardSchema = z
  .object({
    id: uuidSchema,
    stages: z.array(automationTargetNamedSchema),
  })
  .strict();

const automationTargetsResponseSchema = z
  .object({
    modules: z.array(automationTargetModuleSchema),
    channels: z.array(automationTargetNamedSchema),
    board: automationTargetBoardSchema.nullable().optional(),
    groups: z.array(automationTargetNamedSchema),
    people: z.array(automationTargetNamedSchema),
    time_zone: z.string().nullable().optional(),
  })
  .strict()
  .transform((targets) => ({
    modules: targets.modules,
    channels: targets.channels,
    board: targets.board ?? null,
    groups: targets.groups,
    people: targets.people,
    ...(targets.time_zone ? { timeZone: targets.time_zone } : {}),
  }));

export type AutomationTargetField = z.output<
  typeof automationTargetFieldSchema
>;
export type AutomationTargetLink = z.output<typeof automationTargetLinkSchema>;
export type AutomationTargetModule = z.output<
  typeof automationTargetModuleSchema
>;
export type AutomationTargetNamed = z.output<
  typeof automationTargetNamedSchema
>;
export type AutomationTargetBoard = z.output<
  typeof automationTargetBoardSchema
>;
export type AutomationTargets = z.output<
  typeof automationTargetsResponseSchema
>;

const actionInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("set_field"),
      fieldId: uuidSchema,
      value: actionValueSpecSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("create_record"),
      moduleId: uuidSchema,
      linkFieldId: uuidSchema.nullable().optional(),
      values: z
        .array(
          z
            .object({
              fieldId: uuidSchema,
              value: actionValueSpecSchema,
            })
            .strict(),
        )
        .max(200)
        .default([]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("notify"),
      userIds: z.array(uuidSchema).max(200).default([]),
      groupIds: z.array(uuidSchema).max(200).default([]),
      userFieldIds: z.array(uuidSchema).max(200).default([]),
      message: z.string().trim().min(1).max(300),
    })
    .strict()
    .superRefine((action, context) => {
      if (
        action.userIds.length === 0 &&
        action.groupIds.length === 0 &&
        action.userFieldIds.length === 0
      ) {
        context.addIssue({
          code: "custom",
          message: "At least one recipient source is required",
        });
      }
    }),
  z
    .object({
      kind: z.literal("post"),
      conversationId: uuidSchema,
      message: z.string().trim().min(1).max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("board_card"),
      title: z.string().trim().min(1).max(200),
      description: z.string().trim().max(5000).nullable().optional(),
      stageId: uuidSchema.nullable().optional(),
    })
    .strict(),
]);

const createAutomationInputSchema = z
  .object({
    moduleId: uuidSchema,
    name: z.string().trim().min(1).max(120),
    whenKind: whenKindSchema,
    whenFieldId: uuidSchema.nullable().optional(),
    whenCondition: fieldConditionSchema.nullable().optional(),
    whenOffsetDays: z.number().int().min(-365).max(365).nullable().optional(),
    schedule: scheduleSpecInputSchema.nullable().optional(),
    match: automationMatchSchema.default("all"),
    conditions: z.array(automationConditionInputSchema).max(10).default([]),
    actions: z.array(actionInputSchema).min(1).max(10),
  })
  .strict();

const updateAutomationInputSchema = z
  .object({
    automationId: uuidSchema,
    updatedAt: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    whenKind: whenKindSchema.optional(),
    whenFieldId: uuidSchema.nullable().optional(),
    whenCondition: fieldConditionSchema.nullable().optional(),
    whenOffsetDays: z.number().int().min(-365).max(365).nullable().optional(),
    schedule: scheduleSpecInputSchema.nullable().optional(),
    match: automationMatchSchema.optional(),
    conditions: z.array(automationConditionInputSchema).max(10).optional(),
    actions: z.array(actionInputSchema).min(1).max(10).optional(),
    position: z.number().int().min(0).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.name === undefined &&
      input.enabled === undefined &&
      input.whenKind === undefined &&
      input.whenFieldId === undefined &&
      input.whenCondition === undefined &&
      input.whenOffsetDays === undefined &&
      input.schedule === undefined &&
      input.match === undefined &&
      input.conditions === undefined &&
      input.actions === undefined &&
      input.position === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "At least one automation change is required",
      });
    }
  });

export type CreateModuleAutomationInput = z.input<
  typeof createAutomationInputSchema
>;
export type UpdateModuleAutomationInput = z.input<
  typeof updateAutomationInputSchema
>;

const automationTrialDefinitionSchema = createAutomationInputSchema.omit({
  moduleId: true,
});

export type AutomationTrialDraft = z.input<
  typeof automationTrialDefinitionSchema
>;

const automationTrialInputSchema = z
  .object({
    moduleId: uuidSchema,
    recordId: uuidSchema.nullable().optional(),
    automation: automationTrialDefinitionSchema,
  })
  .strict();

export type TryModuleAutomationInput = z.input<
  typeof automationTrialInputSchema
>;

const trialConditionResultSchema = z
  .object({
    index: z.number().int().min(0),
    met: z.boolean(),
    left_value: jsonValueSchema.optional(),
    reason: z.literal("no_person").nullable().optional(),
  })
  .passthrough()
  .transform(({ index, met, left_value, reason }) => ({
    index,
    met,
    leftValue: left_value ?? null,
    ...(reason !== undefined ? { reason } : {}),
  }));

const trialSetFieldActionSchema = z
  .object({
    index: z.number().int().min(0),
    kind: z.literal("set_field"),
    field_id: uuidSchema,
    from: jsonValueSchema.optional(),
    to: jsonValueSchema.optional(),
    outcome: z.string().optional(),
    reason: z.string().optional(),
  })
  .passthrough()
  .transform(({ index, kind, field_id, from, to, outcome, reason }) => ({
    index,
    kind,
    fieldId: field_id,
    from: from ?? null,
    to: to ?? null,
    ...(outcome !== undefined ? { outcome } : {}),
    ...(reason !== undefined ? { reason } : {}),
  }));

const trialCreateRecordActionSchema = z
  .object({
    index: z.number().int().min(0),
    kind: z.literal("create_record"),
    module_id: uuidSchema,
    link_field_id: uuidSchema.nullable().optional(),
    values: z.record(z.string(), jsonValueSchema).default({}),
    outcome: z.string().optional(),
  })
  .passthrough()
  .transform(({ index, kind, module_id, link_field_id, values, outcome }) => ({
    index,
    kind,
    moduleId: module_id,
    linkFieldId: link_field_id ?? null,
    values,
    ...(outcome !== undefined ? { outcome } : {}),
  }));

const trialNotifyRecipientSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
  })
  .passthrough();

const trialNotifyActionSchema = z
  .object({
    index: z.number().int().min(0),
    kind: z.literal("notify"),
    recipient_count: z.number().int().min(0),
    recipients: z.array(trialNotifyRecipientSchema).default([]),
    message: z.string(),
    outcome: z.string().optional(),
  })
  .passthrough()
  .transform(
    ({ index, kind, recipient_count, recipients, message, outcome }) => ({
      index,
      kind,
      recipientCount: recipient_count,
      recipients,
      message,
      ...(outcome !== undefined ? { outcome } : {}),
    }),
  );

const trialPostActionSchema = z
  .object({
    index: z.number().int().min(0),
    kind: z.literal("post"),
    channel_name: z.string(),
    message: z.string(),
    outcome: z.string().optional(),
  })
  .passthrough()
  .transform(({ index, kind, channel_name, message, outcome }) => ({
    index,
    kind,
    channelName: channel_name,
    message,
    ...(outcome !== undefined ? { outcome } : {}),
  }));

const trialBoardCardActionSchema = z
  .object({
    index: z.number().int().min(0),
    kind: z.literal("board_card"),
    stage_name: z.string().nullable().optional(),
    title: z.string(),
    description: z.string().nullable().optional(),
    outcome: z.string().optional(),
  })
  .passthrough()
  .transform(({ index, kind, stage_name, title, description, outcome }) => ({
    index,
    kind,
    stageName: stage_name ?? null,
    title,
    description: description ?? null,
    ...(outcome !== undefined ? { outcome } : {}),
  }));

const trialPlannedActionSchema = z.discriminatedUnion("kind", [
  trialSetFieldActionSchema,
  trialCreateRecordActionSchema,
  trialNotifyActionSchema,
  trialPostActionSchema,
  trialBoardCardActionSchema,
]);

const trialRefusalSchema = z
  .object({
    index: z.number().int().min(0),
    code: z.string(),
    message: z.string(),
  })
  .passthrough();

export const trialDateStatusSchema = z.enum(["waiting", "due", "ran"]);
export type TrialDateStatus = z.output<typeof trialDateStatusSchema>;

const trialDateInfoSchema = z
  .object({
    field_id: uuidSchema,
    value: z.string().nullable().optional(),
    target: z.string().nullable().optional(),
    status: trialDateStatusSchema.nullable().optional(),
  })
  .passthrough()
  .transform(({ field_id, value, target, status }) => ({
    fieldId: field_id,
    value: value ?? null,
    target: target ?? null,
    status: status ?? null,
  }));

export type AutomationTrialDateInfo = z.output<typeof trialDateInfoSchema>;

const automationTrialResponseSchema = z
  .object({
    when: z.string().default("not_evaluated"),
    conditions_met: z.boolean(),
    conditions: z.array(trialConditionResultSchema).default([]),
    actions: z.array(trialPlannedActionSchema).default([]),
    refusals: z.array(trialRefusalSchema).default([]),
    who_as: z.string().nullable().optional(),
    date: trialDateInfoSchema.nullable().optional(),
    next_runs: z.array(timestampSchema).nullable().optional(),
    guards_note: z.string().default("Guards run when the rule runs."),
  })
  .passthrough()
  .transform((res) => ({
    when: res.when,
    conditionsMet: res.conditions_met,
    conditions: res.conditions,
    actions: res.actions,
    refusals: res.refusals,
    ...(res.who_as != null ? { whoAs: res.who_as } : {}),
    ...(res.date !== undefined ? { date: res.date } : {}),
    ...(res.next_runs !== undefined ? { nextRuns: res.next_runs } : {}),
    guardsNote: res.guards_note,
  }));

export type AutomationTrialConditionResult = z.output<
  typeof trialConditionResultSchema
>;
export type AutomationTrialPlannedAction = z.output<
  typeof trialPlannedActionSchema
>;
export type AutomationTrialRefusal = z.output<typeof trialRefusalSchema>;
export type AutomationTrialResult = z.output<
  typeof automationTrialResponseSchema
>;

export type ListModuleAutomationsOptions = {
  limit?: number;
  offset?: number;
  sortBy?: "position" | "name";
  sortOrder?: "asc" | "desc";
  search?: string;
  deleted?: "exclude" | "include" | "only";
  signal?: AbortSignal;
};

export type ListDepartmentAutomationsOptions = {
  limit?: number;
  offset?: number;
  sortBy?: "name" | "module";
  sortOrder?: "asc" | "desc";
  search?: string;
  deleted?: "exclude" | "include" | "only";
  signal?: AbortSignal;
};

export type ListAutomationRunsOptions = {
  limit?: number;
  offset?: number;
  sortOrder?: "asc" | "desc";
  state?: AutomationRunState;
  signal?: AbortSignal;
};

function serializeCondition(
  cond: z.output<typeof automationConditionInputSchema>,
) {
  if ("who" in cond) {
    return "groupId" in cond
      ? { who: cond.who, group_id: cond.groupId }
      : { who: cond.who, field_id: cond.fieldId };
  }
  return cond;
}

function serializeAction(action: z.output<typeof actionInputSchema>) {
  switch (action.kind) {
    case "set_field":
      return {
        kind: "set_field",
        field_id: action.fieldId,
        value: action.value,
      };
    case "create_record":
      return {
        kind: "create_record",
        module_id: action.moduleId,
        link_field_id: action.linkFieldId ?? null,
        values: action.values.map((entry) => ({
          field_id: entry.fieldId,
          value: entry.value,
        })),
      };
    case "notify":
      return {
        kind: "notify",
        user_ids: action.userIds,
        group_ids: action.groupIds,
        user_field_ids: action.userFieldIds,
        message: action.message,
      };
    case "post":
      return {
        kind: "post",
        conversation_id: action.conversationId,
        message: action.message,
      };
    case "board_card":
      return {
        kind: "board_card",
        title: action.title,
        description: action.description ?? null,
        stage_id: action.stageId ?? null,
      };
  }
}

const listModuleOptionsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).default(0),
    sortBy: z.enum(["position", "name"]).optional(),
    sortOrder: z.enum(["asc", "desc"]).default("asc"),
    search: z.string().trim().max(100).optional(),
    deleted: z.enum(["exclude", "include", "only"]).default("exclude"),
  })
  .strict();

const listDepartmentOptionsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).default(0),
    sortBy: z.enum(["name", "module"]).optional(),
    sortOrder: z.enum(["asc", "desc"]).default("asc"),
    search: z.string().trim().max(100).optional(),
    deleted: z.enum(["exclude", "include", "only"]).default("exclude"),
  })
  .strict();

const listRunsOptionsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).default(0),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
    state: automationRunStateSchema.optional(),
  })
  .strict();

function moduleAutomationsPath(moduleId: string): string {
  return `/modules/${encodeURIComponent(uuidSchema.parse(moduleId))}/automations`;
}

function automationItemPath(automationId: string): string {
  return `/automations/${encodeURIComponent(uuidSchema.parse(automationId))}`;
}

/** Lists automations on a module (paged; requires department manage). */
export async function listModuleAutomations(
  moduleId: string,
  options: ListModuleAutomationsOptions = {},
): Promise<OpenViewPage<ModuleAutomation>> {
  const validModuleId = uuidSchema.parse(moduleId);
  const { signal, ...rawOptions } = options;
  const parsed = listModuleOptionsSchema.parse(rawOptions);
  const query = new URLSearchParams({
    limit: String(parsed.limit),
    offset: String(parsed.offset),
    sort_order: parsed.sortOrder,
    deleted: parsed.deleted,
  });
  if (parsed.sortBy) query.set("sort_by", parsed.sortBy);
  if (parsed.search) query.set("search", parsed.search);

  const page = await apiFetch(
    `${moduleAutomationsPath(validModuleId)}?${query}`,
    listResponseSchema(automationResponseSchema),
    { cache: "no-store", signal },
  );
  if (page.items.some((item) => item.moduleId !== validModuleId)) {
    throw apiContractError(page);
  }
  return page;
}

/** Reads one module automation (requires department manage). */
export async function getModuleAutomation(
  automationId: string,
  signal?: AbortSignal,
): Promise<ModuleAutomation> {
  const validId = uuidSchema.parse(automationId);
  const rule = await apiFetch(
    automationItemPath(validId),
    automationResponseSchema,
    { cache: "no-store", signal },
  );
  if (rule.id !== validId) {
    throw apiContractError(rule);
  }
  return rule;
}

function serializeSchedule(schedule: z.output<typeof scheduleSpecInputSchema>) {
  if (schedule.cadence === "daily") {
    return { cadence: "daily" as const, time: schedule.time };
  }
  if (schedule.cadence === "weekly") {
    return {
      cadence: "weekly" as const,
      time: schedule.time,
      weekday: schedule.weekday ?? null,
    };
  }
  return {
    cadence: "monthly" as const,
    time: schedule.time,
    month_days: schedule.monthDays ?? null,
  };
}

/** Creates an automation on a module (always starts off, D12). */
export async function createModuleAutomation(
  input: CreateModuleAutomationInput,
): Promise<ModuleAutomation> {
  const parsed = createAutomationInputSchema.parse(input);
  const created = await apiFetch(
    moduleAutomationsPath(parsed.moduleId),
    automationResponseSchema,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        name: parsed.name,
        when_kind: parsed.whenKind,
        when_field_id: parsed.whenFieldId ?? null,
        when_condition: parsed.whenCondition ?? null,
        when_offset_days: parsed.whenOffsetDays ?? null,
        schedule: parsed.schedule ? serializeSchedule(parsed.schedule) : null,
        match: parsed.match,
        conditions: parsed.conditions.map(serializeCondition),
        actions: parsed.actions.map(serializeAction),
      }),
    },
  );
  if (created.moduleId !== parsed.moduleId || created.enabled) {
    throw apiContractError(created);
  }
  return created;
}

/** Updates an automation or toggles `enabled` (`If-Match` required). */
export async function updateModuleAutomation(
  input: UpdateModuleAutomationInput,
): Promise<ModuleAutomation> {
  const parsed = updateAutomationInputSchema.parse(input);
  const body: Record<string, unknown> = {};
  if (parsed.name !== undefined) body.name = parsed.name;
  if (parsed.enabled !== undefined) body.enabled = parsed.enabled;
  if (parsed.whenKind !== undefined) body.when_kind = parsed.whenKind;
  if (parsed.whenFieldId !== undefined) {
    body.when_field_id = parsed.whenFieldId;
  }
  if (parsed.whenCondition !== undefined) {
    body.when_condition = parsed.whenCondition;
  }
  if (parsed.whenOffsetDays !== undefined) {
    body.when_offset_days = parsed.whenOffsetDays;
  }
  if (parsed.schedule !== undefined) {
    body.schedule = parsed.schedule ? serializeSchedule(parsed.schedule) : null;
  }
  if (parsed.match !== undefined) body.match = parsed.match;
  if (parsed.conditions !== undefined) {
    body.conditions = parsed.conditions.map(serializeCondition);
  }
  if (parsed.actions !== undefined) {
    body.actions = parsed.actions.map(serializeAction);
  }
  if (parsed.position !== undefined) body.position = parsed.position;

  const updated = await apiFetch(
    automationItemPath(parsed.automationId),
    automationResponseSchema,
    {
      method: "PATCH",
      cache: "no-store",
      headers: { "If-Match": parsed.updatedAt },
      body: JSON.stringify(body),
    },
  );
  if (updated.id !== parsed.automationId) {
    throw apiContractError(updated);
  }
  return updated;
}

/** Soft-closes an automation and compacts remaining module rule positions. */
export async function deleteModuleAutomation(
  automationId: string,
): Promise<void> {
  await apiFetch(automationItemPath(automationId), z.null(), {
    method: "DELETE",
    cache: "no-store",
  });
}

/** Lists runs of one automation newest first (paged; requires department manage). */
export async function listAutomationRuns(
  automationId: string,
  options: ListAutomationRunsOptions = {},
): Promise<OpenViewPage<AutomationRun>> {
  const validId = uuidSchema.parse(automationId);
  const { signal, ...rawOptions } = options;
  const parsed = listRunsOptionsSchema.parse(rawOptions);
  const query = new URLSearchParams({
    limit: String(parsed.limit),
    offset: String(parsed.offset),
    sort_order: parsed.sortOrder,
  });
  if (parsed.state) query.set("state", parsed.state);

  return apiFetch(
    `/automations/${encodeURIComponent(validId)}/runs?${query}`,
    listResponseSchema(automationRunSchema),
    { cache: "no-store", signal },
  );
}

/** Lists automations across all modules of a department (D3, AC-E12). */
export async function listDepartmentAutomations(
  departmentId: string,
  options: ListDepartmentAutomationsOptions = {},
): Promise<OpenViewPage<ModuleAutomation>> {
  const validDeptId = uuidSchema.parse(departmentId);
  const { signal, ...rawOptions } = options;
  const parsed = listDepartmentOptionsSchema.parse(rawOptions);
  const query = new URLSearchParams({
    limit: String(parsed.limit),
    offset: String(parsed.offset),
    sort_order: parsed.sortOrder,
    deleted: parsed.deleted,
  });
  if (parsed.sortBy) query.set("sort_by", parsed.sortBy);
  if (parsed.search) query.set("search", parsed.search);

  return apiFetch(
    `/departments/${encodeURIComponent(validDeptId)}/automations?${query}`,
    listResponseSchema(automationResponseSchema),
    { cache: "no-store", signal },
  );
}

/** Lists available target modules, channels, Board stages, groups, and people for a module. */
export async function listAutomationTargets(
  moduleId: string,
  signal?: AbortSignal,
): Promise<AutomationTargets> {
  const validModuleId = uuidSchema.parse(moduleId);
  return apiFetch(
    `/modules/${encodeURIComponent(validModuleId)}/automation-targets`,
    automationTargetsResponseSchema,
    { cache: "no-store", signal },
  );
}

/** Previews what an unsaved rule draft would do on one record without writing (spec 5, AC-12). */
export async function tryModuleAutomation(
  input: TryModuleAutomationInput,
  signal?: AbortSignal,
): Promise<AutomationTrialResult> {
  const parsed = automationTrialInputSchema.parse(input);
  return apiFetch(
    `/modules/${encodeURIComponent(parsed.moduleId)}/automation-trials`,
    automationTrialResponseSchema,
    {
      method: "POST",
      cache: "no-store",
      signal,
      body: JSON.stringify({
        record_id: parsed.recordId ?? null,
        automation: {
          name: parsed.automation.name,
          when_kind: parsed.automation.whenKind,
          when_field_id: parsed.automation.whenFieldId ?? null,
          when_condition: parsed.automation.whenCondition ?? null,
          when_offset_days: parsed.automation.whenOffsetDays ?? null,
          schedule: parsed.automation.schedule
            ? serializeSchedule(parsed.automation.schedule)
            : null,
          match: parsed.automation.match,
          conditions: parsed.automation.conditions.map(serializeCondition),
          actions: parsed.automation.actions.map(serializeAction),
        },
      }),
    },
  );
}

/** Whether the trial endpoint is not mounted on the server yet (404). */
export function isAutomationTrialUnavailableError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export type AutomationInvalidReason =
  | "target_not_writable"
  | "outside_department"
  | "field_unavailable"
  | "link_not_to_this_module"
  | "recipient_not_reader"
  | "group_not_manageable"
  | "template_invalid"
  | "expression_invalid"
  | "who_not_allowed_in_when"
  | "not_a_date"
  | "offset_out_of_range"
  | "schedule_invalid"
  | "needs_record"
  | "when_time_based"
  | "record_required"
  | "limit_reached"
  | (string & {});

export type ModuleAutomationInvalidDetail = {
  code: "automation_invalid";
  message: string;
  path: string;
  reason: AutomationInvalidReason;
};

const automationConflictSchema = z
  .object({
    code: z.enum([
      "name_conflict",
      "limit_reached",
      "automation_needs_repair",
      "poster_cannot_post",
      "approval_required",
    ]),
    message: z.string(),
  })
  .passthrough();

const automationInvalidSchema = z
  .object({
    code: z.literal("automation_invalid"),
    message: z.string(),
    path: z.string().default(""),
    reason: z.string().min(1).default("expression_invalid"),
  })
  .passthrough();

export type ModuleAutomationRefusal =
  | { kind: "edition_required"; message: string }
  | { kind: "stale_automation"; status: 412; message: string }
  | { kind: "missing_precondition"; status: 428; message: string }
  | {
      kind:
        | "name_conflict"
        | "limit_reached"
        | "automation_needs_repair"
        | "poster_cannot_post"
        | "approval_required";
      code:
        | "name_conflict"
        | "limit_reached"
        | "automation_needs_repair"
        | "poster_cannot_post"
        | "approval_required";
      message: string;
    }
  | ({ kind: "automation_invalid" } & ModuleAutomationInvalidDetail);

/** Classifies refusals from the module automation management routes (spec 6). */
export function getModuleAutomationRefusal(
  error: unknown,
): ModuleAutomationRefusal | null {
  if (!(error instanceof ApiError)) return null;
  if (isEditionRefusal(error)) {
    return { kind: "edition_required", message: error.message };
  }
  if (error.status === 412) {
    return { kind: "stale_automation", status: 412, message: error.message };
  }
  if (error.status === 428) {
    return {
      kind: "missing_precondition",
      status: 428,
      message: error.message,
    };
  }
  if (error.status === 409) {
    const conflict = automationConflictSchema.safeParse(error.details);
    if (conflict.success) {
      return {
        kind: conflict.data.code,
        code: conflict.data.code,
        message: conflict.data.message,
      };
    }
  }
  if (error.status === 422) {
    const invalid = automationInvalidSchema.safeParse(error.details);
    if (invalid.success) {
      return {
        kind: "automation_invalid",
        code: "automation_invalid",
        message: invalid.data.message,
        path: invalid.data.path,
        reason: invalid.data.reason,
      };
    }
  }
  return null;
}
