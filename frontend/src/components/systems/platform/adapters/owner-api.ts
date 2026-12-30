import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { apiFetch } from "@/lib/api";

// Ownership transfer and leaving an organization in the cloud
// (docs/specs/cloud-accounts.md, O3, O4, O5, P5, P6).

const limitSchema = z.enum([
  "seats",
  "guests",
  "departments",
  "modules",
  "records",
  "sheets",
  "sheet_rows",
]);
const levelSchema = z.enum(["free", "office", "headquarters"]);

const ownerOfferPlanSchema = z
  .object({
    level: levelSchema,
    name: z.string().min(1),
    above: z.array(
      z
        .object({
          limit: limitSchema,
          used: z.number().int().nonnegative(),
          allowed: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();

const ownerOfferDetailSchema = z
  .object({
    person: z
      .object({
        id: z.uuid(),
        name: z.string().min(1),
      })
      .strict(),
    for_you: z.boolean(),
    expires_at: z.iso.datetime({ offset: true }),
    plan: ownerOfferPlanSchema.nullable(),
  })
  .strict()
  .refine(
    (offer) => (offer.for_you ? offer.plan !== null : offer.plan === null),
    { message: "Offer plan must be present only for the candidate." },
  );

const ownerOfferResponseSchema = z
  .object({
    owner: z.boolean(),
    offer: ownerOfferDetailSchema.nullable(),
  })
  .strict()
  .refine((value) => !(value.owner && value.offer?.for_you), {
    message: "The owner cannot receive an offer for this organization.",
  });

export type OwnerOfferLimit = z.output<
  typeof ownerOfferPlanSchema
>["above"][number];
export type OwnerOfferPlan = z.output<typeof ownerOfferPlanSchema>;
export type OwnerOffer = z.output<typeof ownerOfferDetailSchema>;
export type OwnerOfferResponse = z.output<typeof ownerOfferResponseSchema>;

export const ownerOfferKeys = {
  all: ["auth", "owner-offer"] as const,
  current: (organizationId: string | null) =>
    ["auth", "owner-offer", organizationId] as const,
};

export function getOwnerOffer(
  signal?: AbortSignal,
): Promise<OwnerOfferResponse> {
  return apiFetch("/auth/owner-offer", ownerOfferResponseSchema, {
    cache: "no-store",
    signal,
  });
}

export function createOwnerOffer(
  userId: string,
  password: string,
): Promise<OwnerOfferResponse> {
  return apiFetch("/auth/owner-offer", ownerOfferResponseSchema, {
    method: "POST",
    body: JSON.stringify({ user_id: userId, password }),
  });
}

export function cancelOwnerOffer(): Promise<null> {
  return apiFetch("/auth/owner-offer", z.null(), { method: "DELETE" });
}

export function acceptOwnerOffer(): Promise<null> {
  return apiFetch("/auth/owner-offer/accept", z.null(), { method: "POST" });
}

export function leaveOrganization(): Promise<null> {
  return apiFetch("/auth/leave-organization", z.null(), { method: "POST" });
}

export const ownerOfferOptions = (organizationId: string | null) =>
  queryOptions({
    queryKey: ownerOfferKeys.current(organizationId),
    queryFn: ({ signal }) => getOwnerOffer(signal),
    enabled: organizationId !== null,
  });
