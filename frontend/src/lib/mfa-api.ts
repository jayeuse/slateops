import { z } from "zod";
import { apiFetch } from "@/lib/api";

const factor = z.object({
  id: z.string().uuid(),
  factor_type: z.string(),
  status: z.enum(["verified", "unverified"]),
});
const deviceRecovery = z
  .object({
    state: z.enum(["sent", "waiting", "ready"]),
    ready_at: z.iso.datetime({ offset: true }).nullable(),
  })
  .strict();
const status = z
  .object({
    user_id: z.string().uuid(),
    assurance_level: z.enum(["aal1", "aal2"]),
    required: z.boolean(),
    policy_required: z.boolean(),
    required_since: z.iso.datetime({ offset: true }).nullable(),
    enrollment_deadline: z.iso.datetime({ offset: true }).nullable(),
    factors: z.array(factor),
    recovery_codes_left: z.number().int().min(0).nullable().default(null),
    recovery: deviceRecovery.nullable().default(null),
  })
  .strict();
const enrollment = z.object({
  id: z.string().uuid(),
  totp: z.object({
    qr_code: z.string().min(1),
    secret: z.string().min(1),
    uri: z.string().min(1),
  }),
});
export type MfaRecoveryState = z.output<typeof deviceRecovery>;
export type MfaStatus = z.output<typeof status>;
export type MfaEnrollment = z.output<typeof enrollment>;

export function getMfaStatus(signal?: AbortSignal) {
  return apiFetch("/auth/mfa", status, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}
export function enrollMfa() {
  return apiFetch("/auth/mfa/factors", enrollment, {
    method: "POST",
    body: JSON.stringify({}),
    refreshOnUnauthorized: false,
  });
}
export function verifyMfa(factorId: string, code: string) {
  return apiFetch(
    `/auth/mfa/factors/${encodeURIComponent(factorId)}/verification`,
    z
      .object({
        verified: z.literal(true),
        access_token: z.null(),
        recovery_codes: z
          .array(z.string().min(1))
          .length(10)
          .nullable()
          .default(null),
      })
      .strict(),
    {
      method: "POST",
      body: JSON.stringify({ code }),
      refreshOnUnauthorized: false,
    },
  );
}
export function removeMfa(factorId: string) {
  return apiFetch(
    `/auth/mfa/factors/${encodeURIComponent(factorId)}`,
    z.null(),
    { method: "DELETE", refreshOnUnauthorized: false },
  );
}

export function cancelMfaEnrollment(factorId: string) {
  return apiFetch(
    `/auth/mfa/factors/${encodeURIComponent(factorId)}?unverified_only=true`,
    z.null(),
    { method: "DELETE", refreshOnUnauthorized: false },
  );
}

/** Replaces the signed-in account's recovery codes (cloud only; requires aal2). */
export function createRecoveryCodes(password: string) {
  const schema = z
    .object({ recovery_codes: z.array(z.string().min(1)).length(10) })
    .strict();
  return apiFetch("/auth/mfa/recovery-codes", schema, {
    method: "POST",
    body: JSON.stringify({ password }),
    cache: "no-store",
    refreshOnUnauthorized: false,
  });
}

/** Removes all two-step devices with password and one unused recovery code (cloud only). */
export function redeemRecoveryCode(password: string, code: string) {
  const schema = z.object({ removed: z.literal(true) }).strict();
  return apiFetch("/auth/mfa/recovery-code", schema, {
    method: "POST",
    body: JSON.stringify({ password, code }),
    cache: "no-store",
    refreshOnUnauthorized: false,
  });
}

/** Starts or reads a lost-device wait (cloud only). */
export function requestLostDevice(password: string) {
  const schema = z
    .object({
      state: z.enum(["sent", "waiting", "ready"]),
      ready_at: z.iso.datetime({ offset: true }).nullable().default(null),
    })
    .strict();
  return apiFetch("/auth/mfa/lost-device", schema, {
    method: "POST",
    body: JSON.stringify({ password }),
    cache: "no-store",
    refreshOnUnauthorized: false,
  });
}

/** Confirms a lost-device email link (cloud only; signed out or signed in). */
export function confirmLostDevice(tokenHash: string, signal?: AbortSignal) {
  const schema = z
    .object({ ready_at: z.iso.datetime({ offset: true }) })
    .strict();
  return apiFetch("/auth/mfa/lost-device/confirm", schema, {
    method: "POST",
    body: JSON.stringify({ token_hash: tokenHash }),
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

/** Stops an open lost-device wait from an admitted session (cloud only). */
export function stopLostDevice() {
  return apiFetch("/auth/mfa/lost-device/stop", z.null(), {
    method: "POST",
    cache: "no-store",
    refreshOnUnauthorized: false,
  });
}
