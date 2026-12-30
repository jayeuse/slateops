import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { apiFetch } from "@/lib/api";

// Registration settings, codes, and 14-day counts for the cloud server admin.

const timeSchema = z.iso.datetime({ offset: true });
const dateSchema = z.iso.date();
const count = z.number().int().nonnegative();

export const registrationModeSchema = z.enum(["closed", "code", "open"]);
export const registrationCodeStatusSchema = z.enum([
  "active",
  "ended",
  "expired",
  "used_up",
]);

export const registrationCodeItemSchema = z
  .object({
    id: z.uuid(),
    note: z.string().max(100),
    ends_at: timeSchema,
    max_uses: z.number().int().positive(),
    uses: count,
    status: registrationCodeStatusSchema,
    created_at: timeSchema,
  })
  .strict();

export const registrationDaySchema = z
  .object({
    day: dateSchema,
    started: count,
    finished: count,
    refused: count,
  })
  .strict();

export const serverRegistrationSchema = z
  .object({
    mode: registrationModeSchema,
    support_email: z.string().min(1).nullable(),
    terms_url: z.string().min(1).nullable(),
    terms_version: z.string().min(1).nullable(),
    revision: count,
    email_ready: z.boolean(),
    codes: z.array(registrationCodeItemSchema),
    days: z.array(registrationDaySchema),
  })
  .strict();

export const createdRegistrationCodeSchema = z
  .object({
    code: z.string().min(1),
    item: registrationCodeItemSchema,
  })
  .strict();

export type RegistrationMode = z.output<typeof registrationModeSchema>;
export type RegistrationCodeStatus = z.output<
  typeof registrationCodeStatusSchema
>;
export type RegistrationCodeItem = z.output<typeof registrationCodeItemSchema>;
export type RegistrationDay = z.output<typeof registrationDaySchema>;
export type ServerRegistration = z.output<typeof serverRegistrationSchema>;
export type CreatedRegistrationCode = z.output<
  typeof createdRegistrationCodeSchema
>;

export type UpdateServerRegistrationRequest = {
  mode: RegistrationMode;
  support_email: string | null;
  terms_url: string | null;
  terms_version: string | null;
  revision: number;
  password: string;
};

export type CreateRegistrationCodeRequest = {
  note: string;
  ends_at: string;
  max_uses: number;
};

export function getServerRegistration(signal?: AbortSignal) {
  return apiFetch("/server/registration", serverRegistrationSchema, {
    cache: "no-store",
    signal,
  });
}

export function updateServerRegistration(
  request: UpdateServerRegistrationRequest,
) {
  return apiFetch("/server/registration", serverRegistrationSchema, {
    method: "PUT",
    body: JSON.stringify(request),
  });
}

export function createRegistrationCode(request: CreateRegistrationCodeRequest) {
  return apiFetch("/server/registration/codes", createdRegistrationCodeSchema, {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify(request),
  });
}

export async function endRegistrationCode(codeId: string): Promise<void> {
  const id = z.uuid().parse(codeId);
  await apiFetch(`/server/registration/codes/${id}/end`, z.null(), {
    method: "POST",
  });
}

export const serverRegistrationKeys = {
  all: () => ["server", "registration"] as const,
};

export const serverRegistrationOptions = () =>
  queryOptions({
    queryKey: serverRegistrationKeys.all(),
    queryFn: ({ signal }) => getServerRegistration(signal),
  });
