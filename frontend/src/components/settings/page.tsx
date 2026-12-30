"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { User } from "lucide-react";
import {
  GuardedWorkspaceLink,
  useWorkspaceNavigationGuard,
  useWorkspaceNavigationRequest,
} from "@/components/workspace-navigation-guard";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { getPasswordRules, isCloud, isServerAdmin } from "@/lib/auth-api";
import { useBeforeUnload } from "@/components/use-before-unload";
import { Button } from "@/components/ui/button";
import { DiscardChangesDialog } from "@/components/ui/confirm-dialog";
import { SaveFooter } from "@/components/ui/save-footer";
import { SettingsRow } from "@/components/ui/settings-row";
import EmailChange from "./components/email-change";
import { IdentitySection } from "./components/identity";
import { MembershipSection } from "./components/membership-section";
import { PasswordDialog } from "./components/password-dialog";
import { PlanSection } from "./components/plan-section";
import { FactValue, focusReturn, SettingsFrame } from "./components/rows";
import { SessionRules } from "./components/session-rules";
import { Sessions } from "./components/sessions";
import { TwoStep } from "./components/two-step";
import { useAccountSecurity } from "./hooks/use-account-security";
import { useIdentityEditor } from "./hooks/use-identity-editor";
import { useSettingsRegion } from "./hooks/use-settings-region";

/** Old Appearance and Regional hashes on /settings now open Preferences. */
const PREFERENCE_ANCHORS = new Set(["#look", "#regional"]);

/**
 * Account settings: Identity on the left (saving through its pinned footer)
 * and Sign-in on the right (password, two-step, active sessions and sign-in
 * history). From 1280px both panes fill the viewport and scroll alone.
 */
export default function AccountSettings() {
  const router = useRouter();
  const requestNavigation = useWorkspaceNavigationRequest();
  const editor = useIdentityEditor();
  const security = useAccountSecurity();
  const region = useSettingsRegion();
  const identity = useQuery(authMeOptions());
  const cloud = isCloud(identity.data);
  const passwordRules = useQuery({
    queryKey: ["auth", "password-rules"],
    queryFn: ({ signal }) => getPasswordRules(signal),
    enabled: cloud,
  });
  const identityTitleId = useId();
  const securityTitleId = useId();
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const passwordOpener = useRef<HTMLButtonElement | null>(null);
  const dirty = editor.dirty;
  const pending = editor.pending;
  useWorkspaceNavigationGuard(
    useCallback(
      (href, resume) => {
        const isLocalAnchor =
          href.startsWith("/settings#") &&
          !href.startsWith("/settings#look") &&
          !href.startsWith("/settings#regional");
        if (isLocalAnchor || (!dirty && !pending)) return true;
        if (pending) return false;
        setLeaving(() => resume);
        return false;
      },
      [dirty, pending],
    ),
  );
  useBeforeUnload(dirty || pending);
  useEffect(() => {
    const open = () => {
      const hash = window.location.hash;
      if (!PREFERENCE_ANCHORS.has(hash)) return;
      const target = `/preferences${hash}`;
      const replace = () => router.replace(target as Route);
      if (requestNavigation(target, replace)) replace();
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [router, requestNavigation]);
  return (
    <SettingsFrame>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          Account settings
        </h1>
        {/* No other person sees the cloud server admin: no profile page. */}
        {isServerAdmin(identity.data) ? null : (
          <Button asChild variant="outline">
            <GuardedWorkspaceLink href={"/profile" as Route}>
              <User aria-hidden="true" />
              View your profile
            </GuardedWorkspaceLink>
          </Button>
        )}
      </header>
      <div
        role="region"
        aria-label="Settings"
        className="grid min-w-0 gap-4 xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(21.25rem,2fr)_minmax(0,3fr)] xl:grid-rows-[minmax(0,1fr)]"
      >
        <section
          id="identity"
          aria-labelledby={identityTitleId}
          data-slot="card"
          className="slim-ui bg-card shadow-card border-border rounded-container flex min-w-0 scroll-mt-2 flex-col border [--row-label:6.5rem] xl:min-h-0 xl:overflow-hidden"
        >
          <div className="flex min-h-11 shrink-0 items-center px-4">
            <h2
              id={identityTitleId}
              tabIndex={-1}
              data-slot="section-title"
              className="text-base font-semibold outline-none"
            >
              Identity
            </h2>
          </div>
          <div
            data-settings-scroll
            className="relative min-w-0 px-4 pb-3 text-sm xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain"
          >
            <IdentitySection editor={editor} email={<EmailChange />} />
          </div>
          {editor.loading ? (
            // No state chip or Save before the profile is known: the footer
            // keeps its frame and height only.
            <div
              aria-hidden="true"
              className="bg-popover border-border sticky bottom-0 z-10 rounded-b-[max(0px,calc(var(--radius-container)-1px))] border-t px-4 py-3 shadow-xs xl:static"
            >
              <span className="block min-h-11 xl:min-h-8" />
            </div>
          ) : (
            <SaveFooter
              ariaLabel="Profile actions"
              unsavedCount={editor.changed.length}
              specialStateLabel={editor.pending ? "Saving profile…" : undefined}
              savedLabel={editor.saved ? "Profile saved." : "Saved"}
              saveLabel="Save profile"
              error={editor.saveError}
              errorReference={editor.saveReference}
              saving={editor.pending}
              disabled={editor.blocked}
              discardDisabled={editor.pending}
              waitReason={
                editor.blocked ? "Wait for your profile to load." : undefined
              }
              onDiscard={editor.discard}
              form="identity-form"
              className="bg-popover rounded-b-[max(0px,calc(var(--radius-container)-1px))] px-4 shadow-xs sm:px-4 xl:static"
            />
          )}
        </section>
        {/* The cloud has more cards here, so the column scrolls and Sign-in keeps
            a useful height on a low screen. */}
        <div
          className={`flex min-w-0 flex-col gap-4 xl:min-h-0 ${cloud ? "xl:-m-1 xl:overflow-y-auto xl:overscroll-contain xl:p-1" : ""}`}
        >
          <section
            id="security"
            aria-labelledby={securityTitleId}
            data-slot="card"
            className={`slim-ui bg-card shadow-card border-border rounded-container flex min-w-0 scroll-mt-2 flex-col border [--row-label:6.5rem] xl:flex-1 xl:overflow-hidden ${cloud ? "xl:min-h-80" : "xl:min-h-0"}`}
          >
            <div className="flex min-h-11 shrink-0 items-center px-4">
              <h2
                id={securityTitleId}
                tabIndex={-1}
                data-slot="section-title"
                className="text-base font-semibold outline-none"
              >
                Sign-in
              </h2>
            </div>
            <div className="relative flex min-w-0 flex-col px-4 pb-2 text-sm xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
              <div className="grid min-w-0 shrink-0 gap-1">
                <SettingsRow label="Password">
                  <FactValue
                    action={
                      <Button
                        ref={passwordOpener}
                        type="button"
                        variant="outline"
                        aria-label="Change password"
                        // Waits while a session change runs (one at a time).
                        disabled={!security.accountId || security.busy}
                        onClick={() => security.password.setOpen(true)}
                      >
                        Change…
                      </Button>
                    }
                  >
                    {/* "Last changed" shows only when the server sends it; it
                      does not yet. */}
                    {null}
                  </FactValue>
                </SettingsRow>
                <SettingsRow label="Two-step">
                  <TwoStep region={region} />
                </SettingsRow>
                {cloud ? (
                  <SettingsRow label="Session rules">
                    <SessionRules />
                  </SettingsRow>
                ) : null}
              </div>
              <Sessions security={security} region={region} />
              <PasswordDialog
                security={security}
                finalFocus={() =>
                  focusReturn(passwordOpener.current, "security")()
                }
                rules={cloud ? (passwordRules.data ?? null) : null}
              />
            </div>
          </section>
          {/* The server admin owns no organization, so no membership or plan counts for them. */}
          {cloud &&
          !isServerAdmin(identity.data) &&
          identity.data?.currentOrganization ? (
            <MembershipSection
              userId={identity.data.id}
              organization={identity.data.currentOrganization}
              region={region.display}
            />
          ) : null}
          {cloud && !isServerAdmin(identity.data) ? (
            <PlanSection region={region.display} />
          ) : null}
        </div>
      </div>
      <DiscardChangesDialog
        open={leaving !== null}
        title="Discard unsaved profile changes?"
        description="Your unsaved profile edits will be lost."
        onKeep={() => setLeaving(null)}
        onDiscard={() => {
          const resume = leaving;
          setLeaving(null);
          resume?.();
        }}
      />
    </SettingsFrame>
  );
}
