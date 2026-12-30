"use client";

import { useEffect, useRef, useState } from "react";

import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { SignedOutPanel } from "@/components/signed-out/signed-out-panel";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { confirmLostDevice } from "@/lib/mfa-api";
import { useErrorText } from "@/lib/use-error-text";
import {
  confirmDeviceErrorMessage,
  consumeDeviceRecoveryToken,
  deviceConfirmMessage,
} from "@/components/mfa-recovery/recovery-rules";

const INVALID_LINK_MESSAGE = "This link does not work. Ask for a new one.";

/**
 * Confirmation page for `/auth/device#token_hash=...`. Scrubs the fragment on
 * load and waits for an explicit click on Confirm so mail scanners never start
 * the 24-hour device-removal wait.
 */
export default function DeviceRecoveryConfirmPage() {
  const tokenRef = useRef<string | null>(null);
  const captured = useRef(false);
  const version = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(null);
  const [failure, setFailure] = useErrorText();

  useEffect(() => {
    function capture(replaced: boolean) {
      version.current += 1;
      operation.current?.abort();
      if (
        !captured.current ||
        replaced ||
        window.location.hash ||
        window.location.search
      ) {
        tokenRef.current = consumeDeviceRecoveryToken(
          window.location,
          window.history,
        );
        captured.current = true;
      }
      setHasToken(tokenRef.current !== null);
      setConfirmedAt(null);
      setPending(false);
      setFailure(tokenRef.current ? "" : INVALID_LINK_MESSAGE);
    }
    capture(false);
    setHydrated(true);
    const onHashChange = () => capture(true);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      version.current += 1;
      operation.current?.abort();
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [setFailure]);

  async function confirm() {
    if (pending || !tokenRef.current) return;
    const current = version.current;
    const token = tokenRef.current;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    setFailure("");
    try {
      const result = await confirmLostDevice(token, controller.signal);
      if (current !== version.current || controller.signal.aborted) return;
      tokenRef.current = null;
      setHasToken(false);
      setConfirmedAt(result.ready_at);
    } catch (error) {
      if (current !== version.current || controller.signal.aborted) return;
      const limited = error instanceof ApiError && error.status === 429;
      const invalid =
        error instanceof ApiError &&
        error.status === 400 &&
        error.code === "device_link_invalid";
      if (!limited) {
        tokenRef.current = null;
        setHasToken(false);
      }
      setFailure(
        confirmDeviceErrorMessage(error),
        limited || invalid ? undefined : error,
      );
    } finally {
      if (current === version.current && !controller.signal.aborted)
        setPending(false);
    }
  }

  return (
    <SignedOutFrame>
      <SignedOutPanel
        title="Confirm lost device"
        description={
          confirmedAt
            ? "Your request is confirmed."
            : "Select Confirm to start a wait of 24 hours. After that, your next sign-in with your password removes your two-step device."
        }
        footer={
          <a
            href="/login"
            className="text-action-text inline-flex min-h-11 items-center rounded-sm font-medium underline-offset-4 hover:underline"
          >
            Back to sign in
          </a>
        }
      >
        {!hydrated ? (
          <>
            <span role="status" className="sr-only">
              Preparing confirmation…
            </span>
            <Button className="w-full" disabled>
              Confirm
            </Button>
          </>
        ) : confirmedAt ? (
          <Alert role="status" variant="success">
            {deviceConfirmMessage(confirmedAt)}
          </Alert>
        ) : (
          <div className="flex flex-col gap-4">
            {failure ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={failure.reference}
              >
                {failure.message}
              </Alert>
            ) : null}
            {hasToken ? (
              <Button
                type="button"
                className="w-full"
                pending={pending}
                pendingLabel="Confirming…"
                onClick={() => void confirm()}
              >
                Confirm
              </Button>
            ) : null}
          </div>
        )}
      </SignedOutPanel>
    </SignedOutFrame>
  );
}
