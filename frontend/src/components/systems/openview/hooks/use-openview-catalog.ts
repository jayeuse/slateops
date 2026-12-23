"use client";

import { useMemo } from "react";
import { useQuery, useQueries } from "@tanstack/react-query";
import {
  dataSourceOptions,
  departmentOptions,
  departmentsOptions,
  fieldOptions,
} from "../adapters/openview-queries";
import { uuidSchema } from "../adapters/views-schemas";
import type {
  OpenViewDataSource,
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
  OpenViewPresentation,
} from "../adapters/views-api";

const NO_FIELDS: OpenViewDataSourceField[] = [];

/** Only selected metadata missing from a loaded page uses a detail read. */
export function useOpenViewSource(
  sources: readonly OpenViewDataSource[],
  id: string | null | undefined,
) {
  const listed = sources.find((source) => source.id === id);
  const detail = useQuery(
    dataSourceOptions(
      id ?? "",
      Boolean(!listed && uuidSchema.safeParse(id).success),
    ),
  );
  return listed ?? (detail.isSuccess ? detail.data : undefined);
}

export function useOpenViewDepartmentNames(ids: readonly string[]) {
  const first = useQuery(departmentsOptions());
  const items = first.data?.items ?? [];
  const details = useQueries({
    queries: [...new Set(ids)]
      .filter((id) => !items.some((item) => item.id === id))
      .map((id) => departmentOptions(id, first.isSuccess)),
    combine: (results) =>
      results.flatMap((result) =>
        result.isSuccess && result.data ? [result.data] : [],
      ),
  });
  return new Map([...items, ...details].map((item) => [item.id, item.name]));
}

export function selectedFieldIds(
  draft:
    | {
        definition: OpenViewQueryDefinition;
        presentation: OpenViewPresentation;
      }
    | null
    | undefined,
): string[] {
  if (!draft) return [];
  const { definition, presentation } = draft;
  return [
    ...new Set(
      [
        ...definition.columns.map((item) => item.fieldId),
        ...definition.filters.map((item) => item.fieldId),
        ...definition.sort.map((item) => item.fieldId),
        ...definition.searchFields.map((item) => item.fieldId),
        ...presentation.columnFieldIds,
        ...presentation.pinnedFieldIds,
        presentation.primaryFieldId,
        presentation.secondaryFieldId,
        presentation.groupByFieldId,
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
}

/** Resolves selected labels; it never expands the catalog to every field. */
export function useOpenViewSelectedFields(
  moduleId: string | undefined,
  loaded: readonly OpenViewDataSourceField[] | undefined,
  ids: readonly string[],
) {
  const fields = loaded ?? NO_FIELDS;
  const detail = useQueries({
    queries: loaded
      ? [...new Set(ids)]
          .filter((id) => !fields.some((field) => field.id === id))
          .map((id) => fieldOptions(moduleId ?? "", id))
      : [],
    combine: (results) => ({
      fields: results.flatMap((result) =>
        result.isSuccess && result.data ? [result.data] : [],
      ),
      pending: results.some((result) => result.isPending || result.isFetching),
      error: results.find((result) => result.isError)?.error,
      retry: () => {
        for (const result of results) {
          if (result.isError) void result.refetch();
        }
      },
    }),
  });
  const items = useMemo(
    () => [...fields, ...detail.fields],
    [fields, detail.fields],
  );
  return {
    items,
    pending: detail.pending,
    error: detail.error,
    retry: detail.retry,
  };
}
