"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { listAccessUsers } from "@/components/systems/access/state/api";
import type { AccessDirectoryUser } from "@/components/systems/access/state/api-contracts";
import {
  extendsRead,
  readStamp,
} from "@/components/systems/openview/adapters/openview-queries";
import {
  acceptOwnerOffer,
  createOwnerOffer,
  leaveOrganization,
  type OwnerOffer,
  type OwnerOfferPlan,
  type OwnerOfferResponse,
} from "@/components/systems/platform/adapters/owner-api";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { FieldErrorText } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  SearchSelect,
  type SearchSelectOption,
} from "@/components/ui/search-select";
import { apiErrorReference } from "@/lib/api-errors";
import { useErrorText } from "@/lib/use-error-text";

import {
  candidateOfferDeadline,
  candidateOfferHeadline,
  candidateOfferLimitsSentence,
  eligibleOwnerOptions,
  isOfferEndedError,
  isPasswordInvalidError,
  membershipErrorMessage,
} from "../domain/membership";
import { DialogRows } from "./dialog-rows";

type OfferOwnerDialogProps = {
  open: boolean;
  organizationId: string;
  ownerId: string;
  finalFocus: () => HTMLElement | false;
  onOpenChange: (open: boolean) => void;
  onOffered: (response: OwnerOfferResponse) => void;
};

type PeopleExtension = {
  readAt: number;
  search: string;
  items: AccessDirectoryUser[];
  hasMore: boolean;
  offset: number;
};

function OfferOwnerForm({
  organizationId,
  ownerId,
  onClose,
  onOffered,
  onSubmittingChange,
}: {
  organizationId: string;
  ownerId: string;
  onClose: () => void;
  onOffered: (response: OwnerOfferResponse) => void;
  onSubmittingChange: (submitting: boolean) => void;
}) {
  const personId = useId();
  const passwordId = useId();
  const passwordErrorId = useId();
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const [selectedPersonId, setSelectedPersonId] = useState("");
  const [selectedOption, setSelectedOption] = useState<
    SearchSelectOption | undefined
  >(undefined);
  const [password, setPassword] = useState("");
  const [personError, setPersonError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [submitFailure, setSubmitError] = useErrorText();
  const [submitting, setSubmitting] = useState(false);

  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [extension, setExtension] = useState<PeopleExtension | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageFailure, setPageError] = useErrorText();

  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedSearch(search.trim());
      setPageError("");
    }, 300);
    return () => clearTimeout(timer);
  }, [search, setPageError]);

  const peopleQuery = useQuery({
    queryKey: [
      "settings",
      "owner-offer-people",
      organizationId,
      appliedSearch,
    ] as const,
    queryFn: ({ signal }) =>
      listAccessUsers({
        search: appliedSearch || undefined,
        status: "active",
        deleted: "exclude",
        sort_by: "name",
        sort_order: "asc",
        limit: 25,
        offset: 0,
        signal,
      }),
  });

  const matching = search.trim() === appliedSearch;
  const more =
    extension &&
    extension.search === appliedSearch &&
    extendsRead(extension.readAt, peopleQuery)
      ? extension
      : null;

  const options = useMemo(() => {
    if (!matching) return [];
    const users = [...(peopleQuery.data?.items ?? []), ...(more?.items ?? [])];
    return eligibleOwnerOptions(users, ownerId);
  }, [matching, more, ownerId, peopleQuery.data]);

  const hasMore =
    matching &&
    (more?.hasMore ?? peopleQuery.data?.pagination.has_more ?? false);

  async function loadMore() {
    const stamp = readStamp(peopleQuery);
    if (!hasMore || loadingMoreRef.current || !stamp || !peopleQuery.data)
      return;
    const offset =
      more?.offset ??
      peopleQuery.data.pagination.offset + peopleQuery.data.pagination.count;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setPageError("");
    try {
      const page = await listAccessUsers({
        search: appliedSearch || undefined,
        status: "active",
        deleted: "exclude",
        sort_by: "name",
        sort_order: "asc",
        limit: 25,
        offset,
      });
      setExtension({
        readAt: stamp,
        search: appliedSearch,
        items: [...(more?.items ?? []), ...page.items],
        hasMore: page.pagination.has_more,
        offset: offset + page.pagination.count,
      });
    } catch (error) {
      setPageError("More people could not be loaded. Try again.", error);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }

  async function submit() {
    if (inFlightRef.current) return;
    const nextPersonError = selectedPersonId ? "" : "Choose a person.";
    const nextPasswordError = password ? "" : "Enter your password.";
    setPersonError(nextPersonError);
    setPasswordError(nextPasswordError);
    setSubmitError("");
    if (nextPersonError) {
      document.getElementById(personId)?.focus();
      return;
    }
    if (nextPasswordError) {
      passwordInputRef.current?.focus();
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    onSubmittingChange(true);
    try {
      const response = await createOwnerOffer(selectedPersonId, password);
      onOffered(response);
      onClose();
    } catch (error) {
      const message = membershipErrorMessage(
        error,
        "The offer could not be sent. Try again.",
        "send",
      );
      if (isPasswordInvalidError(error)) {
        setPassword("");
        setPasswordError(message);
        passwordInputRef.current?.focus();
      } else {
        setSubmitError(message, error);
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
      onSubmittingChange(false);
    }
  }

  const peopleError =
    pageFailure?.message ??
    (peopleQuery.isError ? "People could not be loaded. Try again." : "");
  const peopleReference = pageFailure
    ? pageFailure.reference
    : apiErrorReference(peopleQuery.error);

  return (
    <>
      <DialogFrameHeader
        title={
          <DialogTitle>Give this organization to another person</DialogTitle>
        }
        description={
          <DialogDescription>
            This person has 7 days to accept. Their own plan then counts for the
            organization. You stay an administrator.
          </DialogDescription>
        }
        closeLabel="Close ownership offer"
        closeDisabled={submitting}
        onClose={onClose}
      />
      <form
        id="owner-offer-form"
        className="flex min-w-0 flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <DialogRows
          rows={[
            {
              label: "Person",
              htmlFor: personId,
              value: (
                <SearchSelect
                  id={personId}
                  hideLabel
                  popupClassName="slim-ui"
                  label="Person"
                  value={selectedPersonId}
                  options={options}
                  selectedOption={selectedOption}
                  placeholder="Choose a person"
                  searchPlaceholder="Search people"
                  emptyMessage="No active members match."
                  search={search}
                  onSearchChange={(value) => {
                    setSearch(value);
                    setPageError("");
                  }}
                  onValueChange={(nextValue) => {
                    setSelectedPersonId(nextValue);
                    setSelectedOption(
                      options.find((option) => option.value === nextValue),
                    );
                    setPersonError("");
                    setSubmitError("");
                  }}
                  loading={!matching || peopleQuery.isPending}
                  error={peopleError}
                  reference={peopleReference}
                  validationError={personError}
                  onRetry={() => {
                    setPageError("");
                    void peopleQuery.refetch();
                  }}
                  hasMore={hasMore}
                  onLoadMore={() => void loadMore()}
                  loadingMore={loadingMore}
                  disabled={submitting}
                />
              ),
            },
            {
              label: "Your password",
              htmlFor: passwordId,
              value: (
                <>
                  <Input
                    ref={passwordInputRef}
                    id={passwordId}
                    type="password"
                    autoComplete="current-password"
                    maxLength={128}
                    required
                    disabled={submitting}
                    value={password}
                    aria-invalid={Boolean(passwordError)}
                    aria-describedby={
                      passwordError ? passwordErrorId : undefined
                    }
                    onChange={(event) => {
                      setPassword(event.target.value);
                      setPasswordError("");
                      setSubmitError("");
                    }}
                  />
                  {passwordError ? (
                    <FieldErrorText id={passwordErrorId}>
                      {passwordError}
                    </FieldErrorText>
                  ) : null}
                </>
              ),
            },
          ]}
        />
        {submitFailure ? (
          <Alert variant="destructive" reference={submitFailure.reference}>
            {submitFailure.message}
          </Alert>
        ) : null}
      </form>
      <DialogFrameFooter>
        <DialogFooter className="mt-0">
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="owner-offer-form"
            pending={submitting}
            pendingLabel="Sending offer…"
          >
            Send offer
          </Button>
        </DialogFooter>
      </DialogFrameFooter>
    </>
  );
}

export function OfferOwnerDialog({
  open,
  organizationId,
  ownerId,
  finalFocus,
  onOpenChange,
  onOffered,
}: OfferOwnerDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  function handleOpenChange(next: boolean) {
    if (!next && submitting) return;
    onOpenChange(next);
  }

  return (
    <Dialog
      open={open}
      dismissible={!submitting}
      onOpenChange={handleOpenChange}
    >
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        finalFocus={finalFocus}
      >
        <OfferOwnerForm
          organizationId={organizationId}
          ownerId={ownerId}
          onClose={() => handleOpenChange(false)}
          onOffered={onOffered}
          onSubmittingChange={setSubmitting}
        />
      </DialogContent>
    </Dialog>
  );
}

type AcceptOfferDialogProps = {
  open: boolean;
  offer: OwnerOffer;
  plan: OwnerOfferPlan;
  day: (value: string) => string;
  finalFocus: () => HTMLElement | false;
  onOpenChange: (open: boolean) => void;
  onAccepted: () => Promise<void>;
  onEnded: (error: unknown) => Promise<void>;
};

export function AcceptOfferDialog({
  open,
  offer,
  plan,
  day,
  finalFocus,
  onOpenChange,
  onAccepted,
  onEnded,
}: AcceptOfferDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [submitFailure, setSubmitError] = useErrorText();
  const inFlightRef = useRef(false);
  const limitsSentence = candidateOfferLimitsSentence(plan.above);

  function handleOpenChange(next: boolean) {
    if (!next && inFlightRef.current) return;
    setSubmitError("");
    onOpenChange(next);
  }

  async function confirm() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      await acceptOwnerOffer();
      await onAccepted();
    } catch (error) {
      if (isOfferEndedError(error)) {
        await onEnded(error);
        return;
      }
      setSubmitError(
        membershipErrorMessage(
          error,
          "You could not become the owner. Try again.",
          "offer",
        ),
        error,
      );
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title="Become the owner?"
      description={`${candidateOfferHeadline(offer)} ${candidateOfferDeadline(offer.expires_at, plan, day)}`}
      confirmLabel="Become the owner"
      tone="neutral"
      pending={submitting}
      pendingLabel="Accepting…"
      error={submitFailure?.message}
      errorReference={submitFailure?.reference}
      finalFocus={finalFocus}
      onCancel={() => handleOpenChange(false)}
      onConfirm={() => void confirm()}
    >
      {limitsSentence ? (
        <p className="text-foreground mt-3 text-sm">{limitsSentence}</p>
      ) : null}
    </ConfirmDialog>
  );
}

type LeaveOrganizationDialogProps = {
  open: boolean;
  organizationName: string;
  finalFocus: () => HTMLElement | false;
  onOpenChange: (open: boolean) => void;
  onLeft: () => void;
};

export function LeaveOrganizationDialog({
  open,
  organizationName,
  finalFocus,
  onOpenChange,
  onLeft,
}: LeaveOrganizationDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [submitFailure, setSubmitError] = useErrorText();
  const inFlightRef = useRef(false);

  function handleOpenChange(next: boolean) {
    if (!next && inFlightRef.current) return;
    setSubmitError("");
    onOpenChange(next);
  }

  async function confirm() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      await leaveOrganization();
      onOpenChange(false);
      onLeft();
    } catch (error) {
      setSubmitError(
        membershipErrorMessage(
          error,
          "You could not leave this organization. Try again.",
          "leave",
        ),
        error,
      );
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title="Leave organization?"
      description={`You lose access to ${organizationName} at once. An administrator must invite you to come back.`}
      confirmLabel="Leave organization"
      tone="destructive"
      pending={submitting}
      pendingLabel="Leaving…"
      error={submitFailure?.message}
      errorReference={submitFailure?.reference}
      finalFocus={finalFocus}
      onCancel={() => handleOpenChange(false)}
      onConfirm={() => void confirm()}
    />
  );
}
