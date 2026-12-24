"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { queryOpenViewAggregates } from "../adapters/analytics-api";
import { openViewKeys } from "../adapters/openview-queries";
import type { OpenViewQueryDefinition } from "../adapters/views-api";

/** Choices counted; a choice field rarely has more. */
const COUNTED = 12;

type QuickFilterChoice = { id: string; label: string; count: number };

/** The counted choices of a choice filter menu, and the count of All. */
export type QuickFilterCounts = {
  choices: QuickFilterChoice[];
  total: number | null;
  /** The first counts read. */
  pending: boolean;
};

/**
 * Counts a choice field's options for its filter menu (OD14, N6), with the
 * count read Charts use. The counts leave out the filter's own condition, so
 * they stay put while choices are checked. Only called under `and` logic.
 */
export function useQuickFilterCounts({
  moduleId,
  fieldId,
  definition,
  refreshKey,
  enabled,
}: {
  moduleId: string;
  fieldId: string;
  /** The view's query without this filter's condition. */
  definition: OpenViewQueryDefinition;
  /** Changes when records change, so the counts read again. */
  refreshKey: number;
  enabled: boolean;
}): QuickFilterCounts {
  const counts = useQuery({
    queryKey: [
      ...openViewKeys.all,
      "quick-filter",
      moduleId,
      fieldId,
      definition,
      refreshKey,
    ],
    queryFn: () =>
      queryOpenViewAggregates({
        mode: "groups",
        moduleId,
        definition,
        aggregation: "count",
        dimension: { fieldId, expectedType: "select" },
        limit: COUNTED,
        offset: 0,
      }),
    enabled,
    placeholderData: keepPreviousData,
  });
  const items = enabled ? (counts.data?.items ?? []) : [];
  const pending = enabled && items.length === 0 && counts.isPending;
  return {
    choices: items.flatMap((item) =>
      item.key === null
        ? []
        : [{ id: item.key, label: item.label, count: item.recordCount }],
    ),
    total: pending
      ? null
      : counts.data?.pagination.hasMore
        ? null
        : items.reduce((sum, item) => sum + item.recordCount, 0),
    pending,
  };
}
