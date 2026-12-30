"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import NotFound from "@/app/not-found";
import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { SignedOutPanel } from "@/components/signed-out/signed-out-panel";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ReadError } from "@/components/ui/read-error";
import { Skeleton } from "@/components/ui/skeleton";
import { workspaceStartRoute } from "@/components/workspace-start";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  getAuthMe,
  getRegistration,
  joinWithCode,
  previewJoin,
  probeEmailConfirmationSession,
  selectOrganization,
  signOut,
  type JoinOrganizationPreview,
  type RegistrationMode,
} from "@/lib/auth-api";
import { setCurrentOrganizationId } from "@/lib/organization-context";

import {
  INVALID_LINK_MESSAGE,
  INVALID_LINK_TITLE,
  classifyJoinFailure,
  clearPendingJoinCode,
  consumePendingJoinCode,
  isSafeLogoUrl,
  joinDecisionCopy,
  joinWaitingMessage,
  organizationInitials,
} from "./join-rules";

type Viewer =
  { status: "signed_out" } | { status: "signed_in"; accountLabel: string };

type ScreenState =
  | { status: "loading" }
  | { status: "not_found" }
  | { status: "invalid" }
  | { status: "error"; message: string; reference?: string }
  | {
      status: "ready";
      code: string;
      preview: JoinOrganizationPreview;
      viewer: Viewer;
      registrationMode: RegistrationMode | null;
    }
  | { status: "waiting"; organizationName: string }
  | { status: "invited"; organizationName: string };

function OrganizationMark({
  name,
  logoUrl,
}: {
  name: string;
  logoUrl: string | null;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const safeUrl = isSafeLogoUrl(logoUrl) ? logoUrl : null;
  if (safeUrl && failedUrl !== safeUrl) {
    return (
      <img
        src={safeUrl}
        alt=""
        className="border-border size-11 shrink-0 rounded-lg border object-cover"
        onError={() => setFailedUrl(safeUrl)}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className="bg-accent text-accent-foreground grid size-11 shrink-0 place-items-center rounded-lg text-sm font-semibold"
    >
      {organizationInitials(name)}
    </div>
  );
}

export function JoinScreen() {
  const router = useRouter();
  const [state, setState] = useState<ScreenState>({ status: "loading" });
  const [code, setCode] = useState<string | null>(null);
  const [codeVersion, setCodeVersion] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [actionError, setActionError] = useState<{
    message: string;
    reference?: string;
  } | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef<AbortController | null>(null);

  const loadPreview = useCallback(
    async (pendingCode: string | null, isRetry = false) => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      if (isRetry) setRetrying(true);
      setActionError(null);
      try {
        // Check deployment mode first so on-premise never hits /api/auth/join*.
        let registrationMode: RegistrationMode | null = null;
        try {
          const config = await getRegistration(controller.signal);
          registrationMode = config.mode;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.status === 404) {
            clearPendingJoinCode();
            setState({ status: "not_found" });
            return;
          }
          // Non-404 registration errors still let the preview run below.
        }
        if (controller.signal.aborted) return;

        if (!pendingCode) {
          clearPendingJoinCode();
          setState({ status: "invalid" });
          return;
        }

        const [preview, sessionResult] = await Promise.all([
          previewJoin(pendingCode, controller.signal),
          probeEmailConfirmationSession(controller.signal).catch(() => ({
            authenticated: false as const,
          })),
        ]);
        if (controller.signal.aborted) return;

        let viewer: Viewer = { status: "signed_out" };
        if (sessionResult.authenticated && !sessionResult.setup_required) {
          try {
            const me = await getAuthMe(controller.signal);
            if (controller.signal.aborted) return;
            viewer = {
              status: "signed_in",
              accountLabel: me.email?.trim() || me.username,
            };
          } catch {
            if (controller.signal.aborted) return;
            viewer = { status: "signed_out" };
          }
        }

        if (viewer.status === "signed_in" && preview.state === "waiting") {
          clearPendingJoinCode();
          setState({
            status: "waiting",
            organizationName: preview.organization.name,
          });
          return;
        }
        if (viewer.status === "signed_in" && preview.state === "invited") {
          clearPendingJoinCode();
          setState({
            status: "invited",
            organizationName: preview.organization.name,
          });
          return;
        }

        setState({
          status: "ready",
          code: pendingCode,
          preview,
          viewer,
          registrationMode,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const failure = classifyJoinFailure(error);
        if (failure.clearCode) clearPendingJoinCode();
        if (failure.kind === "not_found") {
          setState({ status: "not_found" });
          return;
        }
        if (failure.kind === "invalid") {
          setState({ status: "invalid" });
          return;
        }
        setState({
          status: "error",
          message: failure.message,
          reference: apiErrorReference(error),
        });
      } finally {
        if (!controller.signal.aborted) setRetrying(false);
      }
    },
    [],
  );

  useEffect(() => {
    const capture = (isHashChange: boolean) => {
      if (isHashChange) setState({ status: "loading" });
      const captured = consumePendingJoinCode(window.location, window.history);
      setCode(captured);
      setCodeVersion((current) => current + 1);
    };
    capture(false);
    const onHashChange = () => capture(true);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (codeVersion === 0) return;
    void loadPreview(code);
    return () => requestRef.current?.abort();
  }, [code, codeVersion, loadPreview]);

  useEffect(() => {
    if (
      state.status === "waiting" ||
      state.status === "invited" ||
      state.status === "invalid"
    ) {
      outcomeRef.current?.focus();
    }
  }, [state.status]);

  async function openJoinedOrganization(orgId: string) {
    try {
      await selectOrganization(orgId);
    } catch {
      // A gated organization opens its gate in the workspace.
    }
    setCurrentOrganizationId(orgId);
    router.replace(await workspaceStartRoute());
  }

  async function submitJoin() {
    if (state.status !== "ready" || actionPending || switchingAccount) return;
    setActionPending(true);
    setActionError(null);
    try {
      const answer = await joinWithCode(state.code);
      if (
        (answer.result === "joined" || answer.result === "member") &&
        answer.organization_id
      ) {
        clearPendingJoinCode();
        await openJoinedOrganization(answer.organization_id);
        return;
      }
      if (answer.result === "waiting") {
        clearPendingJoinCode();
        setState({
          status: "waiting",
          organizationName: state.preview.organization.name,
        });
        return;
      }
      if (answer.result === "invited") {
        clearPendingJoinCode();
        setState({
          status: "invited",
          organizationName: state.preview.organization.name,
        });
      }
    } catch (error) {
      const failure = classifyJoinFailure(error);
      if (failure.clearCode) clearPendingJoinCode();
      if (failure.kind === "not_found") {
        setState({ status: "not_found" });
        return;
      }
      if (failure.kind === "invalid") {
        setState({ status: "invalid" });
        return;
      }
      if (failure.kind === "signed_out") {
        setState((current) =>
          current.status === "ready"
            ? { ...current, viewer: { status: "signed_out" } }
            : current,
        );
        return;
      }
      setActionError({
        message: failure.message,
        reference: apiErrorReference(error),
      });
    } finally {
      setActionPending(false);
    }
  }

  async function switchAccount() {
    if (switchingAccount || actionPending) return;
    setSwitchingAccount(true);
    setActionError(null);
    try {
      await signOut();
      setState((current) =>
        current.status === "ready"
          ? { ...current, viewer: { status: "signed_out" } }
          : current,
      );
      router.push("/login");
    } catch (error) {
      setActionError({
        message: "We could not sign you out. Try again.",
        reference: apiErrorReference(error),
      });
    } finally {
      setSwitchingAccount(false);
    }
  }

  if (state.status === "not_found") {
    return <NotFound />;
  }

  if (state.status === "loading") {
    return (
      <SignedOutFrame busy>
        <SignedOutPanel title="Join an organization" contentHidden>
          <div className="flex flex-col gap-4" aria-hidden="true">
            <Skeleton className="size-11 rounded-lg" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-10 w-full" />
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  if (state.status === "invalid") {
    return (
      <SignedOutFrame>
        <SignedOutPanel
          title={INVALID_LINK_TITLE}
          description={INVALID_LINK_MESSAGE}
        >
          <div
            ref={outcomeRef}
            tabIndex={-1}
            role="status"
            className="flex flex-col gap-3 outline-none"
          >
            <Button asChild className="w-full">
              <a href="/login">Sign in</a>
            </Button>
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  if (state.status === "error") {
    return (
      <SignedOutFrame>
        <SignedOutPanel title="Join an organization">
          <ReadError
            message={state.message}
            reference={state.reference}
            retrying={retrying}
            onRetry={() => void loadPreview(code, true)}
          />
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  if (state.status === "waiting") {
    return (
      <SignedOutFrame>
        <SignedOutPanel title="Request sent">
          <div
            ref={outcomeRef}
            tabIndex={-1}
            role="status"
            className="flex flex-col gap-4 outline-none"
          >
            <p className="text-sm">
              {joinWaitingMessage(state.organizationName)}
            </p>
            <Button asChild variant="outline" className="w-full">
              <a href="/openview">Open Slate Operations</a>
            </Button>
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  if (state.status === "invited") {
    return (
      <SignedOutFrame>
        <SignedOutPanel title={`Join ${state.organizationName}`}>
          <div
            ref={outcomeRef}
            tabIndex={-1}
            role="status"
            className="flex flex-col gap-4 outline-none"
          >
            <p className="text-sm">
              You have an invitation of {state.organizationName}.
            </p>
            <Button asChild className="w-full">
              <a href="/auth/setup">Open invitation</a>
            </Button>
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  const { preview, viewer, registrationMode } = state;
  const copy = joinDecisionCopy(preview);
  const canRegister =
    registrationMode === "open" || registrationMode === "code";

  if (viewer.status === "signed_in" && preview.state === "member") {
    return (
      <SignedOutFrame>
        <SignedOutPanel title={preview.organization.name}>
          <div className="flex flex-col gap-4">
            <OrganizationMark
              name={preview.organization.name}
              logoUrl={preview.organization.logo_url}
            />
            <p className="text-sm">
              You are already in {preview.organization.name}.
            </p>
            {actionError ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={actionError.reference}
              >
                {actionError.message}
              </Alert>
            ) : null}
            <Button
              type="button"
              className="w-full"
              pending={actionPending}
              pendingLabel="Opening…"
              onClick={() => void submitJoin()}
            >
              Open
            </Button>
          </div>
        </SignedOutPanel>
      </SignedOutFrame>
    );
  }

  return (
    <SignedOutFrame>
      <SignedOutPanel title={copy.title}>
        <div className="flex flex-col gap-4">
          <OrganizationMark
            name={preview.organization.name}
            logoUrl={preview.organization.logo_url}
          />
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">{copy.roleLine}</p>
            <p className="text-muted-foreground">{copy.privacyLine}</p>
            {copy.approvalLine ? (
              <p className="text-muted-foreground">{copy.approvalLine}</p>
            ) : null}
          </div>

          {actionError ? (
            <Alert
              role="alert"
              variant="destructive"
              reference={actionError.reference}
            >
              {actionError.message}
            </Alert>
          ) : null}

          {viewer.status === "signed_in" ? (
            <>
              <div className="border-border bg-muted rounded-md border px-3 py-3 text-sm">
                <p className="wrap-anywhere">
                  You join as{" "}
                  <span className="font-medium">{viewer.accountLabel}</span>
                </p>
                <button
                  type="button"
                  disabled={actionPending || switchingAccount}
                  onClick={() => void switchAccount()}
                  className="text-action-text mt-1 inline-flex min-h-11 items-center rounded-sm font-medium underline-offset-4 hover:underline disabled:opacity-50 xl:min-h-8"
                >
                  {switchingAccount ? "Signing out…" : "Use another account"}
                </button>
              </div>
              <Button
                type="button"
                className="w-full"
                pending={actionPending}
                pendingLabel={preview.approval ? "Sending…" : "Joining…"}
                disabled={switchingAccount}
                onClick={() => void submitJoin()}
              >
                {copy.buttonLabel}
              </Button>
            </>
          ) : (
            <div className="flex flex-col gap-3">
              <Button asChild className="w-full">
                <a href="/login">Sign in</a>
              </Button>
              {canRegister ? (
                <>
                  <Button asChild variant="outline" className="w-full">
                    <a href="/register">Create an account</a>
                  </Button>
                  <p className="text-muted-foreground text-sm">
                    After you make your account, open this link again.
                  </p>
                </>
              ) : null}
            </div>
          )}
        </div>
      </SignedOutPanel>
    </SignedOutFrame>
  );
}
