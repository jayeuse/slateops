"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { searchOpenViewLinkTargets } from "../adapters/records-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { buildSampleRows, type SampleRow } from "../domain/builder-sample";

const SAMPLE_FIELD_LIMIT = 12;
const SKIPPED = new Set(["relationship", "file", "calculated"]);

/**
 * The record a builder shows: the first record of the module the person can
 * read, or made-up values from the field types when there is none (or the read
 * fails; the builder must still work).
 */
export function useSampleRecord(
  moduleId: string,
  allFields: readonly OpenViewDataSourceField[],
  enabled = true,
): { rows: SampleRow[]; live: boolean } {
  const fields = useMemo(
    () =>
      allFields
        .filter((field) => !SKIPPED.has(field.type as string))
        .slice(0, SAMPLE_FIELD_LIMIT),
    [allFields],
  );
  const query = useQuery({
    queryKey: [
      "openview",
      "builder-sample",
      moduleId,
      fields.map((field) => field.id),
    ],
    enabled: enabled && fields.length > 0,
    retry: false,
    staleTime: 60_000,
    queryFn: () =>
      searchOpenViewLinkTargets({
        moduleId,
        limit: 1,
        definition: {
          version: 1,
          logic: "and",
          columns: fields.map((field) => ({
            fieldId: field.id,
            expectedType: field.type,
          })),
          filters: [],
          sort: [],
          deleted: "exclude",
          search: null,
          searchFields: [],
        },
      }),
  });
  const record = query.data?.items[0] ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const rows = useMemo(
    () => buildSampleRows(fields, record, today),
    [fields, record, today],
  );
  return { rows, live: record !== null };
}
