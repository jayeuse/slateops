import type {
  AutomationApprovalAction,
  AutomationApprovalActionValue,
  AutomationApprovalState,
} from "../adapters/automation-approvals-api";

// Plain words for cross-department approvals (docs/specs/automations-approval.md
// A9, AP-11). The target manager reads what the automation would create there,
// never the automation's other parts.

/** The row text beside Off while a department has not approved (A6, AP-1). */
export function waitingApprovalSentence(departmentName: string): string {
  const name = departmentName.trim();
  return `Waiting for ${name || "department"} approval`;
}

const APPROVAL_STATE_BADGES: Record<
  AutomationApprovalState,
  { label: string; variant: "warning" | "success" }
> = {
  waiting: { label: "Waiting", variant: "warning" },
  approved: { label: "Approved", variant: "success" },
};

/** The state wording and badge tone of one approval item. */
export function approvalStateBadge(state: AutomationApprovalState): {
  label: string;
  variant: "warning" | "success";
} {
  return APPROVAL_STATE_BADGES[state];
}

/** One reviewed literal value as plain text; an empty value stays visible. */
export function approvalValueText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "empty";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

/** One copied value: a fixed value, a value from a source field, or an expression. */
export function approvalValueLine(
  entry: AutomationApprovalActionValue,
): string {
  const spec = entry.value;
  if ("literal" in spec)
    return `${entry.fieldName} = ${approvalValueText(spec.literal)}`;
  if ("expression" in spec && typeof spec.expression === "string")
    return `${entry.fieldName} = ${spec.expression}`;
  if ("copy" in spec)
    return entry.sourceFieldName
      ? `${entry.fieldName} from ${entry.sourceFieldName}`
      : entry.fieldName;
  return entry.fieldName;
}

/**
 * The A9 summary of one cross-department action: where the record goes and the
 * values it copies. Nothing about When, If or the automation's other actions.
 */
export function approvalActionLines(
  action: AutomationApprovalAction,
): string[] {
  const target = `Create a record in ${action.moduleName}${
    action.linkFieldName ? `, linked by ${action.linkFieldName}` : ""
  }`;
  if (action.values.length === 0) return [target];
  return [target, `Fields: ${action.values.map(approvalValueLine).join(", ")}`];
}

/** Whether a target module belongs to another department (A1). */
export function isOtherDepartmentModule(
  module: { departmentId?: string },
  departmentId: string | undefined,
): boolean {
  return Boolean(
    module.departmentId && departmentId && module.departmentId !== departmentId,
  );
}
