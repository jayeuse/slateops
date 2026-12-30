"use client";

import { lazy, Suspense, useState } from "react";

import type { MfaFlow } from "@/components/mfa-flow";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  formatWorkspaceDateTime,
  type WorkspaceRegion,
} from "@/lib/date-time-display";

const RecoveryCodesCard = lazy(() =>
  import("@/components/mfa-recovery/recovery-codes-card").then((module) => ({
    default: module.RecoveryCodesCard,
  })),
);

/** Workspace-local when the workspace region is known; else this device's zone. */
function requirementDate(value: string, region: WorkspaceRegion | undefined) {
  if (region)
    return formatWorkspaceDateTime(value, region, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}
function utcTitle(value: string) {
  return (
    new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(value)) + " UTC"
  );
}

export function MfaPresentation({
  flow,
  gate = false,
  cloud = false,
  region,
  onLostDevice,
}: {
  flow: MfaFlow;
  gate?: boolean;
  cloud?: boolean;
  /** The workspace region; absent before two-step verification completes. */
  region?: WorkspaceRegion;
  /** Opens the cloud lost-device steps from the sign-in gate. */
  onLostDevice?: () => void;
}) {
  const [code, setCode] = useState("");
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const verified = flow.status?.factors.find(
    (entry) => entry.factor_type === "totp" && entry.status === "verified",
  );
  const factorId = flow.credentials?.id ?? verified?.id;
  const ready =
    flow.status?.assurance_level === "aal2" &&
    verified !== undefined &&
    flow.credentials === null;
  const showingCodes = flow.recoveryCodes !== null;
  const step = ready || showingCodes ? 3 : factorId ? 2 : 1;
  const requirement = flow.status?.policy_required ? flow.status : null;
  return (
    <div className="flex min-w-0 flex-col gap-4 py-2">
      <Progress
        value={step}
        max={3}
        aria-label="Two-step verification setup progress"
      />
      <p className="text-muted-foreground text-sm">
        Step {step} of 3 · Authenticator app
      </p>
      {requirement && (
        <div className="min-w-0 space-y-3">
          {(requirement.required_since || requirement.enrollment_deadline) && (
            <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
              {requirement.required_since && (
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Required since</dt>
                  <dd className="mt-1 break-words tabular-nums">
                    <time
                      dateTime={requirement.required_since}
                      title={utcTitle(requirement.required_since)}
                    >
                      {requirementDate(requirement.required_since, region)}
                    </time>
                  </dd>
                </div>
              )}
              {requirement.enrollment_deadline && (
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Set up by</dt>
                  <dd className="mt-1 break-words tabular-nums">
                    <time
                      dateTime={requirement.enrollment_deadline}
                      title={utcTitle(requirement.enrollment_deadline)}
                    >
                      {requirementDate(requirement.enrollment_deadline, region)}
                    </time>
                  </dd>
                </div>
              )}
            </dl>
          )}
          {!verified && (
            <Alert role="note" variant="warning">
              {requirement.required
                ? "Two-step verification is required now. Set up an authenticator app to continue."
                : "Set up an authenticator app before the date above. You can keep working until then."}
            </Alert>
          )}
        </div>
      )}
      {flow.error && (
        <Alert
          role="alert"
          variant="destructive"
          reference={flow.errorReference}
        >
          {flow.error}
          {flow.status === null && (
            <Button
              className="mt-3"
              variant="outline"
              disabled={flow.pending}
              onClick={() => void flow.refresh()}
            >
              Try again
            </Button>
          )}
        </Alert>
      )}
      {showingCodes ? (
        <Suspense fallback={null}>
          <RecoveryCodesCard
            codes={flow.recoveryCodes!}
            onDone={flow.acknowledgeRecoveryCodes}
          />
        </Suspense>
      ) : flow.status === null ? (
        <p role="status">
          {flow.pending
            ? "Loading two-step verification…"
            : "Two-step verification settings are unavailable."}
        </p>
      ) : ready ? (
        <>
          <h3 className="font-semibold">Authenticator verified</h3>
          <p className="text-muted-foreground text-sm">
            {cloud
              ? "Your authenticator protects this account. If you lose it, use one of your recovery codes."
              : "Your authenticator protects this account. If you lose it, contact your administrator for recovery."}
          </p>
          {!gate &&
            (confirmRemoval ? (
              <div className="flex flex-col gap-3">
                <p>Removing this authenticator signs you out on all devices.</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmRemoval(false)}
                    disabled={flow.pending}
                  >
                    Keep authenticator
                  </Button>
                  <DisabledReason
                    stable
                    reason={
                      flow.pending && flow.running !== "remove"
                        ? "Wait for two-step settings to load."
                        : null
                    }
                  >
                    <Button
                      variant="destructive"
                      onClick={() => void flow.removeVerified(verified.id)}
                      disabled={flow.pending && flow.running !== "remove"}
                      pending={flow.running === "remove"}
                      pendingLabel="Removing…"
                    >
                      Remove and sign out
                    </Button>
                  </DisabledReason>
                </div>
              </div>
            ) : (
              <Button variant="outline" onClick={() => setConfirmRemoval(true)}>
                Remove authenticator
              </Button>
            ))}
          {!gate && (
            <Button onClick={flow.cancel}>Close two-step settings</Button>
          )}
        </>
      ) : factorId ? (
        <>
          <h3 className="font-semibold">Verify your authenticator</h3>
          {flow.credentials && (
            <div
              data-mfa-credential
              className="flex flex-col items-center gap-3"
            >
              <p className="text-muted-foreground text-sm">
                Scan this code with your authenticator app, or enter the setup
                key.
              </p>
              {/* SVG stays an image document; it cannot execute in the page. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="size-48 max-w-full rounded-md bg-white p-2"
                alt="Authenticator QR code"
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(flow.credentials.totp.qr_code)}`}
              />
              <Field>
                <FieldLabel>Setup key</FieldLabel>
                <code className="rounded-md border px-3 py-2 text-sm break-all">
                  {flow.credentials.totp.secret}
                </code>
              </Field>
            </div>
          )}
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (/^\d{6}$/.test(code) && !flow.pending) {
                void flow.verify(factorId, code);
                setCode("");
              }
            }}
          >
            <Field data-mfa-credential>
              <FieldLabel htmlFor={gate ? "gate-mfa-code" : "manage-mfa-code"}>
                Verification code
              </FieldLabel>
              <Input
                id={gate ? "gate-mfa-code" : "manage-mfa-code"}
                value={code}
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                onChange={(event) =>
                  setCode(event.currentTarget.value.replace(/\D/g, ""))
                }
                disabled={flow.pending}
              />
            </Field>
            {/* Rules 4 and 6 (TASK-0061): the code clears as soon as it is
                sent, so only a code that is not running says it is missing. */}
            <DisabledReason
              stable
              reason={
                flow.running === "verify"
                  ? null
                  : flow.pending
                    ? "Wait for two-step settings to load."
                    : /^\d{6}$/.test(code)
                      ? null
                      : "Enter the 6-digit code first."
              }
            >
              <Button
                type="submit"
                disabled={flow.pending || !/^\d{6}$/.test(code)}
                pending={flow.running === "verify"}
                pendingLabel="Verifying…"
              >
                Verify code
              </Button>
            </DisabledReason>
          </form>
          {gate && cloud && onLostDevice ? (
            <div className="flex flex-col items-start gap-2">
              {flow.status?.recovery?.state === "sent" ? (
                <Alert role="status" variant="success">
                  Check your email.
                </Alert>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                className="text-action-text px-0 underline underline-offset-4 hover:bg-transparent"
                onClick={() => {
                  setCode("");
                  onLostDevice();
                }}
              >
                Lost your device?
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <h3 className="font-semibold">Authenticator app</h3>
          <p className="text-muted-foreground text-sm">
            {cloud
              ? "Use an authenticator app to generate a code when you sign in. After setup, you get 10 recovery codes in case you lose your device."
              : "Use an authenticator app to generate a code when you sign in. If you lose access, your administrator can help you recover your account."}
          </p>
          <DisabledReason
            stable
            reason={
              flow.pending && flow.running !== "enroll"
                ? "Wait for two-step settings to load."
                : null
            }
          >
            <Button
              disabled={flow.pending && flow.running !== "enroll"}
              pending={flow.running === "enroll"}
              pendingLabel="Setting up…"
              onClick={() => void flow.enroll()}
            >
              Set up authenticator
            </Button>
          </DisabledReason>
        </>
      )}
      {flow.pending && flow.status !== null && (
        <p role="status">Completing your request…</p>
      )}
      {!ready && !showingCodes && !gate && (
        <Button
          variant="ghost"
          onClick={() => {
            setCode("");
            flow.cancel();
          }}
        >
          Cancel
        </Button>
      )}
    </div>
  );
}
