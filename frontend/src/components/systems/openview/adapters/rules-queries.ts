"use client";

import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { openViewKeys } from "./openview-queries";
import {
  listAutomationRuns,
  listAutomationTargets,
  listDepartmentAutomations,
  listModuleAutomations,
  type ListAutomationRunsOptions,
  type ListDepartmentAutomationsOptions,
  type ListModuleAutomationsOptions,
} from "./rules-api";

// Automation rule cached reads live apart from openview-queries.ts (which the
// shell's sidebar prefetch imports) so rule Zod schemas stay out of the
// Comms/shell bundle (automations-engine.md section 7.4 & 8).

export const moduleRulesOptions = (
  moduleId: string,
  options: Omit<ListModuleAutomationsOptions, "signal"> = {},
  enabled = true,
) =>
  queryOptions({
    queryKey: [
      ...openViewKeys.rules(moduleId),
      {
        limit: options.limit ?? 50,
        offset: options.offset ?? 0,
        sortBy: options.sortBy ?? "position",
        sortOrder: options.sortOrder ?? "asc",
        search: options.search ?? "",
        deleted: options.deleted ?? "exclude",
      },
    ] as const,
    queryFn: ({ signal }) =>
      listModuleAutomations(moduleId, {
        limit: options.limit ?? 50,
        offset: options.offset ?? 0,
        sortBy: options.sortBy ?? "position",
        sortOrder: options.sortOrder ?? "asc",
        search: options.search,
        deleted: options.deleted ?? "exclude",
        signal,
      }),
    enabled: Boolean(moduleId) && enabled,
  });

export const ruleRunsOptions = (
  automationId: string,
  options: Omit<ListAutomationRunsOptions, "signal"> = {},
  enabled = true,
) =>
  queryOptions({
    queryKey: [
      ...openViewKeys.ruleRuns(automationId),
      {
        limit: options.limit ?? 25,
        offset: options.offset ?? 0,
        sortOrder: options.sortOrder ?? "desc",
        state: options.state ?? null,
      },
    ] as const,
    queryFn: ({ signal }) =>
      listAutomationRuns(automationId, {
        limit: options.limit ?? 25,
        offset: options.offset ?? 0,
        sortOrder: options.sortOrder ?? "desc",
        state: options.state,
        signal,
      }),
    enabled: Boolean(automationId) && enabled,
  });

export const ruleTargetsOptions = (moduleId: string, enabled = true) =>
  queryOptions({
    queryKey: openViewKeys.ruleTargets(moduleId),
    queryFn: ({ signal }) => listAutomationTargets(moduleId, signal),
    enabled: Boolean(moduleId) && enabled,
  });

export const departmentRulesOptions = (
  departmentId: string,
  options: Omit<ListDepartmentAutomationsOptions, "signal"> = {},
  enabled = true,
) =>
  queryOptions({
    queryKey: [
      ...openViewKeys.departmentRules(departmentId),
      {
        limit: options.limit ?? 100,
        offset: options.offset ?? 0,
        sortBy: options.sortBy ?? "name",
        sortOrder: options.sortOrder ?? "asc",
        search: options.search ?? "",
        deleted: options.deleted ?? "exclude",
      },
    ] as const,
    queryFn: ({ signal }) =>
      listDepartmentAutomations(departmentId, {
        limit: options.limit ?? 100,
        offset: options.offset ?? 0,
        sortBy: options.sortBy ?? "name",
        sortOrder: options.sortOrder ?? "asc",
        search: options.search,
        deleted: options.deleted ?? "exclude",
        signal,
      }),
    enabled: Boolean(departmentId) && enabled,
  });

/** Invalidates rule list and department index queries after a rule mutation. */
export async function invalidateAutomationRuleQueries(
  client: QueryClient,
  input: { moduleId?: string; departmentId?: string; automationId?: string },
): Promise<void> {
  const tasks: Promise<void>[] = [
    client.invalidateQueries({
      queryKey: input.departmentId
        ? openViewKeys.departmentRules(input.departmentId)
        : openViewKeys.departmentRulesAll,
    }),
  ];
  if (input.moduleId) {
    tasks.push(
      client.invalidateQueries({
        queryKey: openViewKeys.rules(input.moduleId),
      }),
    );
  }
  if (input.automationId) {
    tasks.push(
      client.invalidateQueries({
        queryKey: openViewKeys.ruleRuns(input.automationId),
      }),
    );
  }
  await Promise.all(tasks);
}
