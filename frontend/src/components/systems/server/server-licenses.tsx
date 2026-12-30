"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DataTableCard,
  dataTableHeadClassName,
} from "@/components/ui/data-table";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { SkeletonRows } from "@/components/ui/skeleton-parts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "@/components/ui/toast";
import { apiErrorReference } from "@/lib/api-errors";

import { useWorkspaceInteractionSuspended } from "../shared/runtime/workspace-identity";
import {
  licenseLevelsOptions,
  previewLicenseLevel,
  serverAccountKeys,
  updateLicenseLevel,
  type LicenseLevel,
} from "./adapters/server-accounts-api";
import { ServerChangeDialog } from "./server-change-dialog";
import {
  LIMIT_NAMES,
  changedNumbers,
  limitText,
  lowersLevel,
  organizationsAboveText,
  readNumbers,
  type NumberDraft,
} from "./server-license-rules";
import { ServerNumberFields } from "./server-number-fields";
import { ServerPage } from "./server-page";

type OpenDialog = {
  key: number;
  level: LicenseLevel;
  opener: HTMLElement | null;
};

/** The numbers of each license level. A change applies to every account of the level. */
export function ServerLicenses() {
  const suspended = useWorkspaceInteractionSuspended();
  const query = useQuery({ ...licenseLevelsOptions(), enabled: !suspended });
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogCount = useRef(0);
  const levels = query.data?.items ?? [];

  function change(level: LicenseLevel, opener: HTMLElement) {
    dialogCount.current += 1;
    setDialog({ key: dialogCount.current, level, opener });
    setDialogOpen(true);
  }

  return (
    <ServerPage
      title="Licenses"
      actions={
        <Button
          type="button"
          variant="ghost"
          aria-busy={query.isFetching || undefined}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              query.isFetching && query.data
                ? "motion-safe:animate-spin"
                : undefined
            }
          />
          Refresh
        </Button>
      }
    >
      <p className="text-muted-foreground max-w-prose text-sm">
        The most that an organization can have at each level. The level comes
        from the account that owns the organization.
      </p>
      {query.isError ? (
        <ReadError
          message={
            query.data
              ? "The levels could not be refreshed. The last numbers are still shown."
              : "The levels could not be loaded."
          }
          reference={apiErrorReference(query.error)}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      <LoadingRegion
        loading={query.isPending}
        label="Loading license levels…"
        skeleton={
          <DataTableCard>
            <SkeletonRows
              cells={[
                { kind: "text" },
                { kind: "text", width: 56 },
                { kind: "text", width: 56 },
                { kind: "text", width: 56 },
              ]}
              grid="minmax(0,1fr) 9rem 9rem 9rem"
              rows={8}
              seed={53}
            />
          </DataTableCard>
        }
      >
        {levels.length > 0 ? (
          <>
            <DataTableCard className="hidden md:flex">
              <Table aria-label="License levels" className="table-fixed">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead scope="col" className={dataTableHeadClassName}>
                      Limit
                    </TableHead>
                    {levels.map((level) => (
                      <TableHead
                        key={level.level}
                        scope="col"
                        className={dataTableHeadClassName}
                      >
                        {level.name}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow className="h-11 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="text-foreground px-3 py-1 font-normal"
                    >
                      Accounts at this level
                    </TableHead>
                    {levels.map((level) => (
                      <TableCell
                        key={level.level}
                        className="px-3 py-1 tabular-nums"
                      >
                        {limitText(level.account_count)}
                      </TableCell>
                    ))}
                  </TableRow>
                  {levels[0]!.limits.map((row) => (
                    <TableRow
                      key={row.limit}
                      className="h-11 hover:bg-transparent"
                    >
                      <TableHead
                        scope="row"
                        className="text-foreground px-3 py-1 font-normal"
                      >
                        {LIMIT_NAMES[row.limit]}
                      </TableHead>
                      {levels.map((level) => {
                        const item = level.limits.find(
                          (one) => one.limit === row.limit,
                        );
                        return (
                          <TableCell
                            key={level.level}
                            className="px-3 py-1 tabular-nums"
                          >
                            {item ? <LimitNumber item={item} /> : "—"}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                  <TableRow className="hover:bg-transparent">
                    <TableCell className="px-3 py-2" />
                    {levels.map((level) => (
                      <TableCell key={level.level} className="px-3 py-2">
                        <ChangeButton level={level} onChange={change} />
                      </TableCell>
                    ))}
                  </TableRow>
                </TableBody>
              </Table>
            </DataTableCard>
            <div className="flex min-w-0 flex-col gap-4 md:hidden">
              {levels.map((level) => (
                <DataTableCard key={level.level}>
                  <div className="border-border flex items-center justify-between gap-3 border-b px-4 py-2">
                    <div className="min-w-0">
                      <h2 data-slot="section-title" className="font-semibold">
                        {level.name}
                      </h2>
                      <p className="text-muted-foreground text-xs">
                        {limitText(level.account_count)}{" "}
                        {level.account_count === 1 ? "account" : "accounts"}
                      </p>
                    </div>
                    <ChangeButton level={level} onChange={change} />
                  </div>
                  <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 px-4 py-3 text-sm">
                    {level.limits.map((item) => (
                      <div key={item.limit} className="contents">
                        <dt className="text-muted-foreground">
                          {LIMIT_NAMES[item.limit]}
                        </dt>
                        <dd className="text-right tabular-nums">
                          <LimitNumber item={item} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </DataTableCard>
              ))}
            </div>
          </>
        ) : null}
      </LoadingRegion>
      {dialog ? (
        <LevelDialog
          key={dialog.key}
          level={dialog.level}
          open={dialogOpen && !suspended}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}
    </ServerPage>
  );
}

function LimitNumber({ item }: { item: LicenseLevel["limits"][number] }) {
  return (
    <>
      {limitText(item.value)}
      {item.value !== item.default_value ? (
        <span className="text-muted-foreground">
          {" "}
          · normally {limitText(item.default_value)}
        </span>
      ) : null}
    </>
  );
}

function ChangeButton({
  level,
  onChange,
}: {
  level: LicenseLevel;
  onChange: (level: LicenseLevel, opener: HTMLElement) => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Change ${level.name}`}
      onClick={(event) => onChange(level, event.currentTarget)}
    >
      Change…
    </Button>
  );
}

function LevelDialog({
  level,
  open,
  opener,
  onClose,
  onClosed,
}: {
  level: LicenseLevel;
  open: boolean;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<NumberDraft>(() =>
    Object.fromEntries(
      level.limits
        .filter((item) => item.value !== item.default_value)
        .map((item) => [item.limit, String(item.value ?? "")]),
    ),
  );
  // The numbers the person was warned about; other numbers need a new check.
  const [warned, setWarned] = useState<{
    numbers: string;
    text: string;
  } | null>(null);
  const { numbers, errors } = readNumbers(draft, level);
  const next = changedNumbers(numbers, level);
  const key = JSON.stringify(next);
  const saved = JSON.stringify(
    changedNumbers(
      Object.fromEntries(
        level.limits.map((item) => [item.limit, item.value ?? undefined]),
      ),
      level,
    ),
  );
  const confirmed = warned?.numbers === key;
  const save = useMutation({
    gcTime: 0,
    mutationFn: async (password: string): Promise<"saved" | "warned"> => {
      if (!confirmed && lowersLevel(next, level)) {
        const text = organizationsAboveText(
          await previewLicenseLevel(level.level, next),
        );
        if (text) {
          setWarned({ numbers: key, text });
          return "warned";
        }
      }
      await updateLicenseLevel(level.level, {
        limits: next,
        revision: level.revision,
        password,
      });
      return "saved";
    },
    onSuccess: async (result) => {
      if (result === "warned") return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: serverAccountKeys.levels() }),
        queryClient.invalidateQueries({
          queryKey: serverAccountKeys.accounts(),
        }),
      ]);
      toast.add({ title: `${level.name} changed`, type: "success" });
      onClose();
    },
  });
  return (
    <ServerChangeDialog
      open={open}
      title={`Change ${level.name}`}
      description="An empty field uses the starting number. The change works at once for every organization of this level."
      rows={[]}
      submitLabel={confirmed ? "Save anyway" : "Save numbers"}
      pendingLabel="Saving…"
      blockedReason={
        Object.keys(errors).length > 0
          ? "Correct the numbers first."
          : key === saved
            ? "Change a number first."
            : null
      }
      pending={save.isPending}
      failure={save.error}
      staleMessage="These numbers changed in the meantime. Close this window and open it again to see the newest ones."
      fallbackMessage="The numbers could not be saved. Try again."
      opener={opener}
      onSubmit={(password) => save.mutate(password)}
      onClose={onClose}
      onClosed={onClosed}
    >
      <ServerNumberFields
        level={level}
        draft={draft}
        errors={errors}
        disabled={save.isPending}
        emptyText={(item) => limitText(item.default_value)}
        onChange={(limit, value) =>
          setDraft((current) => ({ ...current, [limit]: value }))
        }
      />
      {confirmed && warned ? (
        <Alert role="alert" variant="warning">
          {warned.text}
        </Alert>
      ) : null}
    </ServerChangeDialog>
  );
}
