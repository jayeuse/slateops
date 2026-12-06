"use client";

import { queryOptions } from "@tanstack/react-query";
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
