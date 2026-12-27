import { z } from "zod";
import { apiRequest } from "@/lib/api";
import { readVerifiedExport } from "@/lib/export-download";
import { trackOpenViewRead } from "./openview-access";
import type { OpenViewQueryDefinition } from "./views-api";
import { serializeOpenViewQueryDefinition } from "./views-serialization";

type ExportSource = {
  moduleId: string;
  viewId: string | null;
  definition: OpenViewQueryDefinition;
  includeRecordId: boolean;
};
export type RecordsExportOptions = ExportSource &
  (
    | { format: "csv" }
    | {
        format: "xlsx";
        title: string | null;
        includeDetails: boolean;
        accent: "theme" | "gray" | "none";
        banded: boolean;
        totals: boolean;
      }
  );

/** Private, complete query output. The whole binary read owns a refusal outcome. */
export function exportOpenViewRecords(
  options: RecordsExportOptions,
  signal: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  return trackOpenViewRead(async () => {
    const body = {
      module_id: z.uuid().parse(options.moduleId),
      view_id: z.uuid().nullable().parse(options.viewId),
      definition: serializeOpenViewQueryDefinition(options.definition),
      format: options.format,
      include_record_id: options.includeRecordId,
      ...(options.format === "xlsx"
        ? {
            title: options.title,
            include_details: options.includeDetails,
            accent: options.accent,
            banded: options.banded,
            totals: options.totals,
          }
        : {}),
    };
    const response = await apiRequest("/records/export", {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return readVerifiedExport(response, options.format, signal);
  });
}
