"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import type { WorkspaceRegion } from "@/lib/date-time-display";
import {
  redeemRecoveryCode,
  requestLostDevice,
  type MfaStatus,
} from "@/lib/mfa-api";
import { useErrorText } from "@/lib/use-error-text";
import {
  formatRecoveryCode,
  isValidRecoveryCode,
  lostDeviceErrorMessage,
  recoveryCodeErrorMessage,
  recoveryStateMessage,
} from "./recovery-rules";

type GateView =
  | { step: "menu" }
  | { step: "code" }
  | { step: "email" }
  | { step: "sent" }
  | { step: "wait"; state: "waiting" | "ready"; readyAt: string | null };

/**
 * Cloud-only recovery steps inside the two-step sign-in gate: using a
 * recovery code, starting the 24-hour lost-device email wait, and showing an
 * active waiting or ready state.
 */
export function MfaRecoveryGate({
  status,
  region,
  onRecovered,
  onBack,
  onSignOut,
}: {
  status: MfaStatus;
  region?: WorkspaceRegion;
  onRecovered: () => void;
  onBack: () => void;
  onSignOut: () => void;
}) {
  const initialView: GateView =
    status.recovery?.state === "waiting" || status.recovery?.state === "ready"
      ? {
          step: "wait",
          state: status.recovery.state,
          readyAt: status.recovery.ready_at,
        }
      : { step: "menu" };
  const [view, setView] = useState<GateView>(initialView);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useErrorText();
  const inFlight = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const passwordId = useId();
  const codeId = useId();

  useEffect(() => {
    headingRef.current?.focus();
  }, [view.step]);

  function clearSecrets() {
    setPassword("");
    setCode("");
    setFailure("");
  }

  // A running wait replaces the menu; a recovery code still works meanwhile.
  const effectiveView: GateView =
    view.step !== "code" &&
    (status.recovery?.state === "waiting" || status.recovery?.state === "ready")
      ? {
          step: "wait",
          state: status.recovery.state,
          readyAt: status.recovery.ready_at,
        }
      : view;

  async function submitCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      inFlight.current ||
      pending ||
      !password ||
      !isValidRecoveryCode(code)
    ) {
      return;
    }
    inFlight.current = true;
    setPending(true);
    setFailure("");
    try {
      await redeemRecoveryCode(password, formatRecoveryCode(code));
      clearSecrets();
      onRecovered();
    } catch (error) {
      const expected =
        error instanceof ApiError &&
        (error.status === 400 || error.status === 429);
      setFailure(recoveryCodeErrorMessage(error), expected ? undefined : error);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function submitLostDevice(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || pending || !password) return;
    inFlight.current = true;
    setPending(true);
    setFailure("");
    try {
      const result = await requestLostDevice(password);
      clearSecrets();
      if (result.state === "sent") {
        setView({ step: "sent" });
      } else {
        setView({
          step: "wait",
          state: result.state,
          readyAt: result.ready_at,
        });
        onRecovered();
      }
    } catch (error) {
      const expected =
        error instanceof ApiError &&
        (error.status === 400 ||
          error.status === 409 ||
          error.status === 429 ||
          (error.status === 503 && error.code === "email_not_configured"));
      setFailure(lostDeviceErrorMessage(error), expected ? undefined : error);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  if (effectiveView.step === "wait") {
    return (
      <div className="flex min-w-0 flex-col gap-4 py-2">
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="font-semibold outline-none"
        >
          {effectiveView.state === "ready"
            ? "Device removal is ready"
            : "Device removal scheduled"}
        </h3>
        <Alert
          role="status"
          variant={effectiveView.state === "ready" ? "default" : "warning"}
        >
          {recoveryStateMessage(
            effectiveView.state,
            effectiveView.readyAt,
            region,
          )}
        </Alert>
        <div className="flex flex-wrap gap-2">
          {effectiveView.state === "ready" ? (
            <Button type="button" onClick={onSignOut}>
              Sign in again
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              clearSecrets();
              setView({ step: "code" });
            }}
          >
            Use a recovery code
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              clearSecrets();
              onBack();
            }}
          >
            Back to verification code
          </Button>
        </div>
      </div>
    );
  }

  if (effectiveView.step === "sent") {
    return (
      <div className="flex min-w-0 flex-col gap-4 py-2">
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="font-semibold outline-none"
        >
          Check your email
        </h3>
        <Alert role="status" variant="success">
          Check your email.
        </Alert>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            clearSecrets();
            onBack();
          }}
        >
          Back to verification code
        </Button>
      </div>
    );
  }

  if (effectiveView.step === "code") {
    const codeReady = isValidRecoveryCode(code);
    const reason = pending
      ? null
      : !password && !codeReady
        ? "Enter your password and a 10-character recovery code."
        : !password
          ? "Enter your password first."
          : !codeReady
            ? "Enter a 10-character recovery code."
            : null;
    return (
      <form className="flex min-w-0 flex-col gap-4 py-2" onSubmit={submitCode}>
        <div className="space-y-1">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="font-semibold outline-none"
          >
            Use a recovery code
          </h3>
          <p className="text-muted-foreground text-sm">
            Enter your password and one recovery code. Your two-step devices
            will be removed.
          </p>
        </div>
        {failure ? (
          <Alert
            role="alert"
            variant="destructive"
            reference={failure.reference}
          >
            {failure.message}
          </Alert>
        ) : null}
        <Field data-mfa-credential>
          <FieldLabel htmlFor={passwordId}>Password</FieldLabel>
          <Input
            id={passwordId}
            type="password"
            autoComplete="current-password"
            value={password}
            disabled={pending}
            onChange={(event) => {
              setPassword(event.currentTarget.value);
              setFailure("");
            }}
          />
        </Field>
        <Field data-mfa-credential>
          <FieldLabel htmlFor={codeId}>Recovery code</FieldLabel>
          <Input
            id={codeId}
            value={code}
            autoComplete="off"
            spellCheck={false}
            placeholder="ABCDE-FGHJK"
            className="font-mono"
            disabled={pending}
            onChange={(event) => {
              setCode(formatRecoveryCode(event.currentTarget.value));
              setFailure("");
            }}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <DisabledReason stable reason={reason}>
            <Button
              type="submit"
              disabled={pending || !password || !codeReady}
              pending={pending}
              pendingLabel="Removing device…"
            >
              Remove device
            </Button>
          </DisabledReason>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              clearSecrets();
              setView({ step: "menu" });
            }}
          >
            Back
          </Button>
        </div>
      </form>
    );
  }

  if (effectiveView.step === "email") {
    return (
      <form
        className="flex min-w-0 flex-col gap-4 py-2"
        onSubmit={submitLostDevice}
      >
        <div className="space-y-1">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="font-semibold outline-none"
          >
            I have no code
          </h3>
          <p className="text-muted-foreground text-sm">
            Enter your password. We will email a link to confirm removing your
            device after 24 hours.
          </p>
        </div>
        {failure ? (
          <Alert
            role="alert"
            variant="destructive"
            reference={failure.reference}
          >
            {failure.message}
          </Alert>
        ) : null}
        <Field data-mfa-credential>
          <FieldLabel htmlFor={passwordId}>Password</FieldLabel>
          <Input
            id={passwordId}
            type="password"
            autoComplete="current-password"
            value={password}
            disabled={pending}
            onChange={(event) => {
              setPassword(event.currentTarget.value);
              setFailure("");
            }}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <DisabledReason
            stable
            reason={
              pending ? null : password ? null : "Enter your password first."
            }
          >
            <Button
              type="submit"
              disabled={pending || !password}
              pending={pending}
              pendingLabel="Sending…"
            >
              Send confirmation email
            </Button>
          </DisabledReason>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              clearSecrets();
              setView({ step: "menu" });
            }}
          >
            Back
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 py-2">
      <h3 ref={headingRef} tabIndex={-1} className="font-semibold outline-none">
        Lost your device?
      </h3>
      {status.recovery?.state === "sent" ? (
        <Alert role="status" variant="success">
          Check your email.
        </Alert>
      ) : null}
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            clearSecrets();
            setView({ step: "code" });
          }}
        >
          Use a recovery code
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            clearSecrets();
            setView({ step: "email" });
          }}
        >
          I have no code
        </Button>
      </div>
      <div>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            clearSecrets();
            onBack();
          }}
        >
          Back to verification code
        </Button>
      </div>
    </div>
  );
}
