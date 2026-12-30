"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import NotFound from "@/app/not-found";
import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { SignedOutPanel } from "@/components/signed-out/signed-out-panel";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldErrorText,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ReadError } from "@/components/ui/read-error";
import { apiErrorReference } from "@/lib/api-errors";
import {
  getRegistration,
  submitRegistration,
  type RegistrationConfig,
} from "@/lib/auth-api";
import { hasPendingJoinCode } from "@/components/join/join-rules";
import { useErrorText } from "@/lib/use-error-text";

import {
  REGISTRATION_ACCEPTED_TEXT,
  REGISTRATION_ACCEPTED_TITLE,
  REGISTRATION_CLOSED_TEXT,
  REGISTRATION_CLOSED_TITLE,
  REGISTRATION_CODE_HELP,
  isRegistrationUnavailable,
  isSafeTermsUrl,
  registrationFailure,
  registrationPayload,
  validateRegistrationDraft,
  type RegistrationDraft,
  type RegistrationDraftErrors,
} from "./registration-rules";

type LoadState =
  | { status: "loading" }
  | { status: "not_found" }
  | { status: "error"; error: unknown }
  | { status: "ready"; config: RegistrationConfig };

const emptyDraft: RegistrationDraft = {
  email: "",
  name: "",
  code: "",
  acceptedTerms: false,
};

export function RegistrationScreen() {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [retrying, setRetrying] = useState(false);
  const [draft, setDraft] = useState<RegistrationDraft>(emptyDraft);
  const [fieldErrors, setFieldErrors] = useState<RegistrationDraftErrors>({});
  const [submitFailure, setSubmitFailure] = useErrorText();
  const [pending, setPending] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [closedBySubmit, setClosedBySubmit] = useState(false);
  const acceptedRef = useRef<HTMLDivElement>(null);
  const focusAfterSubmitRef = useRef<string | null>(null);
  const activeRequestRef = useRef<AbortController | null>(null);

  const loadConfig = useCallback(
    async (isRetry = false, replaceOnError = false): Promise<boolean> => {
      activeRequestRef.current?.abort();
      const controller = new AbortController();
      activeRequestRef.current = controller;
      if (isRetry) setRetrying(true);
      try {
        const config = await getRegistration(controller.signal);
        if (controller.signal.aborted) return false;
        setLoad({ status: "ready", config });
        if (config.mode === "closed") setClosedBySubmit(true);
        return true;
      } catch (error) {
        if (controller.signal.aborted) return false;
        if (isRegistrationUnavailable(error)) {
          setLoad({ status: "not_found" });
        } else {
          setLoad((current) =>
            current.status === "ready" && !replaceOnError
              ? current
              : { status: "error", error },
          );
        }
        return false;
      } finally {
        if (!controller.signal.aborted) setRetrying(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadConfig();
    return () => activeRequestRef.current?.abort();
  }, [loadConfig]);

  useEffect(() => {
    if (accepted) {
      acceptedRef.current?.focus();
    }
  }, [accepted]);

  useEffect(() => {
    if (!pending && focusAfterSubmitRef.current) {
      const targetId = focusAfterSubmitRef.current;
      focusAfterSubmitRef.current = null;
      document.getElementById(targetId)?.focus();
    }
  }, [pending]);

  if (load.status === "not_found") {
    return <NotFound />;
  }

  if (load.status === "error") {
    return (
      <SignedOutFrame>
        <SignedOutPanel
          title="Create an account"
          description="Create your Slate Operations account."
          footer={
            <>
              Already have an account?{" "}
              <a
                className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
                href="/login"
              >
                Sign in
              </a>
            </>
          }
        >
          <ReadError
            message="Registration could not be loaded."
            reference={apiErrorReference(load.error)}
            retrying={retrying}
            onRetry={() => void loadConfig(true)}
          />
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  if (load.status === "loading") {
    return (
      <SignedOutFrame busy>
        <SignedOutPanel
          title="Create an account"
          description="Create your Slate Operations account."
          contentHidden
          footer={
            <>
              Already have an account?{" "}
              <a
                className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
                href="/login"
              >
                Sign in
              </a>
            </>
          }
        >
          <div className="flex flex-col gap-4" aria-hidden="true">
            <Field>
              <FieldLabel htmlFor="register-email-placeholder">
                Email
              </FieldLabel>
              <FieldControl
                render={<Input id="register-email-placeholder" disabled />}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="register-name-placeholder">
                Your name
              </FieldLabel>
              <FieldControl
                render={<Input id="register-name-placeholder" disabled />}
              />
            </Field>
            <Button className="w-full" disabled>
              Create account
            </Button>
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  const config = load.config;

  if (closedBySubmit || config.mode === "closed") {
    return (
      <SignedOutFrame>
        <SignedOutPanel
          title={REGISTRATION_CLOSED_TITLE}
          description={REGISTRATION_CLOSED_TEXT}
        >
          <Button asChild className="w-full">
            <a href="/login">Sign in</a>
          </Button>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  if (accepted) {
    return (
      <SignedOutFrame>
        <SignedOutPanel
          title={REGISTRATION_ACCEPTED_TITLE}
          description={REGISTRATION_ACCEPTED_TEXT}
        >
          <div
            ref={acceptedRef}
            tabIndex={-1}
            role="status"
            className="flex flex-col gap-4 outline-none"
          >
            <p className="text-muted-foreground text-sm">
              If nothing arrives, you possibly have an account.{" "}
              <a
                className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
                href="/login"
              >
                Sign in
              </a>{" "}
              or{" "}
              <a
                className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
                href="/auth/recovery"
              >
                recover your password
              </a>
              .
            </p>
            {hasPendingJoinCode() ? (
              <p className="text-muted-foreground text-sm">
                After you make your account, open the invite link again.
              </p>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => {
                setAccepted(false);
                setDraft((current) => ({ ...current, email: "" }));
                setFieldErrors({});
                setSubmitFailure("");
              }}
            >
              Use another email
            </Button>
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  const terms =
    config.terms && isSafeTermsUrl(config.terms.url) ? config.terms : null;

  function focusFirstInvalid(errors: RegistrationDraftErrors) {
    const order: [keyof RegistrationDraftErrors, string][] = [
      ["email", "register-email"],
      ["name", "register-name"],
      ["code", "register-code"],
      ["acceptedTerms", "register-terms"],
    ];
    const target = order.find(([key]) => Boolean(errors[key]));
    if (target) document.getElementById(target[1])?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const errors = validateRegistrationDraft(draft, config);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirstInvalid(errors);
      return;
    }
    setSubmitFailure("");
    setPending(true);
    try {
      await submitRegistration(registrationPayload(draft, config));
      setAccepted(true);
    } catch (error) {
      const failure = registrationFailure(error);
      if (failure.kind === "closed") {
        setClosedBySubmit(true);
        void loadConfig();
        return;
      }
      if (failure.kind === "code_invalid") {
        setFieldErrors({ code: failure.message });
        focusAfterSubmitRef.current = "register-code";
        return;
      }
      setSubmitFailure(
        failure.message,
        failure.reportReference ? error : undefined,
      );
      if (failure.kind === "terms_changed") {
        setDraft((current) => ({ ...current, acceptedTerms: false }));
        const reloaded = await loadConfig(false, true);
        if (reloaded) focusAfterSubmitRef.current = "register-terms";
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <SignedOutFrame>
      <SignedOutPanel
        title="Create an account"
        description="Create your Slate Operations account."
        footer={
          <>
            Already have an account?{" "}
            <a
              className="text-action-text rounded-sm font-medium underline-offset-4 hover:underline"
              href="/login"
            >
              Sign in
            </a>
          </>
        }
      >
        {submitFailure ? (
          <Alert
            role="alert"
            variant="destructive"
            reference={submitFailure.reference}
          >
            {submitFailure.message}
          </Alert>
        ) : null}
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => void submit(event)}
        >
          <Field invalid={Boolean(fieldErrors.email)}>
            <FieldLabel htmlFor="register-email">Email</FieldLabel>
            <FieldControl
              render={
                <Input
                  id="register-email"
                  type="email"
                  autoComplete="email"
                  required
                  disabled={pending}
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={
                    fieldErrors.email ? "register-email-error" : undefined
                  }
                  value={draft.email}
                  onChange={(event) => {
                    const email = event.target.value;
                    setDraft((current) => ({ ...current, email }));
                    setFieldErrors((current) => ({
                      ...current,
                      email: undefined,
                    }));
                  }}
                />
              }
            />
            {fieldErrors.email ? (
              <FieldError match id="register-email-error">
                {fieldErrors.email}
              </FieldError>
            ) : null}
          </Field>

          <Field invalid={Boolean(fieldErrors.name)}>
            <FieldLabel htmlFor="register-name">Your name</FieldLabel>
            <FieldControl
              render={
                <Input
                  id="register-name"
                  type="text"
                  autoComplete="name"
                  maxLength={200}
                  required
                  disabled={pending}
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={
                    fieldErrors.name ? "register-name-error" : undefined
                  }
                  value={draft.name}
                  onChange={(event) => {
                    const name = event.target.value;
                    setDraft((current) => ({ ...current, name }));
                    setFieldErrors((current) => ({
                      ...current,
                      name: undefined,
                    }));
                  }}
                />
              }
            />
            {fieldErrors.name ? (
              <FieldError match id="register-name-error">
                {fieldErrors.name}
              </FieldError>
            ) : null}
          </Field>

          {config.mode === "code" ? (
            <Field invalid={Boolean(fieldErrors.code)}>
              <FieldLabel htmlFor="register-code">Code</FieldLabel>
              <FieldControl
                render={
                  <Input
                    id="register-code"
                    type="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    required
                    disabled={pending}
                    aria-invalid={Boolean(fieldErrors.code)}
                    aria-describedby={
                      fieldErrors.code
                        ? "register-code-help register-code-error"
                        : "register-code-help"
                    }
                    value={draft.code}
                    onChange={(event) => {
                      const code = event.target.value;
                      setDraft((current) => ({ ...current, code }));
                      setFieldErrors((current) => ({
                        ...current,
                        code: undefined,
                      }));
                    }}
                  />
                }
              />
              <FieldDescription id="register-code-help">
                {REGISTRATION_CODE_HELP}
              </FieldDescription>
              {fieldErrors.code ? (
                <FieldError match id="register-code-error">
                  {fieldErrors.code}
                </FieldError>
              ) : null}
            </Field>
          ) : null}

          {terms ? (
            <div className="flex flex-col gap-1">
              <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 xl:min-h-8">
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm xl:min-h-8">
                  <Checkbox
                    id="register-terms"
                    checked={draft.acceptedTerms}
                    disabled={pending}
                    aria-invalid={Boolean(fieldErrors.acceptedTerms)}
                    aria-describedby={
                      fieldErrors.acceptedTerms
                        ? "register-terms-error"
                        : undefined
                    }
                    onCheckedChange={(checked) => {
                      setDraft((current) => ({
                        ...current,
                        acceptedTerms: checked === true,
                      }));
                      setFieldErrors((current) => ({
                        ...current,
                        acceptedTerms: undefined,
                      }));
                    }}
                  />
                  <span>I accept the terms</span>
                </label>
                <a
                  href={terms.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-action-text inline-flex min-h-11 items-center rounded-sm text-sm font-medium underline-offset-4 hover:underline xl:min-h-8"
                >
                  Read the terms
                </a>
              </div>
              {fieldErrors.acceptedTerms ? (
                <FieldErrorText id="register-terms-error">
                  {fieldErrors.acceptedTerms}
                </FieldErrorText>
              ) : null}
            </div>
          ) : null}

          <Button
            className="w-full"
            pending={pending}
            pendingLabel="Creating account…"
          >
            Create account
          </Button>
        </form>
      </SignedOutPanel>
    </SignedOutFrame>
  );
}
