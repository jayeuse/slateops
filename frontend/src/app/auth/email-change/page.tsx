"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MailCheck } from "lucide-react";
import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { consumeActionToken } from "@/lib/action-token";
import {
  completeEmailChange,
  probeEmailConfirmationSession,
  signOut,
} from "@/lib/auth-api";
import { emailChangeFailure } from "@/lib/email-change-failure";
import { useErrorText } from "@/lib/use-error-text";

type Context = "checking" | "signed-out" | "occupied" | "unavailable";
const invalidLink =
  "This email confirmation link is missing or invalid. Open the link from your email again.";

export default function EmailChangePage() {
  const router = useRouter();
  const proof = useRef<string | null>(null);
  const captured = useRef(false);
  const version = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const [context, setContext] = useState<Context>("checking");
  const [valid, setValid] = useState(false);
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    async function capture(replaced: boolean) {
      const current = ++version.current;
      operation.current?.abort();
      // Scrub even invalid input before any API request. Strict Mode's second
      // setup retains the already-captured in-memory proof, never URL/storage.
      if (
        !captured.current ||
        replaced ||
        window.location.hash ||
        window.location.search
      ) {
        proof.current = consumeActionToken(
          window.location,
          window.history,
          "email_change",
        );
        captured.current = true;
      }
      setValid(proof.current !== null);
      setError(proof.current ? "" : invalidLink);
      setAcknowledged(false);
      setPending(false);
      setContext("checking");
      const controller = new AbortController();
      operation.current = controller;
      try {
        const session = await probeEmailConfirmationSession(controller.signal);
        if (current === version.current && !controller.signal.aborted)
          setContext(session.authenticated ? "occupied" : "signed-out");
      } catch (failure) {
        if (current === version.current && !controller.signal.aborted) {
          setContext("unavailable");
          setError(
            "The browser sign-in context could not be checked. Reopen the email link when the service is available.",
            failure,
          );
        }
      }
    }
    void capture(false);
    const replace = () => {
      void capture(true);
    };
    window.addEventListener("hashchange", replace);
    return () => {
      version.current += 1;
      operation.current?.abort();
      window.removeEventListener("hashchange", replace);
    };
  }, []);

  async function confirm() {
    if (pending || context !== "signed-out" || !proof.current) return;
    const current = version.current;
    const token = proof.current;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    setError("");
    setAcknowledged(false);
    try {
      const result = await completeEmailChange(token, controller.signal);
      if (current !== version.current || controller.signal.aborted) return;
      proof.current = null;
      setValid(false);
      if (!result.authenticated) setAcknowledged(true);
      else router.replace("/settings#security");
    } catch (failure: unknown) {
      if (current !== version.current || controller.signal.aborted) return;
      const outcome = emailChangeFailure(failure);
      if (outcome.signOutRequired) {
        setContext("occupied");
        setError(outcome.message, failure);
      } else {
        // A failed/unknown one-time command is never replayed, including after 401.
        proof.current = null;
        setValid(false);
        setError(outcome.message, failure);
      }
    } finally {
      if (current === version.current && !controller.signal.aborted)
        setPending(false);
    }
  }

  async function logout() {
    if (pending || context !== "occupied") return;
    const current = version.current;
    setPending(true);
    setError("");
    try {
      await signOut();
      if (current !== version.current) return;
      const session = await probeEmailConfirmationSession();
      if (current !== version.current) return;
      setContext(session.authenticated ? "occupied" : "signed-out");
      if (session.authenticated)
        setError(
          "Sign-out could not be confirmed. The email link has not been used.",
        );
    } catch (failure) {
      if (current === version.current)
        setError(
          "Sign-out could not be confirmed. Try signing out again; the email link has not been used.",
          failure,
        );
    } finally {
      if (current === version.current) setPending(false);
    }
  }

  // Rule 6 (TASK-0061): a blocked Confirm email change says why.
  const confirmBlockedReason = acknowledged
    ? "This link is already confirmed."
    : !valid
      ? "Open the link from your email again."
      : context === "checking"
        ? "Wait for this browser check to finish."
        : context === "unavailable"
          ? "Reopen the email link when the service is back."
          : null;

  return (
    <SignedOutFrame>
      <div className="flex flex-1 flex-col px-4 py-8 sm:py-12">
        <section
          aria-labelledby="email-change-heading"
          className="border-card-edge bg-card rounded-container shadow-card m-auto w-full max-w-md border p-6 sm:p-8"
        >
          <div className="bg-accent text-accent-foreground rounded-concentric mb-6 inline-flex size-12 items-center justify-center [--r-inset:24px] [--r-parent:var(--radius-container)]">
            <MailCheck className="size-6" aria-hidden="true" />
          </div>
          <h1
            id="email-change-heading"
            className="text-2xl font-semibold tracking-tight"
          >
            Confirm email change
          </h1>
          <p className="text-muted-foreground mt-2 text-sm">
            Confirm the links sent to both your current and new email addresses.
            Opening this page alone does not confirm a change.
          </p>
          <div className="mt-6 space-y-4">
            {context === "checking" && (
              <p role="status" className="text-muted-foreground text-sm">
                Checking browser sign-in context…
              </p>
            )}
            {context === "occupied" && (
              <p className="text-sm">
                This browser has a signed-in context. Sign out explicitly to
                continue; no account will be replaced automatically.
              </p>
            )}
            {error && (
              <Alert
                variant="destructive"
                role="alert"
                reference={errorFailure?.reference}
              >
                {error}
              </Alert>
            )}
            {acknowledged && (
              <p role="status" className="text-sm">
                This link was accepted. Confirm the link sent to the other email
                address to finish. You are not signed in by this acknowledgment.
              </p>
            )}
            {context === "occupied" ? (
              <Button
                className="min-h-11 w-full"
                pending={pending}
                pendingLabel="Signing out…"
                onClick={() => {
                  void logout();
                }}
              >
                Sign out to continue
              </Button>
            ) : (
              <DisabledReason stable reason={confirmBlockedReason}>
                <Button
                  className="min-h-11 w-full"
                  aria-label="Confirm email change"
                  disabled={confirmBlockedReason !== null}
                  pending={pending}
                  pendingLabel="Confirming…"
                  onClick={() => {
                    void confirm();
                  }}
                >
                  Confirm email change
                </Button>
              </DisabledReason>
            )}
            <a
              href="/login"
              className="text-muted-foreground hover:text-foreground focus-visible:outline-ring flex min-h-11 items-center justify-center rounded-md text-sm underline focus-visible:outline-2"
            >
              Back to sign in
            </a>
          </div>
        </section>
      </div>
    </SignedOutFrame>
  );
}
