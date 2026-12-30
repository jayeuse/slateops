import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { apiFetch } from "@/lib/api";

// Cloud-only invite link and join request endpoints for organization administrators.

const timeSchema = z.iso.datetime({ offset: true });

export const inviteLinkRoleSchema = z.enum(["member", "guest"]);
export const inviteLinkStatusSchema = z.enum([
  "active",
  "ended",
  "full",
  "off",
]);
export const joinRequestReasonSchema = z.enum([
  "approval",
  "guest",
  "removed",
  "paused",
]);

export const inviteLinkItemSchema = z
  .object({
    id: z.uuid(),
    note: z.string().max(100),
    role: inviteLinkRoleSchema,
    approval: z.boolean(),
    ends_at: timeSchema,
    max_uses: z.number().int().positive(),
    uses: z.number().int().nonnegative(),
    guest_access_ends_at: timeSchema.nullable(),
    maker: z.strictObject({
      id: z.uuid(),
      name: z.string(),
    }),
    status: inviteLinkStatusSchema,
    created_at: timeSchema,
  })
  .strict();

export const inviteLinksListSchema = z
  .object({
    items: z.array(inviteLinkItemSchema),
  })
  .strict();

export const createdInviteLinkSchema = z
  .object({
    url: z.string().min(1),
    item: inviteLinkItemSchema,
  })
  .strict();

export const joinRequestItemSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    role: inviteLinkRoleSchema,
    note: z.string().max(100),
    reason: joinRequestReasonSchema,
    created_at: timeSchema,
  })
  .strict();

export const joinRequestsListSchema = z
  .object({
    items: z.array(joinRequestItemSchema),
  })
  .strict();

export type InviteLinkRole = z.output<typeof inviteLinkRoleSchema>;
export type InviteLinkStatus = z.output<typeof inviteLinkStatusSchema>;
export type JoinRequestReason = z.output<typeof joinRequestReasonSchema>;
export type InviteLinkItem = z.output<typeof inviteLinkItemSchema>;
export type CreatedInviteLink = z.output<typeof createdInviteLinkSchema>;
export type JoinRequestItem = z.output<typeof joinRequestItemSchema>;

export type CreateInviteLinkRequest = {
  note: string;
  role: InviteLinkRole;
  approval: boolean;
  days: number;
  max_uses: number;
  guest_access_ends_at: string | null;
};

export function listInviteLinks(signal?: AbortSignal) {
  return apiFetch("/auth/invite-links", inviteLinksListSchema, {
    cache: "no-store",
    signal,
  });
}

export function createInviteLink(request: CreateInviteLinkRequest) {
  return apiFetch("/auth/invite-links", createdInviteLinkSchema, {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify(request),
  });
}

export async function turnOffInviteLink(linkId: string): Promise<void> {
  const id = z.uuid().parse(linkId);
  await apiFetch(
    `/auth/invite-links/${encodeURIComponent(id)}/turn-off`,
    z.null(),
    {
      method: "POST",
      cache: "no-store",
    },
  );
}

export function listJoinRequests(signal?: AbortSignal) {
  return apiFetch("/auth/join-requests", joinRequestsListSchema, {
    cache: "no-store",
    signal,
  });
}

export async function approveJoinRequest(requestId: string): Promise<void> {
  const id = z.uuid().parse(requestId);
  await apiFetch(
    `/auth/join-requests/${encodeURIComponent(id)}/approve`,
    z.null(),
    {
      method: "POST",
      cache: "no-store",
    },
  );
}

export async function declineJoinRequest(requestId: string): Promise<void> {
  const id = z.uuid().parse(requestId);
  await apiFetch(
    `/auth/join-requests/${encodeURIComponent(id)}/decline`,
    z.null(),
    {
      method: "POST",
      cache: "no-store",
    },
  );
}

export const inviteLinksKeys = {
  all: () => ["access", "invite-links"] as const,
  links: () => ["access", "invite-links", "links"] as const,
  requests: () => ["access", "invite-links", "requests"] as const,
};

export const inviteLinksOptions = () =>
  queryOptions({
    queryKey: inviteLinksKeys.links(),
    queryFn: ({ signal }) => listInviteLinks(signal),
  });

export const joinRequestsOptions = () =>
  queryOptions({
    queryKey: inviteLinksKeys.requests(),
    queryFn: ({ signal }) => listJoinRequests(signal),
  });
