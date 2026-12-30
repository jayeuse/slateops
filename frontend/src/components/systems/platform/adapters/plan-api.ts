import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { licenseStatusSchema } from "@/components/systems/shared/adapters/license-api";
import { apiFetch } from "@/lib/api";

// The plan of the signed-in account in the cloud (docs/specs/cloud-accounts.md, P8).

const levelSchema = z.enum(["free", "office", "headquarters"]);

const accountPlanSchema = licenseStatusSchema
  .pick({
    phase: true,
    starts: true,
    ends: true,
    grace_ends: true,
    warning_ends: true,
    features: true,
    limits: true,
    read_only: true,
  })
  .extend({
    level: levelSchema,
    name: z.string().min(1),
    own_organization: z
      .object({ id: z.uuid(), name: z.string() })
      .strict()
      .nullable(),
    plans: z.array(
      z
        .object({
          level: levelSchema,
          name: z.string().min(1),
          monthly_usd: z.number().int(),
          yearly_usd: z.number().int(),
          seats: z.number().int().nullable(),
          guests: z.number().int().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export type AccountPlan = z.output<typeof accountPlanSchema>;

export function getMyPlan(signal?: AbortSignal): Promise<AccountPlan> {
  return apiFetch("/auth/me/plan", accountPlanSchema, {
    cache: "no-store",
    signal,
  });
}

export const myPlanOptions = () =>
  queryOptions({
    queryKey: ["auth", "plan"] as const,
    queryFn: ({ signal }) => getMyPlan(signal),
  });
