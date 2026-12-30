import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { apiContractError, apiFetch, apiFetchWithMetadata } from "@/lib/api";
import { wirePaginationShape } from "@/lib/list-pagination-schema";
import { queryString } from "@/lib/query-string";

import { securityEventOutcomeSchema } from "../../access/adapters/security-events-api";
import {
  backupCreateSchema,
  backupListSearchParams,
  backupPatchSchema,
  backupRunSchema,
  backupsSchema,
  backupStatusSchema,
  exportAdmissionRequestSchema,
  exportAdmissionSchema,
  exportCreateSchema,
  exportIdSchema,
  exportResponseSchema,
  idempotencyKeySchema,
  versionSchema,
  type ManageBackupPatch,
  type ManageBackupsRequest,
} from "../../manage/adapters/backup-api";

const timeSchema = z.iso.datetime({ offset: true });
const serverSessionTimeoutSchema = z.union([
  z.literal(15),
  z.literal(30),
  z.literal(60),
  z.literal(480),
]);
const serverRuleFields = {
  session_timeout_minutes: serverSessionTimeoutSchema,
  session_retention_days: z.number().int().min(1).max(3650),
  security_event_retention_days: z.number().int().min(1).max(3650),
  password_min_length: z.number().int().min(12).max(128),
  password_require_mixed_case: z.boolean(),
  password_require_number: z.boolean(),
  session_absolute_lifetime_minutes: z
    .number()
    .int()
    .min(1)
    .max(43200)
    .nullable(),
  session_concurrent_limit: z.number().int().min(1).max(100).nullable(),
  login_failed_attempt_threshold: z.number().int().min(1).max(100),
  login_window_minutes: z.number().int().min(1).max(1440),
  login_cooldown_minutes: z.number().int().min(1).max(1440),
};
const serverRulesSchema = z
  .object({
    revision: z.number().int().positive(),
    ...serverRuleFields,
  })
  .strict();
const serverRulesPatchSchema = z
  .object({
    revision: z.number().int().positive(),
    ...z.object(serverRuleFields).partial().shape,
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 1);

const serverSecurityEventSchema = z
  .object({
    event_type: z.string().min(1).max(100),
    outcome: securityEventOutcomeSchema,
    source: z.string().min(1).max(100),
    occurred_at: timeSchema,
    operation_id: z.uuid(),
    actor_id: z.uuid().nullable(),
    subject_id: z.uuid().nullable(),
    request_id: z.uuid().nullable(),
    reason: z.string().max(500).nullable(),
  })
  .strict();
const serverSecurityEventsPageSchema = z.object({
  items: z.array(serverSecurityEventSchema),
  pagination: z.object({
    ...wirePaginationShape,
    limit: z.number().int().positive(),
  }),
});

const serverAuditActionSchema = z.enum(["create", "update", "delete"]);
const serverAuditLogSchema = z
  .object({
    id: z.uuid(),
    created_at: timeSchema,
    action: serverAuditActionSchema,
    entity_type: z.string().min(1).max(50),
    entity_id: z.uuid().nullable(),
    performed_by: z.uuid().nullable(),
    changed_fields: z.array(z.string()),
  })
  .strict();
const serverAuditLogsPageSchema = z.object({
  items: z.array(serverAuditLogSchema),
  pagination: z
    .object({
      ...wirePaginationShape,
      limit: z.number().int().positive(),
      next_cursor: z.string().min(1).max(128).nullable(),
    })
    .refine(({ has_more, next_cursor }) => has_more === (next_cursor !== null)),
});

const serverEmailStatusSchema = z
  .object({
    configured: z.boolean(),
    status: z.enum(["working", "slow", "not_working", "not_set_up", "set_up"]),
    last_accepted_at: timeSchema.nullable(),
    last_failed_at: timeSchema.nullable(),
  })
  .strict();

export type ServerRules = z.output<typeof serverRulesSchema>;
export type ServerRulesPatchInput = z.input<typeof serverRulesPatchSchema>;
export type ServerSecurityEvent = z.output<typeof serverSecurityEventSchema>;
export type ServerSecurityEventsPage = z.output<
  typeof serverSecurityEventsPageSchema
>;
export type ServerSecurityEventOutcome = z.output<
  typeof securityEventOutcomeSchema
>;
export type ServerAuditAction = z.output<typeof serverAuditActionSchema>;
export type ServerAuditLog = z.output<typeof serverAuditLogSchema>;
export type ServerAuditLogsPage = z.output<typeof serverAuditLogsPageSchema>;
export type ServerEmailStatusResponse = z.output<
  typeof serverEmailStatusSchema
>;

export type ServerSecurityEventsRequest = {
  limit: number;
  offset: number;
  sort_by: "occurred_at" | "event_type" | "outcome" | "source";
  sort_order: "asc" | "desc";
  event_type?: string;
  outcome?: ServerSecurityEventOutcome;
  occurred_after?: string;
  occurred_before?: string;
};

export type ServerAuditLogsRequest = {
  limit: number;
  offset: number;
  sort_by: "created_at";
  sort_order: "asc" | "desc";
  action?: ServerAuditAction;
  entity_type?: string;
  cursor?: string;
};

export const serverMaintenanceKeys = {
  all: ["server", "maintenance"] as const,
  maintenance: () => ["server", "maintenance"] as const,
  backupStatus: () => ["server", "maintenance", "backup-status"] as const,
  backups: () => ["server", "maintenance", "backups"] as const,
  backupList: (request: ManageBackupsRequest) =>
    ["server", "maintenance", "backups", request] as const,
  backupExports: () => ["server", "maintenance", "backup-exports"] as const,
  backupExport: (id: string) =>
    ["server", "maintenance", "backup-exports", id] as const,
  version: () => ["server", "maintenance", "version"] as const,
  rules: () => ["server", "maintenance", "rules"] as const,
  securityEvents: () => ["server", "maintenance", "security-events"] as const,
  securityEventList: (request: ServerSecurityEventsRequest) =>
    ["server", "maintenance", "security-events", request] as const,
  auditLogs: () => ["server", "maintenance", "audit-logs"] as const,
  auditLogList: (request: ServerAuditLogsRequest) =>
    ["server", "maintenance", "audit-logs", request] as const,
  email: () => ["server", "maintenance", "email"] as const,
};

export function getServerBackupStatus(signal?: AbortSignal) {
  return apiFetch("/server/backups/status", backupStatusSchema, {
    cache: "no-store",
    signal,
  });
}

export function updateServerBackupPolicy(
  patch: ManageBackupPatch,
  signal?: AbortSignal,
) {
  return apiFetch("/server/backups/status", backupStatusSchema, {
    method: "PATCH",
    body: JSON.stringify(backupPatchSchema.parse(patch)),
    signal,
  });
}

export function listServerBackups(
  request: ManageBackupsRequest,
  signal?: AbortSignal,
) {
  return apiFetch(
    `/server/backups?${backupListSearchParams(request)}`,
    backupsSchema,
    { cache: "no-store", signal },
  );
}

export function queueServerBackup(
  name: string,
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  idempotencyKeySchema.parse(idempotencyKey);
  return apiFetch("/server/backups", backupRunSchema, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(backupCreateSchema.parse({ name })),
    signal,
  });
}

export async function retryServerBackup(
  runId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  const id = z.uuid().parse(runId);
  idempotencyKeySchema.parse(idempotencyKey);
  const receipt = await apiFetchWithMetadata(
    `/server/backups/${id}/retry`,
    backupRunSchema,
    {
      method: "POST",
      cache: "no-store",
      headers: { "Idempotency-Key": idempotencyKey },
      signal,
    },
  );
  if (receipt.response.status !== 201 || receipt.data.id === id)
    throw apiContractError(receipt);
  return receipt.data;
}

export function getServerVersion(signal?: AbortSignal) {
  return apiFetch("/server/version", versionSchema, {
    cache: "no-store",
    signal,
  });
}

export function queueServerBackupExport(
  payload: { backup_run_id: string; passphrase: string },
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  idempotencyKeySchema.parse(idempotencyKey);
  return apiFetch("/server/backups/exports", exportResponseSchema, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(exportCreateSchema.parse(payload)),
    signal,
  });
}

export function getServerBackupExport(id: string, signal?: AbortSignal) {
  exportIdSchema.parse(id);
  return apiFetch(`/server/backups/exports/${id}`, exportResponseSchema, {
    cache: "no-store",
    signal,
  });
}

export function admitServerBackupExportDownload(
  id: string,
  password: string,
  signal?: AbortSignal,
) {
  exportIdSchema.parse(id);
  return apiFetch(
    `/server/backups/exports/${id}/download-admission`,
    exportAdmissionSchema,
    {
      method: "POST",
      body: JSON.stringify(exportAdmissionRequestSchema.parse({ password })),
      refreshOnUnauthorized: false,
      signal,
    },
  );
}

export function serverBackupExportContentUrl(id: string): string {
  exportIdSchema.parse(id);
  return "/api/server/backups/exports/" + id + "/content";
}

export function getServerRules(signal?: AbortSignal) {
  return apiFetch("/server/rules", serverRulesSchema, {
    cache: "no-store",
    signal,
  });
}

export function updateServerRules(
  patch: ServerRulesPatchInput,
  signal?: AbortSignal,
) {
  return apiFetch("/server/rules", serverRulesSchema, {
    method: "PATCH",
    body: JSON.stringify(serverRulesPatchSchema.parse(patch)),
    signal,
  });
}

export function listServerSecurityEvents(
  request: ServerSecurityEventsRequest,
  signal?: AbortSignal,
) {
  const query = queryString({
    limit: request.limit,
    offset: request.offset,
    sort_by: request.sort_by,
    sort_order: request.sort_order,
    event_type: request.event_type || undefined,
    outcome: request.outcome || undefined,
    occurred_after: request.occurred_after || undefined,
    occurred_before: request.occurred_before || undefined,
  });
  return apiFetch(
    `/server/security-events?${query}`,
    serverSecurityEventsPageSchema,
    { cache: "no-store", signal },
  );
}

export function listServerAuditLogs(
  request: ServerAuditLogsRequest,
  signal?: AbortSignal,
) {
  const query = queryString({
    limit: request.limit,
    sort_by: request.sort_by,
    sort_order: request.sort_order,
    action: request.action || undefined,
    entity_type: request.entity_type || undefined,
    ...(request.cursor
      ? { cursor: request.cursor }
      : { offset: request.offset }),
  });
  return apiFetch(`/server/audit-logs?${query}`, serverAuditLogsPageSchema, {
    cache: "no-store",
    signal,
  });
}

export function getServerEmailStatus(signal?: AbortSignal) {
  return apiFetch("/server/email", serverEmailStatusSchema, {
    cache: "no-store",
    signal,
  });
}

export const serverRulesOptions = () =>
  queryOptions({
    queryKey: serverMaintenanceKeys.rules(),
    queryFn: ({ signal }) => getServerRules(signal),
  });

export const serverSecurityEventsOptions = (
  request: ServerSecurityEventsRequest,
) =>
  queryOptions({
    queryKey: serverMaintenanceKeys.securityEventList(request),
    queryFn: ({ signal }) => listServerSecurityEvents(request, signal),
  });

export const serverAuditLogsOptions = (request: ServerAuditLogsRequest) =>
  queryOptions({
    queryKey: serverMaintenanceKeys.auditLogList(request),
    queryFn: ({ signal }) => listServerAuditLogs(request, signal),
  });

export const serverEmailStatusOptions = () =>
  queryOptions({
    queryKey: serverMaintenanceKeys.email(),
    queryFn: ({ signal }) => getServerEmailStatus(signal),
  });
