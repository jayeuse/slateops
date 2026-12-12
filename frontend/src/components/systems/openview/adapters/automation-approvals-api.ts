import { z } from "zod";

import { ApiError, apiContractError, apiFetch } from "@/lib/api";
import { uuidSchema } from "./views-schemas";

// Cross-department automation approvals (docs/specs/automations-approval.md,
// A1-A10). Every new approval shape lives in this file, so a correction after
// the backend's "Built API shapes" section is one edit. The three routes sit
// under the existing automations router and need department `manage` on the
// target department, never `records.read`, so they use `apiFetch` like the
// rule routes: a manage refusal must not trip the OpenView records.read latch.

const timestampSchema = z.iso.datetime({ offset: true });

const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const automationApprovalStateSchema = z.enum(["waiting", "approved"]);

export type AutomationApprovalState = z.output<
  typeof automationApprovalStateSchema
>;

/**
 * One department's verdict on an automation, listed on the automation itself
 * (`AutomationResponse.approvals`).
 */
export const automationApprovalSummarySchema = z
  .object({
    department_id: uuidSchema,
    department_name: z.string(),
    state: automationApprovalStateSchema,
  })
  .strict()
  .transform(({ department_id, department_name, state }) => ({
    departmentId: department_id,
    departmentName: department_name,
    state,
  }));

export type AutomationApprovalSummary = z.output<
  typeof automationApprovalSummarySchema
>;

const wireApprovalActionValueSchema = z
  .object({
    field_id: uuidSchema,
    field_name: z.string(),
    value: z.record(z.string(), z.unknown()),
    source_field_id: uuidSchema.nullable().optional(),
    source_field_name: z.string().nullable().optional(),
  })
  .passthrough()
  .transform(
    ({ field_id, field_name, value, source_field_id, source_field_name }) => ({
      fieldId: field_id,
      fieldName: field_name,
      value,
      sourceFieldId: source_field_id ?? null,
      sourceFieldName: source_field_name ?? null,
    }),
  );

const wireApprovalActionSchema = z
  .object({
    index: z.number().int().min(0),
    module_name: z.string().min(1),
    link_field_name: z.string().nullable().optional(),
    values: z.array(wireApprovalActionValueSchema).default([]),
  })
  .passthrough()
  .transform(({ index, module_name, link_field_name, values }) => ({
    index,
    moduleName: module_name,
    linkFieldName: link_field_name ?? null,
    values,
  }));

export type AutomationApprovalAction = z.output<
  typeof wireApprovalActionSchema
>;
export type AutomationApprovalActionValue = z.output<
  typeof wireApprovalActionValueSchema
>;

const wireApprovalItemSchema = z
  .object({
    automation_id: uuidSchema,
    automation_name: z.string().min(1),
    source_department_id: uuidSchema,
    source_department_name: z.string(),
    source_module_name: z.string(),
    state: automationApprovalStateSchema,
    fingerprint: fingerprintSchema,
    actions: z.array(wireApprovalActionSchema).default([]),
    approved_by_name: z.string().nullable().optional(),
    approved_at: timestampSchema.nullable().optional(),
  })
  .passthrough()
  .transform(
    ({
      automation_id,
      automation_name,
      source_department_id,
      source_department_name,
      source_module_name,
      state,
      fingerprint,
      actions,
      approved_by_name,
      approved_at,
    }) => ({
      automationId: automation_id,
      automationName: automation_name,
      sourceDepartmentId: source_department_id,
      sourceDepartmentName: source_department_name,
      sourceModuleName: source_module_name,
      state,
      fingerprint,
      actions,
      approvedByName: approved_by_name ?? null,
      approvedAt: approved_at ?? null,
    }),
  );

export type AutomationApprovalItem = z.output<typeof wireApprovalItemSchema>;

const approvalListSchema = z
  .object({ items: z.array(wireApprovalItemSchema) })
  .passthrough();

/** The target department's pending and approved automations (A9). */
export async function listAutomationApprovals(
  departmentId: string,
  signal?: AbortSignal,
): Promise<AutomationApprovalItem[]> {
  const validDepartmentId = uuidSchema.parse(departmentId);
  const page = await apiFetch(
    `/departments/${encodeURIComponent(validDepartmentId)}/automation-approvals`,
    approvalListSchema,
    { cache: "no-store", signal },
  );
  if (
    page.items.some((item) => item.sourceDepartmentId === validDepartmentId)
  ) {
    throw apiContractError(page);
  }
  return page.items;
}

/** Approves the fingerprint the manager reviewed (A8). */
export async function approveAutomationApproval(
  departmentId: string,
  automationId: string,
  fingerprint: string,
): Promise<AutomationApprovalItem> {
  const validDepartmentId = uuidSchema.parse(departmentId);
  const validAutomationId = uuidSchema.parse(automationId);
  const reviewed = fingerprintSchema.parse(fingerprint);
  const approved = await apiFetch(
    `/departments/${encodeURIComponent(validDepartmentId)}/automation-approvals/${encodeURIComponent(validAutomationId)}/approve`,
    wireApprovalItemSchema,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({ fingerprint: reviewed }),
    },
  );
  if (approved.automationId !== validAutomationId) {
    throw apiContractError(approved);
  }
  return approved;
}

/** Withdraws the approval and switches the automation off (A8). */
export async function withdrawAutomationApproval(
  departmentId: string,
  automationId: string,
): Promise<void> {
  const validDepartmentId = uuidSchema.parse(departmentId);
  const validAutomationId = uuidSchema.parse(automationId);
  await apiFetch(
    `/departments/${encodeURIComponent(validDepartmentId)}/automation-approvals/${encodeURIComponent(validAutomationId)}`,
    z.null(),
    { method: "DELETE", cache: "no-store" },
  );
}

export type AutomationApprovalRefusal =
  { kind: "stale"; message: string } | { kind: "missing"; message: string };

/** Classifies approve and withdraw refusals (A8, spec API table). */
export function getAutomationApprovalRefusal(
  error: unknown,
): AutomationApprovalRefusal | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 409 && error.code === "approval_stale")
    return { kind: "stale", message: error.message };
  if (error.status === 404) return { kind: "missing", message: error.message };
  return null;
}
