import type { MfaStatus } from "@/lib/mfa-api";
import type { StatusTone } from "@/components/ui/status-word";

function hasVerifiedTwoStep(status: MfaStatus): boolean {
  return status.factors.some(
    (factor) => factor.factor_type === "totp" && factor.status === "verified",
  );
}

/** The Two-step row's status word (PD11); On only for a verified authenticator. */
export function twoStepWord(status: MfaStatus | null | undefined): {
  word: string;
  tone: StatusTone;
} {
  // No status means the read failed: a warning, with Retry beside it.
  if (!status) return { word: "Unavailable", tone: "warn" };
  if (hasVerifiedTwoStep(status)) return { word: "On", tone: "flow" };
  return status.policy_required
    ? { word: "Off, required", tone: "warn" }
    : { word: "Off", tone: "muted" };
}

/** Recovery-code count shown beside Two-step in Account settings (cloud + verified device only). */
export function visibleRecoveryCodesLeft(
  cloud: boolean,
  status: MfaStatus | null | undefined,
): number | null {
  if (
    !cloud ||
    !status ||
    !hasVerifiedTwoStep(status) ||
    status.recovery_codes_left === null
  ) {
    return null;
  }
  return status.recovery_codes_left;
}
