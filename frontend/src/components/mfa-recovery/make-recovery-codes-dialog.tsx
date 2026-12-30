"use client";

import { useId, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { createRecoveryCodes } from "@/lib/mfa-api";
import { useErrorText } from "@/lib/use-error-text";
import { RecoveryCodesCard } from "./recovery-codes-card";
import { createCodesErrorMessage } from "./recovery-rules";

/**
 * Password-gated dialog in Account settings that replaces all recovery codes
 * and shows the new 10 codes once.
 */
export function MakeRecoveryCodesDialog({
  open,
  onOpenChange,
  onCreated,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  finalFocus: () => HTMLElement | false;
}) {
  const passwordId = useId();
  const errorId = useId();
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [passwordWrong, setPasswordWrong] = useState(false);
  const [failure, setFailure] = useErrorText();

  function resetAndClose() {
    setPassword("");
    setCodes(null);
    setPending(false);
    setPasswordWrong(false);
    setFailure("");
    onOpenChange(false);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || pending || !password) return;
    inFlight.current = true;
    setPending(true);
    setPasswordWrong(false);
    setFailure("");
    const currentPassword = password;
    try {
      const result = await createRecoveryCodes(currentPassword);
      setPassword("");
      setCodes(result.recovery_codes);
      onCreated();
    } catch (error) {
      const wrong =
        error instanceof ApiError &&
        error.status === 403 &&
        error.code === "password_incorrect";
      const limited = error instanceof ApiError && error.status === 429;
      setPasswordWrong(wrong);
      setFailure(
        createCodesErrorMessage(error),
        wrong || limited ? undefined : error,
      );
      if (wrong) passwordInputRef.current?.focus();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  const showingCodes = codes !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) resetAndClose();
      }}
    >
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        finalFocus={finalFocus}
      >
        <DialogFrameHeader
          title={<DialogTitle>Make new recovery codes</DialogTitle>}
          description={
            <DialogDescription>
              {showingCodes
                ? "Save these codes now. A reload hides them."
                : "Your old codes stop."}
            </DialogDescription>
          }
          closeLabel="Close recovery codes"
          onClose={() => {
            if (!pending) resetAndClose();
          }}
        />
        {showingCodes ? (
          <RecoveryCodesCard codes={codes} onDone={resetAndClose} />
        ) : (
          <form className="flex flex-col gap-4 py-2" onSubmit={submit}>
            {failure && !passwordWrong ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={failure.reference}
              >
                {failure.message}
              </Alert>
            ) : null}
            <Field invalid={passwordWrong} data-mfa-credential>
              <FieldLabel htmlFor={passwordId}>Password</FieldLabel>
              <Input
                ref={passwordInputRef}
                id={passwordId}
                type="password"
                autoComplete="current-password"
                value={password}
                aria-invalid={passwordWrong}
                aria-describedby={passwordWrong ? errorId : undefined}
                disabled={pending}
                onChange={(event) => {
                  setPassword(event.currentTarget.value);
                  setPasswordWrong(false);
                  setFailure("");
                }}
              />
              {passwordWrong && failure ? (
                <FieldError match id={errorId}>
                  {failure.message}
                </FieldError>
              ) : null}
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={resetAndClose}
              >
                Cancel
              </Button>
              <DisabledReason
                stable
                reason={
                  pending
                    ? null
                    : password
                      ? null
                      : "Enter your password first."
                }
              >
                <Button
                  type="submit"
                  disabled={pending || !password}
                  pending={pending}
                  pendingLabel="Making codes…"
                >
                  Make new codes
                </Button>
              </DisabledReason>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
