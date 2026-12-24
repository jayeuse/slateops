"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageSquare, Pencil } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonFieldRow,
  SkeletonText,
} from "@/components/ui/skeleton-parts";
import { dashboardHref } from "@/components/department-navigation-model";
import { avatarThumbnailUrl, personInitials } from "@/components/person-avatar";
import { DepartmentMark } from "@/components/systems/shared/components/department-mark";
import { useAdmittedWorkspaceScope } from "@/components/systems/shared/runtime/workspace-identity";
import {
  GuardedWorkspaceLink,
  useWorkspaceNavigationRequest,
} from "@/components/workspace-navigation-guard";
import {
  apiErrorMessage,
  apiErrorReference,
  type ApiErrorText,
} from "@/lib/api-errors";
import { cn } from "@/lib/utils";
import { findOrCreateDirect } from "@/components/systems/comms/adapters/structure-api";
import type { PersonProfile } from "./adapters/profile-api";
import { profileFacts, type ProfileExtra } from "./domain/profile-rows";
import { useProfileView } from "./hooks/use-profile-view";

/** The editing anchors of the old Profile page; they now open Account settings or Preferences. */
const SETTINGS_ANCHORS = new Set(["#identity", "#security"]);
const PREFERENCE_ANCHORS = new Set(["#look", "#regional"]);

/**
 * The read-only Profile view (N13, PD16, PD18): one header card with photo,
 * name, job title, bio and primary action, over two panes (Details, and
 * Departments with Groups). Empty panes never render. From 1280px the page is
 * still and each pane scrolls alone; below it, one column that scrolls.
 */
export default function Profile() {
  return (
    <Suspense fallback={<ProfileFrame />}>
      <ProfileContent />
    </Suspense>
  );
}

function ProfileContent() {
  const view = useProfileView();
  useSettingsAnchorRedirect();
  useProfileTitle(
    view.status !== "unavailable" && view.own
      ? "Your profile"
      : view.status === "ready"
        ? view.profile.displayName
        : "Profile",
  );
  if (view.status === "unavailable")
    return (
      <Alert className="flex flex-wrap items-center gap-3">
        <p className="mr-auto">This profile is not available.</p>
        <GuardedWorkspaceLink
          href={"/profile" as Route}
          className="text-action-text inline-flex min-h-11 items-center font-medium underline underline-offset-4 xl:min-h-8"
        >
          Go to your profile
        </GuardedWorkspaceLink>
      </Alert>
    );
  if (view.status === "failed")
    return (
      <ReadError
        message="This profile could not load."
        reference={view.reference}
        retrying={view.retrying}
        onRetry={view.retry}
      />
    );
  return (
    <ProfileFrame>
      <LoadingRegion
        loading={view.status === "loading"}
        label="Loading profile…"
        skeleton={
          <ProfileSkeleton
            own={view.status === "loading" ? view.own : false}
            showDetails={
              view.status === "loading" ? view.showDetailsSkeleton : true
            }
            showOrg={view.status === "loading" ? view.showOrgSkeleton : true}
          />
        }
        // Pass the frame's height to the panes, which scroll alone from 1280px.
        className="flex min-h-0 flex-1 flex-col *:flex *:min-h-0 *:flex-1 *:flex-col"
      >
        {view.status === "ready" ? (
          <ProfileDetails
            key={`${view.scope?.orgId ?? "none"}:${view.profile.personId}`}
            profile={view.profile}
            own={view.own}
            extra={view.extra}
            scope={view.scope}
          />
        ) : null}
      </LoadingRegion>
    </ProfileFrame>
  );
}

/**
 * The tab names the profile it shows. The static page title is "Profile"; an
 * OpenComms unread prefix ("(3) ") stays in front, and route metadata that
 * replaces the title on this page is corrected again.
 */
function useProfileTitle(name: string) {
  useEffect(() => {
    const title = `${name} | Slate Operations`;
    const apply = () => {
      if (window.location.pathname !== "/profile") return;
      const prefix = /^\(\d+\+?\) /.exec(document.title)?.[0] ?? "";
      if (document.title !== prefix + title) document.title = prefix + title;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [name]);
}

/** /profile#look and /profile#regional open Preferences; the other old anchors open Account settings. */
function useSettingsAnchorRedirect() {
  const router = useRouter();
  const requestNavigation = useWorkspaceNavigationRequest();
  const person = useSearchParams().get("person");
  useEffect(() => {
    if (person) return;
    const open = () => {
      const hash = window.location.hash;
      const target = PREFERENCE_ANCHORS.has(hash)
        ? `/preferences${hash}`
        : SETTINGS_ANCHORS.has(hash)
          ? `/settings${hash}`
          : null;
      if (!target) return;
      const replace = () => router.replace(target as Route);
      if (requestNavigation(target, replace)) replace();
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [person, router, requestNavigation]);
}

/**
 * From 1280px inside the shell, the frame fills the viewport below the header
 * so only the panes scroll. Below 1280px and without an organization, the page
 * scrolls as one column.
 */
function ProfileFrame({ children }: { children?: ReactNode }) {
  const inShell = useAdmittedWorkspaceScope() !== null;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-4",
        inShell && "xl:min-h-0 xl:flex-1 xl:overflow-hidden",
      )}
    >
      {children}
    </div>
  );
}

const inlineLinkClass =
  "text-action-text focus-visible:outline-ring inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 xl:inline xl:min-h-0";

function AddIdentityLink({ children }: { children: string }) {
  return (
    <GuardedWorkspaceLink
      href={"/settings#identity" as Route}
      className={cn(inlineLinkClass, "underline")}
    >
      {children}
    </GuardedWorkspaceLink>
  );
}

function ProfileSkeleton({
  own,
  showDetails,
  showOrg,
}: {
  own: boolean;
  showDetails: boolean;
  showOrg: boolean;
}) {
  return (
    <div className="slim-ui flex min-h-0 flex-1 flex-col gap-4 text-sm">
      <section
        aria-hidden="true"
        aria-label="Profile"
        className="bg-card shadow-card border-border rounded-container grid shrink-0 grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 border p-4 md:grid-cols-[5.5rem_minmax(0,1fr)] md:gap-x-5 md:p-5 lg:grid-cols-[5.5rem_minmax(0,1fr)_auto]"
      >
        <SkeletonAvatar size={64} className="size-16 md:size-[5.5rem]" />
        <div className="min-w-0">
          <SkeletonText size="title" width={192} />
          <div className="mt-1">
            <SkeletonText size="label" width={144} seed={3} />
          </div>
        </div>
        {own ? (
          <div
            inert
            className="col-span-full mt-2 flex gap-2 lg:col-span-1 lg:col-start-3 lg:row-start-1 lg:mt-0 lg:self-start"
          >
            <Button asChild variant="secondary">
              <GuardedWorkspaceLink href={"/settings" as Route}>
                <Pencil aria-hidden="true" />
                Edit profile
              </GuardedWorkspaceLink>
            </Button>
          </div>
        ) : null}
        {showDetails ? (
          <div className="col-span-full mt-1 max-w-[68ch] md:col-start-2 md:col-end-[-1] md:mt-2">
            <SkeletonText size="label" lines={2} seed={5} />
          </div>
        ) : null}
      </section>
      {showDetails || showOrg ? (
        <div
          className={cn(
            "grid min-h-0 gap-4",
            showDetails && showOrg
              ? "grid-cols-1 lg:grid-cols-[minmax(20rem,2fr)_minmax(0,3fr)] xl:flex-1"
              : "grid-cols-1 xl:flex-1",
          )}
        >
          {showDetails ? (
            <ProfilePanel id="profile-details" title="Details">
              <SkeletonFieldRow rows={own ? 5 : 4} seed={7} />
            </ProfilePanel>
          ) : null}
          {showOrg ? (
            <ProfilePanel
              id="profile-departments"
              title={own ? "Departments you can open" : "Departments you share"}
            >
              <div className="flex flex-col gap-2 py-2">
                <SkeletonText size="label" width="60%" seed={9} />
                <SkeletonText size="label" width="48%" seed={11} />
              </div>
              <div className="border-border mt-1 flex flex-wrap gap-2 border-t pt-3 pb-1">
                <SkeletonBadge width={96} />
                <SkeletonBadge width={112} />
              </div>
            </ProfilePanel>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function useDirectMessage(
  scope: { userId: string; orgId: string } | null,
  recipientId: string,
) {
  const router = useRouter();
  const requestNavigation = useWorkspaceNavigationRequest();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiErrorText | null>(null);
  const inFlight = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const open = useCallback(async () => {
    if (!scope || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const conversation = await findOrCreateDirect(
        { user_id: scope.userId, org_id: scope.orgId },
        { recipient_id: recipientId },
        { signal: controller.signal },
      );
      if (!mounted.current || controller.signal.aborted) return;
      const target = `/comms?conversation=${encodeURIComponent(conversation.data.id)}`;
      const push = () => router.push(target as Route);
      if (requestNavigation(target, push)) push();
    } catch (failure) {
      if (!mounted.current || controller.signal.aborted) return;
      setError({
        message: apiErrorMessage(
          failure,
          "Could not start this conversation. Try again.",
        ),
        reference: apiErrorReference(failure),
      });
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }, [scope, recipientId, router, requestNavigation]);

  return { pending, error, open };
}

function ProfileDetails({
  profile,
  own,
  extra,
  scope,
}: {
  profile: PersonProfile;
  own: boolean;
  extra: ProfileExtra;
  scope: { userId: string; orgId: string } | null;
}) {
  const {
    addJobTitle,
    bio,
    addBio,
    details,
    departments,
    groups,
    orgTitle,
    showGroupsEmpty,
    hasDetailsPane,
    hasOrgPane,
  } = profileFacts(profile, own, extra);
  const photo = avatarThumbnailUrl(profile.avatarUrl, 256);
  const canMessage = !own && profile.canMessage && scope !== null;
  const messaging = useDirectMessage(scope, profile.personId);

  return (
    <div className="slim-ui flex min-h-0 flex-1 flex-col gap-4 text-sm">
      <section
        aria-labelledby="profile-name"
        className="bg-card shadow-card border-border rounded-container grid shrink-0 grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 border p-4 md:grid-cols-[5.5rem_minmax(0,1fr)] md:gap-x-5 md:p-5 lg:grid-cols-[5.5rem_minmax(0,1fr)_auto]"
      >
        <Avatar
          aria-hidden="true"
          className="size-16 shrink-0 md:size-[5.5rem]"
        >
          {photo ? <AvatarImage src={photo} alt="" /> : null}
          <AvatarFallback className="bg-accent text-accent-foreground text-xl font-semibold md:text-[1.75rem]">
            {personInitials(profile.displayName)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <h1
            id="profile-name"
            data-slot="page-title"
            className="text-2xl leading-8 font-semibold tracking-[-0.02em] wrap-anywhere"
          >
            {profile.displayName}
          </h1>
          {addJobTitle ? (
            <p className="mt-1">
              <AddIdentityLink>Add your job title</AddIdentityLink>
            </p>
          ) : profile.jobTitle?.trim() ? (
            <p className="text-muted-foreground wrap-anywhere">
              {profile.jobTitle}
            </p>
          ) : null}
        </div>
        {own || canMessage ? (
          <div className="order-3 col-span-full mt-2 flex gap-2 lg:order-0 lg:col-span-1 lg:col-start-3 lg:row-start-1 lg:mt-0 lg:self-start">
            {own ? (
              <Button asChild variant="secondary">
                <GuardedWorkspaceLink href={"/settings" as Route}>
                  <Pencil aria-hidden="true" />
                  Edit profile
                </GuardedWorkspaceLink>
              </Button>
            ) : (
              <Button
                variant="default"
                pending={messaging.pending}
                pendingLabel="Opening…"
                onClick={() => void messaging.open()}
              >
                <MessageSquare aria-hidden="true" />
                Message
              </Button>
            )}
          </div>
        ) : null}
        {addBio ? (
          <p className="col-span-full mt-1 max-w-[68ch] md:col-start-2 md:col-end-[-1] md:mt-2">
            <AddIdentityLink>Add a short bio</AddIdentityLink>
          </p>
        ) : bio ? (
          <p className="text-foreground col-span-full mt-1 max-w-[68ch] text-pretty wrap-anywhere whitespace-pre-wrap md:col-start-2 md:col-end-[-1] md:mt-2">
            {bio}
          </p>
        ) : null}
      </section>
      {messaging.error ? (
        <Alert variant="destructive" role="alert" className="shrink-0">
          <p>{messaging.error.message}</p>
          {messaging.error.reference ? (
            <ErrorReference id={messaging.error.reference} />
          ) : null}
        </Alert>
      ) : null}
      {hasDetailsPane || hasOrgPane ? (
        <div
          className={cn(
            "grid min-h-0 gap-4",
            hasDetailsPane && hasOrgPane
              ? "grid-cols-1 lg:grid-cols-[minmax(20rem,2fr)_minmax(0,3fr)] xl:flex-1"
              : "grid-cols-1 xl:flex-1",
          )}
        >
          {hasDetailsPane ? (
            <ProfilePanel id="profile-details" title="Details">
              <dl>
                {details.map((row) => (
                  <div
                    key={row.label}
                    className="border-border grid min-h-10 grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-x-3 border-t py-1 first:border-t-0"
                  >
                    <dt className="text-muted-foreground text-sm">
                      {row.label}
                    </dt>
                    <dd className="min-w-0 wrap-anywhere">
                      {"addLabel" in row ? (
                        <AddIdentityLink>{row.addLabel}</AddIdentityLink>
                      ) : "href" in row ? (
                        <a
                          href={row.href}
                          className={cn(
                            inlineLinkClass,
                            row.label === "Phone" && "tabular-nums",
                          )}
                        >
                          {row.value}
                        </a>
                      ) : (
                        row.value
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </ProfilePanel>
          ) : null}
          {hasOrgPane ? (
            <ProfilePanel id="profile-departments" title={orgTitle}>
              {departments.length ? (
                <ul className="list-none p-0">
                  {departments.map((department) => {
                    const rowContent = (
                      <>
                        {department.index !== null ? (
                          <DepartmentMark departmentIndex={department.index} />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="bg-muted-foreground/50 inline-block size-2 shrink-0 rounded-xs"
                          />
                        )}
                        <span className="min-w-0 wrap-anywhere">
                          {department.name}
                        </span>
                        {own && department.levelLabel ? (
                          <span className="text-muted-foreground ml-auto shrink-0 text-[13px]">
                            {department.levelLabel}
                          </span>
                        ) : null}
                      </>
                    );
                    return (
                      <li
                        key={department.id}
                        className="border-border border-t first:border-t-0"
                      >
                        {department.inSidebar ? (
                          <GuardedWorkspaceLink
                            href={dashboardHref(department.id) as Route}
                            className="hover:bg-tint-hover focus-visible:outline-ring text-foreground -mx-2 flex min-h-11 items-center gap-2 rounded-md px-2 no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 xl:min-h-10"
                          >
                            {rowContent}
                          </GuardedWorkspaceLink>
                        ) : (
                          <div className="flex min-h-11 items-center gap-2 xl:min-h-10">
                            {rowContent}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {groups.length || showGroupsEmpty ? (
                <>
                  {departments.length ? (
                    <h3 className="border-border mt-1 flex min-h-10 items-center border-t text-sm font-semibold">
                      Groups
                    </h3>
                  ) : null}
                  {groups.length ? (
                    <ul className="flex flex-wrap gap-2 py-1">
                      {groups.map((group) => (
                        <li key={group.id}>
                          <Badge variant="secondary">{group.name}</Badge>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground py-1 text-sm">
                      You are not in a group yet.
                    </p>
                  )}
                </>
              ) : null}
            </ProfilePanel>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ProfilePanel({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="bg-card shadow-card border-border rounded-container flex min-h-0 min-w-0 flex-col border xl:overflow-hidden"
    >
      <h2
        id={id}
        data-slot="section-title"
        className="flex min-h-11 shrink-0 items-center px-4 text-base font-semibold"
      >
        {title}
      </h2>
      <div className="min-h-0 flex-1 px-4 pb-3 xl:overflow-y-auto">
        {children}
      </div>
    </section>
  );
}
