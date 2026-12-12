"use client";

import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { listAutomationApprovals } from "./automation-approvals-api";
import {
  listDepartmentLinks,
  listDepartmentModules,
} from "./calculated-links-api";
import { listModuleGuards } from "./guards-api";
import { openViewKeys } from "./openview-queries";

// Automations cached reads (links, department modules, and module guards)
// live apart from openview-queries.ts, which the shell's sidebar prefetch
// imports, so their Zod contracts stay in the OpenView route chunk.

export const relationshipFieldsAllOptions = () =>
  queryOptions({
    queryKey: openViewKeys.relationshipFieldsAll(),
    queryFn: ({ signal }) => listDepartmentLinks(signal),
  });

export const departmentModulesOptions = (
  departmentId: string,
  enabled = true,
) =>
  queryOptions({
    queryKey: openViewKeys.departmentModules(departmentId),
    queryFn: ({ signal }) => listDepartmentModules(departmentId, signal),
    enabled: Boolean(departmentId) && enabled,
  });

export const moduleGuardsOptions = (moduleId: string, enabled = true) =>
  queryOptions({
    queryKey: openViewKeys.moduleGuards(moduleId),
    queryFn: ({ signal }) => listModuleGuards(moduleId, signal),
    enabled: Boolean(moduleId) && enabled,
  });

export const departmentApprovalsOptions = (
  departmentId: string,
  enabled = true,
) =>
  queryOptions({
    queryKey: openViewKeys.departmentApprovals(departmentId),
    queryFn: ({ signal }) => listAutomationApprovals(departmentId, signal),
    enabled: Boolean(departmentId) && enabled,
  });

/**
 * Refreshes a department's approval list after an approve or withdraw, and the
 * automation rows whose `approvals` (and, on a withdraw, `enabled`) changed.
 */
export async function invalidateAutomationApprovalQueries(
  client: QueryClient,
  departmentId: string,
): Promise<void> {
  await Promise.all([
    client.invalidateQueries({
      queryKey: openViewKeys.departmentApprovals(departmentId),
    }),
    client.invalidateQueries({ queryKey: openViewKeys.rulesAll }),
    client.invalidateQueries({ queryKey: openViewKeys.departmentRulesAll }),
  ]);
}
