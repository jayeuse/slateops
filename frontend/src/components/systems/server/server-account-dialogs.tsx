"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import type { DialogRow } from "@/components/settings/components/dialog-rows";
import { AdvancedSection } from "@/components/ui/advanced-section";
import { Button } from "@/components/ui/button";
import { FieldErrorText } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ReadError } from "@/components/ui/read-error";
import { toast } from "@/components/ui/toast";
import { apiErrorReference } from "@/lib/api-errors";

import {
  disableAccount,
  enableAccount,
  endAccountLicense,
  endAccountSessions,
  licenseLevelsOptions,
  serverAccountKeys,
  setAccountLicense,
  type PaidLevel,
  type ServerAccount,
} from "./adapters/server-accounts-api";
import { ServerChangeDialog } from "./server-change-dialog";
import {
  LEVEL_NAMES,
  addMonths,
  licenseDatesError,
  readNumbers,
  serverToday,
  type NumberDraft,
} from "./server-license-rules";
import { ServerNumberFields, levelNumberText } from "./server-number-fields";

export type AccountDialogKind =
  "license" | "end-license" | "disable" | "enable" | "end-sessions";

type AccountDialogProps = {
  account: ServerAccount;
  open: boolean;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
};

const STALE_LICENSE =
  "The license of this account changed in the meantime. Close this window and open it again to see the newest one.";

export function ServerAccountDialog({
  kind,
  ...props
}: AccountDialogProps & { kind: AccountDialogKind }) {
  return kind === "license" ? (
    <LicenseDialog {...props} />
  ) : (
    <ActionDialog kind={kind} {...props} />
  );
}

/** The accounts and the count beside each level read the change at once. */
function useRefreshAccounts() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: serverAccountKeys.accounts() }),
      queryClient.invalidateQueries({ queryKey: serverAccountKeys.levels() }),
    ]);
}

function LicenseDialog({
  account,
  open,
  opener,
  onClose,
  onClosed,
}: AccountDialogProps) {
  const id = useId();
  const refresh = useRefreshAccounts();
  const license = account.license;
  const today = serverToday();
  const [level, setLevel] = useState<PaidLevel>(license?.level ?? "office");
  const [starts, setStarts] = useState(license?.starts ?? today);
  const [ends, setEnds] = useState(license?.ends ?? addMonths(today, 1));
  const [draft, setDraft] = useState<NumberDraft>(() =>
    Object.fromEntries(
      Object.entries(license?.own_limits ?? {}).map(([limit, value]) => [
        limit,
        String(value),
      ]),
    ),
  );
  const levels = useQuery(licenseLevelsOptions());
  const numbersOfLevel = levels.data?.items.find(
    (item) => item.level === level,
  );
  const read = numbersOfLevel ? readNumbers(draft, numbersOfLevel) : null;
  const dateError = licenseDatesError(starts, ends, today);
  const hasNumberError = read !== null && Object.keys(read.errors).length > 0;
  const save = useMutation({
    gcTime: 0,
    mutationFn: (password: string) =>
      setAccountLicense(account.id, {
        level,
        starts,
        ends,
        own_limits: read?.numbers ?? {},
        revision: license?.revision ?? null,
        password,
      }),
    onSuccess: async () => {
      await refresh();
      toast.add({
        title: license ? "License changed" : "License given",
        type: "success",
      });
      onClose();
    },
  });

  // A longer license starts at its last day, or today when that is over.
  const extendFrom = ends > today ? ends : today;
  const rows: DialogRow[] = [
    {
      label: "Level",
      htmlFor: `${id}-level`,
      value: (
        <NativeSelect
          id={`${id}-level`}
          className="w-full"
          value={level}
          disabled={save.isPending}
          onChange={(event) =>
            setLevel(
              event.target.value === "headquarters" ? "headquarters" : "office",
            )
          }
        >
          <NativeSelectOption value="office">
            {LEVEL_NAMES.office}
          </NativeSelectOption>
          <NativeSelectOption value="headquarters">
            {LEVEL_NAMES.headquarters}
          </NativeSelectOption>
        </NativeSelect>
      ),
    },
    {
      label: "First day",
      htmlFor: `${id}-starts`,
      value: (
        <Input
          id={`${id}-starts`}
          type="date"
          value={starts}
          disabled={save.isPending}
          onChange={(event) => setStarts(event.target.value)}
        />
      ),
    },
    {
      label: "Last day",
      htmlFor: `${id}-ends`,
      value: (
        <>
          <Input
            id={`${id}-ends`}
            type="date"
            value={ends}
            disabled={save.isPending}
            aria-invalid={dateError ? true : undefined}
            aria-describedby={dateError ? `${id}-ends-error` : undefined}
            onChange={(event) => setEnds(event.target.value)}
          />
          {dateError ? (
            <FieldErrorText id={`${id}-ends-error`}>{dateError}</FieldErrorText>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {[
              { label: "Add 1 month", months: 1 },
              { label: "Add 1 year", months: 12 },
            ].map((step) => (
              <Button
                key={step.label}
                type="button"
                variant="outline"
                size="sm"
                disabled={save.isPending}
                onClick={() => setEnds(addMonths(extendFrom, step.months))}
              >
                {step.label}
              </Button>
            ))}
          </div>
        </>
      ),
    },
  ];

  return (
    <ServerChangeDialog
      open={open}
      title={license ? "Change license" : "Give a license"}
      description={
        <>
          For <span className="break-all">{account.email}</span>. It works in
          the organization that this person owns.
        </>
      }
      rows={rows}
      submitLabel={license ? "Save license" : "Give license"}
      pendingLabel="Saving…"
      blockedReason={
        dateError
          ? "Correct the dates first."
          : hasNumberError
            ? "Correct the own numbers first."
            : !read
              ? "Wait until the numbers of the levels are here."
              : null
      }
      pending={save.isPending}
      failure={save.error}
      staleMessage={STALE_LICENSE}
      fallbackMessage="The license could not be saved. Try again."
      opener={opener}
      onSubmit={(password) => save.mutate(password)}
      onClose={onClose}
      onClosed={onClosed}
    >
      {numbersOfLevel ? (
        <AdvancedSection
          title="Own numbers"
          storageKey="server-license-own-numbers"
          setCount={Object.keys(read?.numbers ?? {}).length}
          forceOpen={hasNumberError}
        >
          <p className="text-muted-foreground text-sm">
            Leave a field empty to use the number of the level.
          </p>
          <ServerNumberFields
            level={numbersOfLevel}
            draft={draft}
            errors={read?.errors ?? {}}
            disabled={save.isPending}
            emptyText={levelNumberText}
            onChange={(limit, value) =>
              setDraft((current) => ({ ...current, [limit]: value }))
            }
          />
        </AdvancedSection>
      ) : levels.isError ? (
        <ReadError
          message="The numbers of the levels could not be loaded."
          reference={apiErrorReference(levels.error)}
          retrying={levels.isFetching}
          onRetry={() => void levels.refetch()}
        />
      ) : null}
    </ServerChangeDialog>
  );
}

type ActionKind = Exclude<AccountDialogKind, "license">;

const ACTION_WORDS: Readonly<
  Record<
    ActionKind,
    {
      title: string;
      says: string;
      submit: string;
      pending: string;
      done: string;
      failed: string;
      destructive: boolean;
    }
  >
> = {
  "end-license": {
    title: "End license",
    says: "goes back to Free at once. Nothing is deleted. If their organization is above the Free limits, its members and guests can only read.",
    submit: "End license",
    pending: "Ending…",
    done: "License ended",
    failed: "The license could not be ended. Try again.",
    destructive: true,
  },
  disable: {
    title: "Disable account",
    says: "cannot sign in any more, and every open sign-in ends. Nothing is deleted.",
    submit: "Disable account",
    pending: "Disabling…",
    done: "Account disabled",
    failed: "The account could not be disabled. Try again.",
    destructive: true,
  },
  enable: {
    title: "Enable account",
    says: "can sign in again.",
    submit: "Enable account",
    pending: "Enabling…",
    done: "Account enabled",
    failed: "The account could not be enabled. Try again.",
    destructive: false,
  },
  "end-sessions": {
    title: "End sign-ins",
    says: "is signed out on every device and must sign in again.",
    submit: "End sign-ins",
    pending: "Ending…",
    done: "Sign-ins ended",
    failed: "The sign-ins could not be ended. Try again.",
    destructive: true,
  },
};

function ActionDialog({
  kind,
  account,
  open,
  opener,
  onClose,
  onClosed,
}: AccountDialogProps & { kind: ActionKind }) {
  const id = useId();
  const refresh = useRefreshAccounts();
  const [reason, setReason] = useState("");
  const words = ACTION_WORDS[kind];
  const revision = account.license?.revision;
  const action = useMutation({
    gcTime: 0,
    mutationFn: async (password: string): Promise<void> => {
      if (kind === "end-license") {
        if (revision !== undefined)
          await endAccountLicense(account.id, { revision, password });
      } else if (kind === "disable")
        await disableAccount(account.id, { password, reason: reason.trim() });
      else if (kind === "enable") await enableAccount(account.id, { password });
      else await endAccountSessions(account.id, { password });
    },
    onSuccess: async () => {
      await refresh();
      toast.add({ title: words.done, type: "success" });
      onClose();
    },
  });
  return (
    <ServerChangeDialog
      open={open}
      title={words.title}
      description={
        <>
          <span className="break-all">{account.email}</span> {words.says}
        </>
      }
      rows={
        kind === "disable"
          ? [
              {
                label: "Reason",
                htmlFor: `${id}-reason`,
                value: (
                  <Input
                    id={`${id}-reason`}
                    maxLength={200}
                    placeholder="Only you can see it"
                    value={reason}
                    disabled={action.isPending}
                    onChange={(event) => setReason(event.target.value)}
                  />
                ),
              },
            ]
          : []
      }
      submitLabel={words.submit}
      pendingLabel={words.pending}
      destructive={words.destructive}
      blockedReason={
        kind === "disable" && !reason.trim() ? "Write a reason first." : null
      }
      pending={action.isPending}
      failure={action.error}
      staleMessage={STALE_LICENSE}
      fallbackMessage={words.failed}
      opener={opener}
      onSubmit={(password) => action.mutate(password)}
      onClose={onClose}
      onClosed={onClosed}
    />
  );
}
