import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { apiFetch, apiRequest } from "@/lib/api";
import { wirePaginationSchema } from "@/lib/list-pagination-schema";
import { queryString } from "@/lib/query-string";

// Accounts and license levels of the cloud (docs/specs/cloud-accounts.md, P1 to P11).

const timeSchema = z.iso.datetime({ offset: true });
const dateSchema = z.iso.date();
const count = z.number().int().nonnegative();
export const accountLevelSchema = z.enum(["free", "office", "headquarters"]);
const paidLevelSchema = z.enum(["office", "headquarters"]);
export const accountStatusSchema = z.enum(["pending", "active", "disabled"]);
export const levelLimitSchema = z.enum([
  "seats",
  "guests",
  "departments",
  "modules",
  "records",
  "sheets",
  "sheet_rows",
  "invitation_emails",
]);
const ownNumbersSchema = z.partialRecord(levelLimitSchema, count);

const accountLicenseSchema = z
  .object({
    level: paidLevelSchema,
    starts: dateSchema,
    ends: dateSchema,
    own_limits: ownNumbersSchema,
    revision: z.number().int().positive(),
    phase: z.enum(["none", "active", "grace", "warning", "ended"]),
  })
  .strict();

const serverAccountSchema = z
  .object({
    id: z.uuid(),
    email: z.string().min(1),
    display_name: z.string().nullable(),
    status: accountStatusSchema,
    level: accountLevelSchema,
    license: accountLicenseSchema.nullable(),
    own_organization: z
      .object({ id: z.uuid(), name: z.string(), people: count })
      .strict()
      .nullable(),
    last_sign_in_at: timeSchema.nullable(),
  })
  .strict();

const serverAccountsPageSchema = z
  .object({
    items: z.array(serverAccountSchema),
    pagination: wirePaginationSchema,
  })
  .strict();

const accountActionSchema = z
  .object({
    id: z.uuid(),
    status: accountStatusSchema,
    revoked_sessions: count,
  })
  .strict();
const endedSessionsSchema = z
  .object({ id: z.uuid(), revoked_sessions: count })
  .strict();

const licenseLevelSchema = z
  .object({
    level: accountLevelSchema,
    name: z.string().min(1),
    limits: z.array(
      z
        .object({
          limit: levelLimitSchema,
          value: count.nullable(),
          default_value: count.nullable(),
          min_value: count,
          max_value: count,
          can_be_unlimited: z.boolean(),
        })
        .strict(),
    ),
    revision: count,
    account_count: count,
  })
  .strict();
const licenseLevelsSchema = z
  .object({ items: z.array(licenseLevelSchema) })
  .strict();
const levelPreviewSchema = z
  .object({ organizations_above: count, checked: count, more: z.boolean() })
  .strict();

export type AccountLevel = z.output<typeof accountLevelSchema>;
export type PaidLevel = z.output<typeof paidLevelSchema>;
export type AccountStatus = z.output<typeof accountStatusSchema>;
export type AccountLicense = z.output<typeof accountLicenseSchema>;
export type ServerAccount = z.output<typeof serverAccountSchema>;
export type LevelLimit = z.output<typeof levelLimitSchema>;
export type LicenseLevel = z.output<typeof licenseLevelSchema>;
export type OwnNumbers = z.output<typeof ownNumbersSchema>;
export type LevelPreview = z.output<typeof levelPreviewSchema>;

export type ServerAccountsRequest = {
  limit: number;
  offset: number;
  search?: string;
  level?: AccountLevel;
  status?: AccountStatus;
  sort_by: "email" | "created_at" | "last_sign_in_at";
  sort_order: "asc" | "desc";
};

export function listServerAccounts(
  request: ServerAccountsRequest,
  signal?: AbortSignal,
) {
  const query = queryString({
    limit: request.limit,
    offset: request.offset,
    search: request.search || undefined,
    level: request.level,
    status: request.status,
    sort_by: request.sort_by,
    sort_order: request.sort_order,
  });
  return apiFetch(`/server/accounts?${query}`, serverAccountsPageSchema, {
    cache: "no-store",
    signal,
  });
}

export function setAccountLicense(
  accountId: string,
  license: {
    level: PaidLevel;
    starts: string;
    ends: string;
    own_limits: OwnNumbers;
    revision: number | null;
    password: string;
  },
) {
  const id = z.uuid().parse(accountId);
  return apiFetch(`/server/accounts/${id}/license`, accountLicenseSchema, {
    method: "PUT",
    body: JSON.stringify(license),
  });
}

export async function endAccountLicense(
  accountId: string,
  request: { revision: number; password: string },
): Promise<void> {
  const id = z.uuid().parse(accountId);
  await apiRequest(`/server/accounts/${id}/license`, {
    method: "DELETE",
    body: JSON.stringify(request),
  });
}

export function disableAccount(
  accountId: string,
  request: { reason: string; password: string },
) {
  const id = z.uuid().parse(accountId);
  return apiFetch(`/server/accounts/${id}/disable`, accountActionSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export function enableAccount(
  accountId: string,
  request: { password: string },
) {
  const id = z.uuid().parse(accountId);
  return apiFetch(`/server/accounts/${id}/enable`, accountActionSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export function endAccountSessions(
  accountId: string,
  request: { password: string },
) {
  const id = z.uuid().parse(accountId);
  return apiFetch(`/server/accounts/${id}/end-sessions`, endedSessionsSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export function listLicenseLevels(signal?: AbortSignal) {
  return apiFetch("/server/license-levels", licenseLevelsSchema, {
    cache: "no-store",
    signal,
  });
}

export function updateLicenseLevel(
  level: AccountLevel,
  request: { limits: OwnNumbers; revision: number; password: string },
) {
  return apiFetch(
    `/server/license-levels/${encodeURIComponent(level)}`,
    licenseLevelSchema,
    {
      method: "PUT",
      body: JSON.stringify(request),
    },
  );
}

/** How many organizations would be above these numbers. */
export function previewLicenseLevel(
  level: AccountLevel,
  limits: OwnNumbers,
  signal?: AbortSignal,
) {
  return apiFetch(
    `/server/license-levels/${encodeURIComponent(level)}/preview?${queryString(limits)}`,
    levelPreviewSchema,
    { cache: "no-store", signal },
  );
}

export const serverAccountKeys = {
  accounts: () => ["server", "accounts"] as const,
  accountList: (request: ServerAccountsRequest) =>
    ["server", "accounts", request] as const,
  levels: () => ["server", "license-levels"] as const,
};

export const serverAccountsOptions = (request: ServerAccountsRequest) =>
  queryOptions({
    queryKey: serverAccountKeys.accountList(request),
    queryFn: ({ signal }) => listServerAccounts(request, signal),
  });

export const licenseLevelsOptions = () =>
  queryOptions({
    queryKey: serverAccountKeys.levels(),
    queryFn: ({ signal }) => listLicenseLevels(signal),
  });
