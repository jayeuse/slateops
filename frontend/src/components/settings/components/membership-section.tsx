"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { openViewKeys } from "@/components/systems/openview/adapters/openview-queries";
import {
  cancelOwnerOffer,
  ownerOfferKeys,
  ownerOfferOptions,
  type OwnerOfferResponse,
} from "@/components/systems/platform/adapters/owner-api";
import { myPlanOptions } from "@/components/systems/platform/adapters/plan-api";
import { subscribeWorkspaceUpdates } from "@/components/systems/shared/adapters/invalidation-events";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { SettingsRow } from "@/components/ui/settings-row";
import { SkeletonText } from "@/components/ui/skeleton-parts";
import { apiErrorReference } from "@/lib/api-errors";
import {
  announceOrganizationLeft,
  requestSessionRecheck,
  type OrganizationMembership,
} from "@/lib/auth-api";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import { reportDone } from "@/lib/feedback";
import { setCurrentOrganizationId } from "@/lib/organization-context";
import { refreshQueriesAfterEvent } from "@/lib/query-refresh";
import { useErrorText } from "@/lib/use-error-text";

import {
  candidateOfferDeadline,
  candidateOfferHeadline,
  candidateOfferLimitsSentence,
  isOfferEndedError,
  membershipErrorMessage,
  membershipRoleWord,
  ownerOfferStatusSentence,
} from "../domain/membership";
import {
  AcceptOfferDialog,
  LeaveOrganizationDialog,
  OfferOwnerDialog,
} from "./membership-dialogs";
import { FactValue, focusReturn } from "./rows";

/**
 * "This organization" in Account settings, cloud only (O3, O4, O5, P5, P6):
 * role, ownership transfer offer for the owner or candidate, and leaving.
 */
export function MembershipSection({
  userId,
  organization,
  region,
}: {
  userId: string;
  organization: OrganizationMembership;
  region: WorkspaceRegion | undefined;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const offerOpener = useRef<HTMLButtonElement>(null);
  const acceptOpener = useRef<HTMLButtonElement>(null);
  const leaveOpener = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef(false);
  const replacedOpenerRef = useRef(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [hasLeft, setHasLeft] = useState(false);
  const [actionFailure, setActionError] = useErrorText();

  const query = useQuery({
    ...ownerOfferOptions(organization.orgId),
    refetchOnMount: "always",
    enabled: !hasLeft,
  });
  const data = query.data;
  const offer = data?.offer ?? null;
  const candidateOffer = offer && offer.for_you && offer.plan ? offer : null;
  const ownerOffer = data?.owner && offer && !offer.for_you ? offer : null;
  const limitsSentence = candidateOffer?.plan
    ? candidateOfferLimitsSentence(candidateOffer.plan.above)
    : null;
  const busy = cancelling || declining;

  // The section appears after the browser looked for the address's anchor.
  useEffect(() => {
    if (window.location.hash !== "#membership") return;
    title.current?.scrollIntoView({ block: "start" });
    title.current?.focus({ preventScroll: true });
  }, []);

  // Another person accepts, declines or cancels while this page is open.
  useEffect(() => {
    if (hasLeft) return;
    const refresh = () => {
      for (const queryKey of [
        ownerOfferKeys.current(organization.orgId),
        openViewKeys.authMe(),
        myPlanOptions().queryKey,
      ])
        void refreshQueriesAfterEvent(queryClient, queryKey);
    };
    return subscribeWorkspaceUpdates((event) => {
      if (
        event.type === "resync" ||
        event.entity === "in_app_notifications" ||
        event.entity === "users" ||
        event.entity === "workspace_profiles"
      )
        refresh();
    }, refresh);
  }, [hasLeft, organization.orgId, queryClient]);

  const day = (value: string) => formatWorkspaceDate(value, region);

  async function refreshAfterOfferChange() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ownerOfferKeys.current(organization.orgId),
      }),
      queryClient.invalidateQueries({ queryKey: openViewKeys.authMe() }),
      queryClient.invalidateQueries({ queryKey: myPlanOptions().queryKey }),
    ]);
  }

  function dialogFinalFocus(opener: HTMLButtonElement | null) {
    return () => {
      if (replacedOpenerRef.current) {
        replacedOpenerRef.current = false;
        return title.current ?? false;
      }
      return focusReturn(opener, "membership")();
    };
  }

  function handleOffered(response: OwnerOfferResponse) {
    replacedOpenerRef.current = true;
    setActionError("");
    queryClient.setQueryData(
      ownerOfferKeys.current(organization.orgId),
      response,
    );
    reportDone(
      `Ownership offered to ${response.offer?.person.name ?? "them"}.`,
    );
  }

  async function handleAccepted() {
    replacedOpenerRef.current = true;
    setAcceptOpen(false);
    setActionError("");
    await refreshAfterOfferChange();
    requestSessionRecheck();
    reportDone("You are now the owner of this organization.");
  }

  async function handleOfferEnded(error: unknown) {
    replacedOpenerRef.current = true;
    setAcceptOpen(false);
    setActionError(
      membershipErrorMessage(error, "This offer has ended.", "offer"),
      error,
    );
    await refreshAfterOfferChange();
  }

  async function cancelOffer() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setCancelling(true);
    setActionError("");
    try {
      await cancelOwnerOffer();
      await queryClient.invalidateQueries({
        queryKey: ownerOfferKeys.current(organization.orgId),
      });
      reportDone("Offer canceled.");
    } catch (error) {
      setActionError(
        membershipErrorMessage(
          error,
          "The offer could not be canceled. Try again.",
          "offer",
        ),
        error,
      );
      if (isOfferEndedError(error)) {
        await queryClient.invalidateQueries({
          queryKey: ownerOfferKeys.current(organization.orgId),
        });
      }
    } finally {
      inFlightRef.current = false;
      setCancelling(false);
    }
  }

  async function declineOffer() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setDeclining(true);
    setActionError("");
    try {
      await cancelOwnerOffer();
      await refreshAfterOfferChange();
      reportDone("Offer declined.");
    } catch (error) {
      if (isOfferEndedError(error)) {
        await handleOfferEnded(error);
        return;
      }
      setActionError(
        membershipErrorMessage(
          error,
          "The offer could not be declined. Try again.",
          "offer",
        ),
        error,
      );
    } finally {
      inFlightRef.current = false;
      setDeclining(false);
    }
  }

  function handleLeft() {
    setHasLeft(true);
    setCurrentOrganizationId(null);
    router.replace("/openview" as Route);
    announceOrganizationLeft();
  }

  if (hasLeft) return null;

  return (
    <section
      id="membership"
      aria-labelledby={titleId}
      data-slot="card"
      className="slim-ui bg-card shadow-card border-border rounded-container flex min-w-0 shrink-0 scroll-mt-2 flex-col border px-4 pb-3 text-sm [--row-label:6.5rem]"
    >
      <div className="flex min-h-11 items-center">
        <h2
          ref={title}
          id={titleId}
          tabIndex={-1}
          data-slot="section-title"
          className="text-base font-semibold outline-none"
        >
          This organization
        </h2>
      </div>
      <LoadingRegion
        loading={query.isPending}
        label="Loading organization details…"
        skeleton={<SkeletonText lines={3} seed={61} />}
      >
        {data ? (
          <div className="grid min-w-0 gap-1">
            {candidateOffer && candidateOffer.plan ? (
              <Alert
                variant={limitsSentence ? "warning" : "default"}
                className="mb-2 grid min-w-0 gap-2"
              >
                <p className="font-medium">
                  {candidateOfferHeadline(candidateOffer)}
                </p>
                <p>
                  {candidateOfferDeadline(
                    candidateOffer.expires_at,
                    candidateOffer.plan,
                    day,
                  )}
                </p>
                {limitsSentence ? <p>{limitsSentence}</p> : null}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    ref={acceptOpener}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setActionError("");
                      setAcceptOpen(true);
                    }}
                  >
                    Become the owner
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    pending={declining}
                    pendingLabel="Declining…"
                    onClick={() => void declineOffer()}
                  >
                    Decline
                  </Button>
                </div>
              </Alert>
            ) : null}
            {actionFailure ? (
              <Alert
                variant="destructive"
                reference={actionFailure.reference}
                className="mb-2"
              >
                {actionFailure.message}
              </Alert>
            ) : null}
            <SettingsRow label="Name">
              <p className="flex min-h-11 min-w-0 items-center break-words xl:min-h-8">
                {organization.name}
              </p>
            </SettingsRow>
            <SettingsRow label="Your role">
              <p className="flex min-h-11 min-w-0 items-center break-words xl:min-h-8">
                {membershipRoleWord(organization.role, data.owner)}
              </p>
            </SettingsRow>
            {data.owner ? (
              <SettingsRow label="Ownership">
                <FactValue
                  action={
                    ownerOffer ? (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        pending={cancelling}
                        pendingLabel="Canceling…"
                        onClick={() => void cancelOffer()}
                      >
                        Cancel offer
                      </Button>
                    ) : (
                      <Button
                        ref={offerOpener}
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setActionError("");
                          setOfferOpen(true);
                        }}
                      >
                        Give to another person…
                      </Button>
                    )
                  }
                >
                  {ownerOffer
                    ? ownerOfferStatusSentence(ownerOffer, day)
                    : "You own this organization."}
                </FactValue>
              </SettingsRow>
            ) : null}
            <SettingsRow label="Leave">
              {data.owner ? (
                <p className="text-muted-foreground flex min-h-11 min-w-0 items-center break-words xl:min-h-8">
                  Give the organization to another person before you leave.
                </p>
              ) : (
                <FactValue
                  action={
                    <Button
                      ref={leaveOpener}
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setActionError("");
                        setLeaveOpen(true);
                      }}
                    >
                      Leave organization…
                    </Button>
                  }
                >
                  {null}
                </FactValue>
              )}
            </SettingsRow>
            <OfferOwnerDialog
              open={offerOpen}
              organizationId={organization.orgId}
              ownerId={userId}
              finalFocus={() => dialogFinalFocus(offerOpener.current)()}
              onOpenChange={setOfferOpen}
              onOffered={handleOffered}
            />
            {candidateOffer && candidateOffer.plan ? (
              <AcceptOfferDialog
                open={acceptOpen}
                offer={candidateOffer}
                plan={candidateOffer.plan}
                day={day}
                finalFocus={() => dialogFinalFocus(acceptOpener.current)()}
                onOpenChange={setAcceptOpen}
                onAccepted={handleAccepted}
                onEnded={handleOfferEnded}
              />
            ) : null}
            <LeaveOrganizationDialog
              open={leaveOpen}
              organizationName={organization.name}
              finalFocus={() => dialogFinalFocus(leaveOpener.current)()}
              onOpenChange={setLeaveOpen}
              onLeft={handleLeft}
            />
          </div>
        ) : query.isError ? (
          <ReadError
            message="This organization could not be loaded."
            reference={apiErrorReference(query.error)}
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        ) : null}
      </LoadingRegion>
    </section>
  );
}
