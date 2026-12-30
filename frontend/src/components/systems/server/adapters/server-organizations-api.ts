import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { apiFetch } from "@/lib/api";
import { wirePaginationSchema } from "@/lib/list-pagination-schema";
import { queryString } from "@/lib/query-string";

import { accountLevelSchema } from "./server-accounts-api";

// Organizations on the cloud server (docs/specs/cloud-accounts.md, rule O8 and S2).

const timeSchema = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();

export const organizationStatusSchema = z.enum(["active", "paused"]);

export const organizationOwnerSchema = z
  .object({
    id: z.uuid(),
    email: z.string().min(1),
    display_name: z.string().nullable(),
  })
  .strict();

export const serverOrganizationSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    status: organizationStatusSchema,
    paused_at: timeSchema.nullable(),
    pause_reason: z.string().nullable(),
    owner: organizationOwnerSchema.nullable(),
    level: accountLevelSchema,
    people: count,
    guests: count,
    last_activity_at: timeSchema.nullable(),
    created_at: timeSchema,
  })
  .strict();

export const serverOrganizationsPageSchema = z
  .object({
    items: z.array(serverOrganizationSchema),
    pagination: wirePaginationSchema,
  })
  .strict();

const pauseOrganizationResponseSchema = z
  .object({
    id: z.uuid(),
    status: z.literal("paused"),
    paused_at: timeSchema,
  })
  .strict();

const resumeOrganizationResponseSchema = z
  .object({
    id: z.uuid(),
    status: z.literal("active"),
    paused_at: z.null(),
  })
  .strict();

export type OrganizationStatus = z.output<typeof organizationStatusSchema>;
export type OrganizationOwner = z.output<typeof organizationOwnerSchema>;
export type ServerOrganization = z.output<typeof serverOrganizationSchema>;

export type ServerOrganizationsRequest = {
  limit: number;
  offset: number;
  search?: string;
  status?: OrganizationStatus;
  level?: z.output<typeof accountLevelSchema>;
  sort_by: "name" | "created_at";
  sort_order: "asc" | "desc";
};

export function listServerOrganizations(
  request: ServerOrganizationsRequest,
  signal?: AbortSignal,
) {
  const query = queryString({
    limit: request.limit,
    offset: request.offset,
    search: request.search || undefined,
    status: request.status,
    level: request.level,
    sort_by: request.sort_by,
    sort_order: request.sort_order,
  });
  return apiFetch(
    `/server/organizations?${query}`,
    serverOrganizationsPageSchema,
    {
      cache: "no-store",
      signal,
    },
  );
}

export function pauseOrganization(
  organizationId: string,
  request: { reason: string; password: string },
) {
  const id = z.uuid().parse(organizationId);
  return apiFetch(
    `/server/organizations/${id}/pause`,
    pauseOrganizationResponseSchema,
    {
      method: "POST",
      body: JSON.stringify(request),
    },
  );
}

export function resumeOrganization(
  organizationId: string,
  request: { password: string },
) {
  const id = z.uuid().parse(organizationId);
  return apiFetch(
    `/server/organizations/${id}/resume`,
    resumeOrganizationResponseSchema,
    {
      method: "POST",
      body: JSON.stringify(request),
    },
  );
}

export const serverOrganizationKeys = {
  all: () => ["server", "organizations"] as const,
  list: (request: ServerOrganizationsRequest) =>
    ["server", "organizations", request] as const,
};

export const serverOrganizationsOptions = (
  request: ServerOrganizationsRequest,
) =>
  queryOptions({
    queryKey: serverOrganizationKeys.list(request),
    queryFn: ({ signal }) => listServerOrganizations(request, signal),
  });
