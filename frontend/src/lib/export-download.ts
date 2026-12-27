import { z } from "zod";
import {
  ApiError,
  apiContractError,
  apiRequest,
  keepRequestId,
} from "@/lib/api";
import { isAdmissionRefusalCode } from "@/lib/api-errors";
import { requestSessionRecheck } from "@/lib/auth-api";

type ExportFormat = "csv" | "xlsx" | "json";

const contentTypes: Record<ExportFormat, RegExp> = {
  csv: /^text\/csv(?:;\s*charset=utf-8)?$/,
  xlsx: /^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet$/,
  json: /^application\/json(?:;\s*charset=utf-8)?$/,
};

// The server's file cap for records and sheets (docs/specs/sheets.md D9.1).
const MAX_EXPORT_BYTES = 8 * 1024 * 1024;

const refusalSchema = z.object({
  detail: z.union([z.string(), z.object({ code: z.string() })]),
});

/**
 * Asks for a private export and returns it only as a safe attachment: the
 * asked type, a plain filename with its ending, not cacheable, not sniffable,
 * and within the size cap. A refusal keeps its status, code and reference,
 * never the server's words; one that asks for a second step or another
 * network checks the session again.
 */
export async function fetchVerifiedExport(
  path: string,
  body: unknown,
  format: ExportFormat,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  const response = await apiRequest(path, {
    method: "POST",
    signal,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const parsed = refusalSchema.safeParse(
      await response.json().catch(() => null),
    );
    const code =
      parsed.success && typeof parsed.data.detail !== "string"
        ? parsed.data.detail.code
        : undefined;
    if (isAdmissionRefusalCode(code))
      queueMicrotask(() => {
        if (!signal?.aborted) requestSessionRecheck();
      });
    throw keepRequestId(
      new ApiError(
        response.status,
        "Export could not be downloaded.",
        undefined,
        code,
      ),
      response,
    );
  }
  const type = response.headers.get("Content-Type")?.trim().toLowerCase();
  const filename = response.headers
    .get("Content-Disposition")
    ?.match(/^attachment; filename="([A-Za-z0-9][A-Za-z0-9_.-]{0,179})"$/)?.[1];
  if (
    response.status !== 200 ||
    !type ||
    !contentTypes[format].test(type) ||
    !filename ||
    filename.includes("..") ||
    !filename.endsWith(`.${format}`) ||
    !response.headers
      .get("Cache-Control")
      ?.toLowerCase()
      .split(",")
      .some((part) => part.trim() === "no-store") ||
    response.headers.get("X-Content-Type-Options")?.trim().toLowerCase() !==
      "nosniff"
  )
    throw apiContractError(response);
  const blob = await response.blob();
  if (blob.size > MAX_EXPORT_BYTES) throw apiContractError(response);
  return { blob, filename };
}
