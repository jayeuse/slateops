"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import {
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { apiErrorReference } from "@/lib/api-errors";

import { utcDateOffset } from "../../server/server-registration-rules";
import {
  createInviteLink,
  inviteLinksKeys,
  type CreatedInviteLink,
  type InviteLinkRole,
} from "../adapters/invite-links-api";
import {
  GUEST_ACCESS_MAX_DAYS_AHEAD,
  INVITE_LINK_ACCESS_NOTICE,
  INVITE_LINK_DAYS_DEFAULT,
  INVITE_LINK_DAYS_MAX,
  INVITE_LINK_DAYS_MIN,
  INVITE_LINK_MAX_USES_DEFAULT,
  INVITE_LINK_MAX_USES_MAX,
  INVITE_LINK_MAX_USES_MIN,
  INVITE_LINK_NOTE_MAX,
  inviteLinkErrorMessage,
  validateInviteLinkDraft,
  type NewInviteLinkDraft,
  type NewInviteLinkErrors,
} from "../helpers/invite-links";
import { OneTimeSecret } from "./one-time-secret";

export function MakeInviteLinkDialog({
  open,
  opener,
  onClose,
  onClosed,
}: {
  open: boolean;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const resultRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<NewInviteLinkDraft>(() => ({
    note: "",
    role: "member",
    approval: true,
    days: String(INVITE_LINK_DAYS_DEFAULT),
    maxUses: String(INVITE_LINK_MAX_USES_DEFAULT),
    guestEndsOn: utcDateOffset(30),
  }));
  const [errors, setErrors] = useState<NewInviteLinkErrors>({});
  const [created, setCreated] = useState<CreatedInviteLink | null>(null);
  const submittingRef = useRef(false);

  const create = useMutation({
    gcTime: 0,
    mutationFn: createInviteLink,
    onSuccess: async (result) => {
      setCreated(result);
      await queryClient.invalidateQueries({
        queryKey: inviteLinksKeys.links(),
      });
    },
    onError: () => {
      submittingRef.current = false;
    },
  });

  useEffect(() => {
    if (created) {
      resultRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    }
  }, [created]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || create.isPending) return;
    const validated = validateInviteLinkDraft(draft);
    setErrors(validated.errors);
    if (!validated.payload) {
      const first = (["note", "days", "maxUses", "guestEndsOn"] as const).find(
        (key) => Boolean(validated.errors[key]),
      );
      if (first) document.getElementById(`${id}-${first}`)?.focus();
      return;
    }
    submittingRef.current = true;
    create.mutate(validated.payload);
  }

  const minDate = utcDateOffset(0);
  const maxDate = utcDateOffset(GUEST_ACCESS_MAX_DAYS_AHEAD - 1);

  return (
    <Dialog
      open={open}
      dismissible={!create.isPending}
      onOpenChange={(next) => {
        if (!next && !create.isPending) onClose();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    >
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        finalFocus={() => (opener?.isConnected ? opener : true)}
      >
        <DialogFrameHeader
          title={
            <DialogTitle>
              {created ? "Copy this invite link" : "Make a link"}
            </DialogTitle>
          }
          description={
            <DialogDescription>
              {created
                ? "Share it with the people you want to invite."
                : INVITE_LINK_ACCESS_NOTICE}
            </DialogDescription>
          }
          closeLabel="Close make a link"
          closeDisabled={create.isPending}
          onClose={onClose}
        />
        {created ? (
          <>
            <div ref={resultRef} className="flex min-w-0 flex-col gap-4">
              <OneTimeSecret
                label="Invite link"
                value={created.url}
                copyLabel="Copy link"
              >
                <p>
                  This link shows only now. If you lose it, turn off this link
                  and make a new one.
                </p>
              </OneTimeSecret>
            </div>
            <DialogFrameFooter>
              <DialogFooter className="mt-0">
                <Button type="button" variant="secondary" onClick={onClose}>
                  Close
                </Button>
              </DialogFooter>
            </DialogFrameFooter>
          </>
        ) : (
          <>
            <form
              id={`${id}-form`}
              noValidate
              className="flex min-w-0 flex-col gap-4"
              onSubmit={submit}
            >
              <Field invalid={Boolean(errors.note)}>
                <FieldLabel htmlFor={`${id}-note`}>Note</FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id={`${id}-note`}
                      maxLength={INVITE_LINK_NOTE_MAX}
                      autoComplete="off"
                      disabled={create.isPending}
                      aria-invalid={Boolean(errors.note)}
                      aria-describedby={
                        errors.note ? `${id}-note-error` : undefined
                      }
                      value={draft.note}
                      onChange={(event) => {
                        const note = event.target.value;
                        setDraft((current) => ({ ...current, note }));
                        setErrors((current) => ({
                          ...current,
                          note: undefined,
                        }));
                      }}
                    />
                  }
                />
                {errors.note ? (
                  <FieldError match id={`${id}-note-error`}>
                    {errors.note}
                  </FieldError>
                ) : null}
              </Field>

              <Field>
                <FieldLabel htmlFor={`${id}-role`}>Role</FieldLabel>
                <FieldControl
                  render={
                    <NativeSelect
                      id={`${id}-role`}
                      disabled={create.isPending}
                      value={draft.role}
                      onChange={(event) => {
                        const nextRole = event.target.value as InviteLinkRole;
                        if (nextRole !== "member" && nextRole !== "guest")
                          return;
                        setDraft((current) => ({ ...current, role: nextRole }));
                        setErrors((current) => ({
                          ...current,
                          guestEndsOn: undefined,
                        }));
                      }}
                    >
                      <NativeSelectOption value="member">
                        Member
                      </NativeSelectOption>
                      <NativeSelectOption value="guest">
                        Guest
                      </NativeSelectOption>
                    </NativeSelect>
                  }
                />
              </Field>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field invalid={Boolean(errors.days)}>
                  <FieldLabel htmlFor={`${id}-days`}>Days</FieldLabel>
                  <FieldControl
                    render={
                      <Input
                        id={`${id}-days`}
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={4}
                        className="tabular-nums"
                        disabled={create.isPending}
                        aria-invalid={Boolean(errors.days)}
                        aria-describedby={
                          errors.days
                            ? `${id}-days-help ${id}-days-error`
                            : `${id}-days-help`
                        }
                        value={draft.days}
                        onChange={(event) => {
                          const days = event.target.value;
                          setDraft((current) => ({ ...current, days }));
                          setErrors((current) => ({
                            ...current,
                            days: undefined,
                          }));
                        }}
                      />
                    }
                  />
                  <FieldDescription id={`${id}-days-help`}>
                    From {INVITE_LINK_DAYS_MIN} to {INVITE_LINK_DAYS_MAX} days.
                  </FieldDescription>
                  {errors.days ? (
                    <FieldError match id={`${id}-days-error`}>
                      {errors.days}
                    </FieldError>
                  ) : null}
                </Field>

                <Field invalid={Boolean(errors.maxUses)}>
                  <FieldLabel htmlFor={`${id}-maxUses`}>People</FieldLabel>
                  <FieldControl
                    render={
                      <Input
                        id={`${id}-maxUses`}
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={4}
                        className="tabular-nums"
                        disabled={create.isPending}
                        aria-invalid={Boolean(errors.maxUses)}
                        aria-describedby={
                          errors.maxUses
                            ? `${id}-maxUses-help ${id}-maxUses-error`
                            : `${id}-maxUses-help`
                        }
                        value={draft.maxUses}
                        onChange={(event) => {
                          const maxUses = event.target.value;
                          setDraft((current) => ({ ...current, maxUses }));
                          setErrors((current) => ({
                            ...current,
                            maxUses: undefined,
                          }));
                        }}
                      />
                    }
                  />
                  <FieldDescription id={`${id}-maxUses-help`}>
                    From {INVITE_LINK_MAX_USES_MIN} to{" "}
                    {INVITE_LINK_MAX_USES_MAX} people.
                  </FieldDescription>
                  {errors.maxUses ? (
                    <FieldError match id={`${id}-maxUses-error`}>
                      {errors.maxUses}
                    </FieldError>
                  ) : null}
                </Field>
              </div>

              <div className="flex min-h-11 items-center justify-between gap-4">
                <div className="min-w-0">
                  <label
                    htmlFor={`${id}-approval`}
                    className="block cursor-pointer text-sm font-medium"
                  >
                    Require approval
                  </label>
                  <p
                    id={`${id}-approval-help`}
                    className="text-muted-foreground text-xs"
                  >
                    An administrator must approve each person first.
                  </p>
                </div>
                <Switch
                  id={`${id}-approval`}
                  checked={draft.approval}
                  disabled={create.isPending}
                  aria-describedby={`${id}-approval-help`}
                  onCheckedChange={(approval) =>
                    setDraft((current) => ({ ...current, approval }))
                  }
                />
              </div>

              {draft.role === "guest" ? (
                <Field invalid={Boolean(errors.guestEndsOn)}>
                  <FieldLabel htmlFor={`${id}-guestEndsOn`}>
                    Guest access ends
                  </FieldLabel>
                  <FieldControl
                    render={
                      <Input
                        id={`${id}-guestEndsOn`}
                        type="date"
                        min={minDate}
                        max={maxDate}
                        disabled={create.isPending}
                        aria-invalid={Boolean(errors.guestEndsOn)}
                        aria-describedby={
                          errors.guestEndsOn
                            ? `${id}-guestEndsOn-help ${id}-guestEndsOn-error`
                            : `${id}-guestEndsOn-help`
                        }
                        value={draft.guestEndsOn}
                        onChange={(event) => {
                          const guestEndsOn = event.target.value;
                          setDraft((current) => ({ ...current, guestEndsOn }));
                          setErrors((current) => ({
                            ...current,
                            guestEndsOn: undefined,
                          }));
                        }}
                      />
                    }
                  />
                  <FieldDescription id={`${id}-guestEndsOn-help`}>
                    UTC date, at most {GUEST_ACCESS_MAX_DAYS_AHEAD} days ahead.
                  </FieldDescription>
                  {errors.guestEndsOn ? (
                    <FieldError match id={`${id}-guestEndsOn-error`}>
                      {errors.guestEndsOn}
                    </FieldError>
                  ) : null}
                </Field>
              ) : null}

              {create.error ? (
                <Alert
                  role="alert"
                  variant="destructive"
                  reference={apiErrorReference(create.error)}
                >
                  {inviteLinkErrorMessage(
                    create.error,
                    "The invite link could not be created. Try again.",
                  )}
                </Alert>
              ) : null}
            </form>
            <DialogFrameFooter>
              <DialogFooter className="mt-0">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={create.isPending}
                  onClick={onClose}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form={`${id}-form`}
                  pending={create.isPending}
                  pendingLabel="Creating…"
                >
                  Make link
                </Button>
              </DialogFooter>
            </DialogFrameFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
