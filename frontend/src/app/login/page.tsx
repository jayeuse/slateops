"use client";

import type { Route } from "next";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { SignedOutPanel } from "@/components/signed-out/signed-out-panel";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { workspaceStartRoute } from "@/components/workspace-start";
import {
  Field as FormField,
  FieldControl,
  FieldLabel,
} from "@/components/ui/field";
import { getRegistration, getSessionStatus, signIn } from "@/lib/auth-api";
import { hasPendingJoinCode } from "@/components/join/join-rules";
import { loginFailureCause, loginFailureMessage } from "@/lib/login-failure";
import { useErrorText } from "@/lib/use-error-text";

/** After a recovery ("password") or an accepted invitation ("invitation"). */
const completedNotices = new Map([
  ["password", "Password set. Sign in."],
  ["invitation", "Your password is set. Sign in with your email or username."],
]);

function PasswordSetNotice() {
  const search = useSearchParams();
  const notice = completedNotices.get(search.get("completed") ?? "");
  return notice ? <Alert variant="success">{notice}</Alert> : null;
}

export default function LoginPage() {
  const router = useRouter();
  // An email address or a username, sent as typed (REQ-0024 addition 6).
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [pending, setPending] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [showRegisterLink, setShowRegisterLink] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function checkSession() {
      try {
        const session = await getSessionStatus(controller.signal);
        if (session.authenticated) {
          const destination = hasPendingJoinCode()
            ? ("/join" as Route)
            : await workspaceStartRoute();
          if (!controller.signal.aborted) router.replace(destination);
        } else if (!controller.signal.aborted) {
          setCheckingSession(false);
        }
      } catch {
        if (!controller.signal.aborted) setCheckingSession(false);
      }
    }
    void checkSession();
    void getRegistration(controller.signal)
      .then((config) => {
        if (
          !controller.signal.aborted &&
          (config.mode === "code" || config.mode === "open")
        )
          setShowRegisterLink(true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [router]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const session = await signIn(login, password);
      if (session.setup_required) {
        setError("Finish setup using the link in your invitation email.");
        return;
      }
      router.push(
        hasPendingJoinCode() ? ("/join" as Route) : await workspaceStartRoute(),
      );
    } catch (error) {
      setError(loginFailureMessage(error), loginFailureCause(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <SignedOutFrame busy={checkingSession}>
      <SignedOutPanel
        title="Welcome back"
        description="Sign in to continue to your workspace."
        contentHidden={checkingSession}
        footer={
          <>
            {showRegisterLink
              ? "New to Slate Operations?"
              : "First deployment?"}{" "}
            <a
              className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
              href={showRegisterLink ? "/register" : "/setup"}
            >
              {showRegisterLink ? "Create an account" : "Read the setup guide"}
            </a>
          </>
        }
      >
        <Suspense fallback={null}>
          <PasswordSetNotice />
        </Suspense>
        {error && (
          <Alert
            role="alert"
            variant="destructive"
            reference={errorFailure?.reference}
          >
            {error}
          </Alert>
        )}
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <FormField>
            <FieldLabel htmlFor="login">Email or username</FieldLabel>
            <FieldControl
              render={
                <Input
                  id="login"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                  value={login}
                  onChange={(event) => setLogin(event.target.value)}
                />
              }
            />
          </FormField>
          <FormField>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <FieldControl
              render={
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  minLength={12}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              }
            />
            <a
              className="text-action-text inline-flex min-h-11 items-center self-start rounded-sm text-sm font-medium underline-offset-4 hover:underline xl:min-h-6"
              href="/auth/recovery"
            >
              Forgot password?
            </a>
          </FormField>
          <Button
            className="w-full"
            pending={pending}
            pendingLabel="Signing in…"
          >
            Sign in
          </Button>
        </form>
      </SignedOutPanel>
    </SignedOutFrame>
  );
}
