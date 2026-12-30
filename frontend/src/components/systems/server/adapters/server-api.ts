import { z } from "zod";

import { ApiError, apiContractError, apiFetch, apiRequest } from "@/lib/api";
import {
  hasMoreAgreesWithTotal,
  pageAnswers,
  pageHoldsRows,
} from "@/lib/list-pagination";
import { wirePaginationSchema } from "@/lib/list-pagination-schema";
import {
  diagnosticsFile,
  type DiagnosticsFile,
} from "@/components/systems/manage/adapters/system-diagnostics-api";
import {
  checkedHealthPeriods,
  healthPeriodsPageSchema,
  healthPeriodsQuery,
  type HealthPeriodsPage,
} from "@/components/systems/manage/adapters/system-health-periods-api";
import {
  systemStatusSchema,
  systemUsageSchema,
  type SystemStatus,
  type SystemUsage,
} from "@/components/systems/manage/adapters/system-status-api";

import type { ServerView } from "../server-view";

const uuidSchema = z.string().uuid();
const instantSchema = z.iso.datetime({ offset: true });
const nonNegativeInt = z.number().int().nonnegative();

export const serverErrorItemSchema = z
  .object({
    request_id: uuidSchema,
    occurred_at: instantSchema,
    status: z.number().int().min(500).max(599),
    method: z.string().min(1),
    route: z.string().min(1),
  })
  .strict();

export const serverErrorsPageSchema = z
  .object({
    items: z.array(serverErrorItemSchema),
    pagination: wirePaginationSchema,
  })
  .strict();

export type ServerErrorItem = z.output<typeof serverErrorItemSchema>;
export type ServerErrorsPage = z.output<typeof serverErrorsPageSchema>;

export const serverJobCountSchema = z
  .object({
    kind: z.string().min(1),
    state: z.string().min(1),
    count: nonNegativeInt,
  })
  .strict();

export const serverJobsResponseSchema = z
  .object({
    counts: z.array(serverJobCountSchema),
  })
  .strict();

export type ServerJobCount = z.output<typeof serverJobCountSchema>;
export type ServerJobsResponse = z.output<typeof serverJobsResponseSchema>;

export const serverNotificationKindSchema = z.enum([
  "backup-failed",
  "part-stopped",
  "new-release",
]);

export type ServerNotificationKind = z.output<
  typeof serverNotificationKindSchema
>;

export const serverNotificationSchema = z
  .object({
    id: uuidSchema,
    kind: serverNotificationKindSchema,
    status: z.enum(["read", "unread"]),
    scheduled_for: z.null(),
    created_at: instantSchema,
    read_at: instantSchema.nullable(),
    subject_type: z.string().min(1),
    subject_id: uuidSchema,
  })
  .strict();

export const serverNotificationsPageSchema = z
  .object({
    items: z.array(serverNotificationSchema),
    pagination: wirePaginationSchema,
  })
  .strict();

export type ServerNotification = z.output<typeof serverNotificationSchema>;
export type ServerNotificationsPage = z.output<
  typeof serverNotificationsPageSchema
>;

const unreadCountSchema = z.object({ unread_count: nonNegativeInt }).strict();
const readAllSchema = z.object({ updated_count: nonNegativeInt }).strict();

export function serverErrorReference(requestId: string): string {
  return requestId.slice(-8);
}

export function isJobsUnavailable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 503 &&
    error.code === "jobs_unavailable"
  );
}

const WAITING_JOB_STATES = new Set(["pending", "queued"]);

export function summarizeServerJobs(counts: readonly ServerJobCount[]) {
  let waitingCount = 0;
  let failedCount = 0;
  for (const row of counts) {
    if (WAITING_JOB_STATES.has(row.state)) waitingCount += row.count;
    else if (row.state === "failed") failedCount += row.count;
  }
  return {
    waitingCount,
    failedCount,
    noWaitingOrFailed: waitingCount === 0 && failedCount === 0,
  };
}

export function serverNotificationPresentation(kind: ServerNotificationKind): {
  title: string;
  href: `/server?view=${ServerView}`;
  actionLabel: string;
} {
  switch (kind) {
    case "backup-failed":
      return {
        title: "Backup failed",
        href: "/server?view=backups",
        actionLabel: "Open Backups",
      };
    case "part-stopped":
      return {
        title: "A part stopped",
        href: "/server?view=status",
        actionLabel: "Open Status",
      };
    case "new-release":
      return {
        title: "New release",
        href: "/server?view=updates",
        actionLabel: "Open Updates",
      };
  }
}

export function getServerStatus(
  origin: "person" | "background",
  signal?: AbortSignal,
): Promise<SystemStatus> {
  return apiFetch("/server/status", systemStatusSchema, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: origin === "person",
  });
}

export async function listServerHealthPeriods(
  page: { limit: number; offset: number },
  origin: "person" | "background",
  signal?: AbortSignal,
): Promise<HealthPeriodsPage> {
  const result = await apiFetch(
    `/server/health-periods?${healthPeriodsQuery(page)}`,
    healthPeriodsPageSchema,
    { cache: "no-store", signal, refreshOnUnauthorized: origin === "person" },
  );
  return checkedHealthPeriods(result, page);
}

export function getServerUsage(signal?: AbortSignal): Promise<SystemUsage> {
  return apiFetch("/server/usage", systemUsageSchema, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

export async function listServerErrors(
  page: { limit: number; offset: number },
  signal?: AbortSignal,
): Promise<ServerErrorsPage> {
  const params = new URLSearchParams({
    limit: String(page.limit),
    offset: String(page.offset),
    sort_by: "occurred_at",
    sort_order: "desc",
  });
  const result = await apiFetch(
    `/server/errors?${params.toString()}`,
    serverErrorsPageSchema,
    { cache: "no-store", signal },
  );
  const { pagination } = result;
  if (
    !pageAnswers(pagination, page) ||
    !pageHoldsRows(pagination, result.items.length) ||
    (pagination.hasMore && pagination.count === 0) ||
    !hasMoreAgreesWithTotal(pagination) ||
    new Set(result.items.map((item) => item.request_id)).size !==
      result.items.length
  )
    throw apiContractError(result);
  return result;
}

export function getServerJobs(
  signal?: AbortSignal,
): Promise<ServerJobsResponse> {
  return apiFetch("/server/jobs", serverJobsResponseSchema, {
    cache: "no-store",
    signal,
  });
}

export async function downloadServerDiagnostics(
  signal?: AbortSignal,
): Promise<DiagnosticsFile> {
  const response = await apiRequest("/server/diagnostics", {
    cache: "no-store",
    signal,
  });
  return diagnosticsFile(response, "installation");
}

export async function listServerNotifications(
  options: { limit?: number; offset?: number; status?: "unread" } = {},
  signal?: AbortSignal,
): Promise<ServerNotificationsPage> {
  const request = {
    limit: options.limit ?? 20,
    offset: options.offset ?? 0,
    status: options.status,
  };
  const params = new URLSearchParams({
    limit: String(request.limit),
    offset: String(request.offset),
  });
  if (request.status) params.set("status", request.status);
  const result = await apiFetch(
    `/server/notifications?${params.toString()}`,
    serverNotificationsPageSchema,
    { cache: "no-store", signal },
  );
  const { pagination } = result;
  if (
    !pageAnswers(pagination, request) ||
    !pageHoldsRows(pagination, result.items.length) ||
    (pagination.hasMore && pagination.count === 0) ||
    !hasMoreAgreesWithTotal(pagination) ||
    new Set(result.items.map((item) => item.id)).size !== result.items.length ||
    (request.status === "unread" &&
      result.items.some((item) => item.status !== "unread"))
  )
    throw apiContractError(result);
  return result;
}

export async function getServerNotificationUnreadCount(
  signal?: AbortSignal,
): Promise<number> {
  const result = await apiFetch(
    "/server/notifications/unread-count",
    unreadCountSchema,
    { cache: "no-store", signal, refreshOnUnauthorized: false },
  );
  return result.unread_count;
}

export async function markServerNotificationRead(
  notificationId: string,
): Promise<ServerNotification> {
  const id = uuidSchema.parse(notificationId);
  const result = await apiFetch(
    `/server/notifications/${encodeURIComponent(id)}/read`,
    serverNotificationSchema,
    { method: "POST", cache: "no-store" },
  );
  if (result.id !== id || result.status !== "read" || result.read_at === null)
    throw apiContractError(result);
  return result;
}

export async function markAllServerNotificationsRead(): Promise<number> {
  const result = await apiFetch(
    "/server/notifications/read-all",
    readAllSchema,
    { method: "POST", cache: "no-store" },
  );
  return result.updated_count;
}
