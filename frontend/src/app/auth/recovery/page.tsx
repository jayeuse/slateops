"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { SignedOutPanel } from "@/components/signed-out/signed-out-panel";
import {
  PasswordRulesList,
  usePasswordRules,
} from "@/components/password-rules";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { completeRecovery, requestRecovery } from "@/lib/auth-api";
import {
  isEmailNotConfigured,
  recoveryRequestFailureMessage,
} from "@/lib/email-setup";
import {
  consumeRecoveryToken,
  passwordsMatch,
  retainRecoveryToken,
} from "@/lib/recovery-token";
import { hasValidPasswordLength } from "@/lib/password-change";
import { passwordRuleFailure } from "@/lib/password-rules";
import { useErrorText } from "@/lib/use-error-text";

export default function RecoveryPage() {
  const router = useRouter();
  const [recoveryToken, setRecoveryToken] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [passwordLengthInvalid, setPasswordLengthInvalid] = useState(false);
  const rules = usePasswordRules(recoveryToken !== null);
  const [passwordRuleError, setPasswordRuleError] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [requested, setRequested] = useState(false);
  // Each form has its own error, so a new link does not carry the other one.
  const [requestFailure, setRequestFailure] = useErrorText();
  const [completionFailure, setCompletionFailure] = useErrorText();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    function captureInitialLink() {
      const captured = consumeRecoveryToken(window.location, window.history);
      setRecoveryToken((current) => retainRecoveryToken(current, captured));
    }
    function captureNewLink() {
      setRecoveryToken(consumeRecoveryToken(window.location, window.history));
    }
    captureInitialLink();
    setHydrated(true);
    window.addEventListener("hashchange", captureNewLink);
    return () => {
      window.removeEventListener("hashchange", captureNewLink);
    };
  }, []);

  async function submitRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setRequested(false);
    setRequestFailure("");
    setPending(true);
    try {
      await requestRecovery(email);
      setRequested(true);
    } catch (failure) {
      setRequestFailure(
        recoveryRequestFailureMessage(failure),
        // Email not set up is a known state, not a failure to report (DEC-0042).
        isEmailNotConfigured(failure) ? undefined : failure,
      );
    } finally {
      setPending(false);
    }
  }

  async function submitCompletion(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !recoveryToken) return;
    if (rules) {
      setPasswordLengthInvalid(false);
      const failure = passwordRuleFailure(rules, password);
      setPasswordRuleError(failure ?? "");
      if (failure) {
        document.getElementById("password")?.focus();
        return;
      }
    } else {
      const validPasswordLength = hasValidPasswordLength(password);
      setPasswordLengthInvalid(!validPasswordLength);
      if (!validPasswordLength) {
        document.getElementById("password")?.focus();
        return;
      }
    }
    const matches = passwordsMatch(password, confirmation);
    setMismatch(!matches);
    if (!matches) {
      document.getElementById("confirmation")?.focus();
      return;
    }
    setCompletionFailure("");
    setPending(true);
    try {
      await completeRecovery(recoveryToken, password);
      router.replace("/login?completed=password");
    } catch (failure) {
      setCompletionFailure(
        "We could not reset your password. Check the requirements and try again.",
        failure,
      );
    } finally {
      setPending(false);
    }
  }

  const completingRecovery = recoveryToken !== null;

  return (
    <SignedOutFrame>
      <SignedOutPanel
        title={completingRecovery ? "Choose a new password" : "Reset password"}
        description={
          completingRecovery
            ? "Choose a strong password for your Slate Operations account."
            : "Enter your email to get recovery instructions."
        }
        footer={
          <>
            Remembered your password?{" "}
            <a
              className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
              href="/login"
            >
              Return to sign in
            </a>
          </>
        }
      >
        {!hydrated ? (
          <>
            <span role="status" className="sr-only">
              Preparing password recovery…
            </span>
            <div aria-hidden="true" className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="email">Email</FieldLabel>
                <FieldControl render={<Input id="email" disabled />} />
              </Field>
              <Button className="w-full" disabled>
                Request recovery
              </Button>
            </div>
          </>
        ) : completingRecovery ? (
          <>
            {completionFailure ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={completionFailure.reference}
              >
                {completionFailure.message}
              </Alert>
            ) : null}
            <form className="flex flex-col gap-4" onSubmit={submitCompletion}>
              <Field
                invalid={
                  rules ? Boolean(passwordRuleError) : passwordLengthInvalid
                }
              >
                <FieldLabel htmlFor="password">New password</FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id="password"
                      autoFocus
                      aria-invalid={
                        rules
                          ? Boolean(passwordRuleError)
                          : passwordLengthInvalid
                      }
                      aria-describedby={
                        (
                          rules
                            ? Boolean(passwordRuleError)
                            : passwordLengthInvalid
                        )
                          ? "password-requirements password-error"
                          : "password-requirements"
                      }
                      autoComplete="new-password"
                      type="password"
                      minLength={rules ? undefined : 12}
                      maxLength={rules ? undefined : 128}
                      required
                      disabled={pending}
                      value={password}
                      onChange={(event) => {
                        setPassword(event.target.value);
                        setPasswordRuleError("");
                        setPasswordLengthInvalid(false);
                      }}
                    />
                  }
                />
                {rules ? (
                  <PasswordRulesList
                    id="password-requirements"
                    rules={rules}
                    password={password}
                  />
                ) : (
                  <FieldDescription id="password-requirements">
                    Use 12 to 128 characters and avoid a common password.
                  </FieldDescription>
                )}
                {rules ? (
                  passwordRuleError ? (
                    <FieldError match id="password-error">
                      {passwordRuleError}
                    </FieldError>
                  ) : null
                ) : passwordLengthInvalid ? (
                  <FieldError match id="password-error">
                    Use a password between 12 and 128 characters.
                  </FieldError>
                ) : null}
              </Field>
              <Field invalid={mismatch}>
                <FieldLabel htmlFor="confirmation">
                  Confirm new password
                </FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id="confirmation"
                      aria-invalid={mismatch}
                      aria-describedby={
                        mismatch ? "confirmation-error" : undefined
                      }
                      autoComplete="new-password"
                      type="password"
                      minLength={rules ? undefined : 12}
                      required
                      disabled={pending}
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  }
                />
                {mismatch ? (
                  <FieldError match id="confirmation-error">
                    Passwords must match.
                  </FieldError>
                ) : null}
              </Field>
              <Button
                className="w-full"
                pending={pending}
                pendingLabel="Saving…"
              >
                Reset password
              </Button>
            </form>
          </>
        ) : (
          <>
            {requested ? (
              <Alert role="status" variant="success">
                If an account matches that email, we will send recovery
                instructions.
              </Alert>
            ) : null}
            {requestFailure ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={requestFailure.reference}
              >
                {requestFailure.message}
              </Alert>
            ) : null}
            <form className="flex flex-col gap-4" onSubmit={submitRequest}>
              <Field>
                <FieldLabel htmlFor="email">Email</FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id="email"
                      type="email"
                      autoFocus
                      autoComplete="email"
                      required
                      disabled={pending}
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  }
                />
              </Field>
              <Button
                className="w-full"
                pending={pending}
                pendingLabel="Requesting…"
              >
                Request recovery
              </Button>
            </form>
          </>
        )}
      </SignedOutPanel>
    </SignedOutFrame>
  );
}
