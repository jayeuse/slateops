"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dataTableHeadClassName } from "@/components/ui/data-table";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { SkeletonRows } from "@/components/ui/skeleton-parts";
import { StatusWord } from "@/components/ui/status-word";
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
import { membershipRoleLabels } from "@/lib/auth-api";
import { formatWorkspaceDateTime } from "@/lib/date-time-display";
import { cn } from "@/lib/utils";

import { CardHeader, cardClassName } from "../../manage/components/panel-ui";
import { utcDayText } from "../../server/server-registration-rules";
import { subscribeWorkspaceUpdates } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import {
  inviteLinksKeys,
  inviteLinksOptions,
  joinRequestsOptions,
  turnOffInviteLink,
  type InviteLinkItem,
} from "../adapters/invite-links-api";
import {
  INVITE_LINK_STATUS_META,
  inviteLinkErrorMessage,
  inviteLinkStatusWord,
  inviteLinkUsesText,
  isInviteLinkRefused,
  shouldRefreshInviteLinks,
} from "../helpers/invite-links";
import { AccessHeaderActions } from "./access-header-actions";
import { MakeInviteLinkDialog } from "./invite-link-dialog";
import { JoinRequestsSection } from "./join-requests";

type OpenDialog =
  | { kind: "make"; key: number; opener: HTMLElement | null }
  | {
      kind: "turn-off";
      key: number;
      link: InviteLinkItem;
      opener: HTMLElement | null;
    };

function TurnOffLinkDialog({
  open,
  link,
  opener,
  onClose,
  onClosed,
}: {
  open: boolean;
  link: InviteLinkItem;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const queryClient = useQueryClient();
  const turnOff = useMutation({
    gcTime: 0,
    mutationFn: () => turnOffInviteLink(link.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: inviteLinksKeys.links(),
      });
      toast.add({ title: "Invite link turned off", type: "success" });
      onClose();
    },
  });

  const name = link.note.trim() ? `"${link.note.trim()}"` : "this link";

  return (
    <ConfirmDialog
      open={open}
      title="Turn off link?"
      description={`New people cannot use ${name} anymore. Waiting requests stay open.`}
      confirmLabel="Turn off"
      pendingLabel="Turning off…"
      tone="destructive"
      pending={turnOff.isPending}
      error={
        turnOff.error
          ? inviteLinkErrorMessage(
              turnOff.error,
              "The link could not be turned off. Try again.",
            )
          : undefined
      }
      errorReference={apiErrorReference(turnOff.error)}
      finalFocus={() => (opener?.isConnected ? opener : true)}
      onConfirm={() => turnOff.mutate()}
      onCancel={onClose}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    />
  );
}

export function InviteLinksView() {
  const id = useId();
  const queryClient = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const region = useWorkspaceDisplayRegion();
  const requestsQuery = useQuery({
    ...joinRequestsOptions(),
    enabled: !suspended,
  });
  const linksQuery = useQuery({
    ...inviteLinksOptions(),
    enabled: !suspended,
  });
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogCount = useRef(0);

  useEffect(() => {
    if (suspended) return;
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: inviteLinksKeys.all() });
    };
    return subscribeWorkspaceUpdates((event) => {
      if (shouldRefreshInviteLinks(event)) refresh();
    }, refresh);
  }, [queryClient, suspended]);

  const linksRefused = isInviteLinkRefused(linksQuery.error);
  const links = linksRefused ? [] : (linksQuery.data?.items ?? []);
  const refreshing = requestsQuery.isFetching || linksQuery.isFetching;

  function openMake(opener: HTMLElement) {
    dialogCount.current += 1;
    setDialog({ kind: "make", key: dialogCount.current, opener });
    setDialogOpen(true);
  }

  function openTurnOff(link: InviteLinkItem, opener: HTMLElement) {
    dialogCount.current += 1;
    setDialog({ kind: "turn-off", key: dialogCount.current, link, opener });
    setDialogOpen(true);
  }

  function refreshAll() {
    void Promise.all([requestsQuery.refetch(), linksQuery.refetch()]);
  }

  return (
    <div className="flex min-w-0 flex-col gap-4 pb-4">
      <AccessHeaderActions>
        <Button
          type="button"
          variant="ghost"
          aria-busy={refreshing || undefined}
          disabled={suspended || refreshing}
          onClick={refreshAll}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              refreshing && (requestsQuery.data || linksQuery.data)
                ? "motion-safe:animate-spin"
                : undefined
            }
          />
          Refresh
        </Button>
        <Button
          type="button"
          disabled={suspended || linksRefused}
          onClick={(event) => openMake(event.currentTarget)}
        >
          Make a link
        </Button>
      </AccessHeaderActions>

      <JoinRequestsSection query={requestsQuery} disabled={suspended} />

      <section
        aria-labelledby={`${id}-links-title`}
        className={cn(cardClassName, "overflow-clip")}
      >
        <CardHeader id={`${id}-links-title`}>Links</CardHeader>

        {linksRefused ? (
          <div className="p-4">
            <Alert role="alert" variant="destructive">
              You do not have permission to view invite links.
            </Alert>
          </div>
        ) : linksQuery.isError ? (
          <div className="p-4">
            <ReadError
              message={
                linksQuery.data
                  ? "Links could not be refreshed. The last list is still shown."
                  : "Links could not be loaded."
              }
              reference={apiErrorReference(linksQuery.error)}
              retrying={linksQuery.isFetching}
              onRetry={() => void linksQuery.refetch()}
            />
          </div>
        ) : null}

        {!linksRefused ? (
          <LoadingRegion
            loading={linksQuery.isPending}
            label="Loading invite links…"
            skeleton={
              <SkeletonRows
                cells={[
                  { kind: "text" },
                  { kind: "text", width: 72 },
                  { kind: "text", width: 64 },
                  { kind: "text", width: 96 },
                ]}
                grid="minmax(0,1fr) 6rem 5rem 8rem"
                rows={3}
                seed={53}
              />
            }
          >
            {links.length === 0 && !linksQuery.isError ? (
              <p className="text-muted-foreground p-4 text-sm">
                No invite links yet.
              </p>
            ) : links.length > 0 ? (
              <>
                <div className="hidden md:block">
                  <Table aria-label="Invite links">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Note
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Role
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Approval
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          People
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Ends
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Maker
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Status
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={cn(dataTableHeadClassName, "text-right")}
                        >
                          Actions
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {links.map((link) => {
                        const label = link.note.trim() || "No note";
                        const meta = INVITE_LINK_STATUS_META[link.status];
                        return (
                          <TableRow key={link.id}>
                            <TableCell className="px-3 py-2 font-medium wrap-anywhere">
                              <span>{label}</span>
                              {link.guest_access_ends_at ? (
                                <span className="text-muted-foreground block text-xs font-normal tabular-nums">
                                  Guest ends{" "}
                                  {utcDayText(link.guest_access_ends_at)}
                                </span>
                              ) : null}
                            </TableCell>
                            <TableCell className="px-3 py-2 whitespace-nowrap">
                              {membershipRoleLabels[link.role]}
                            </TableCell>
                            <TableCell className="px-3 py-2 whitespace-nowrap">
                              {link.approval ? "Yes" : "No"}
                            </TableCell>
                            <TableCell className="px-3 py-2 whitespace-nowrap tabular-nums">
                              {inviteLinkUsesText(link.uses, link.max_uses)}
                            </TableCell>
                            <TableCell className="px-3 py-2 whitespace-nowrap tabular-nums">
                              {formatWorkspaceDateTime(link.ends_at, region, {
                                dateStyle: "medium",
                                timeStyle: "short",
                              })}
                            </TableCell>
                            <TableCell className="px-3 py-2 wrap-anywhere">
                              {link.maker.name}
                            </TableCell>
                            <TableCell className="px-3 py-2">
                              <StatusWord
                                word={inviteLinkStatusWord(link.status)}
                                tone={meta.tone}
                              />
                            </TableCell>
                            <TableCell className="px-3 py-2 text-right">
                              {link.status === "active" ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={
                                    link.note.trim()
                                      ? `Turn off link ${link.note.trim()}`
                                      : "Turn off link"
                                  }
                                  disabled={suspended}
                                  onClick={(event) =>
                                    openTurnOff(link, event.currentTarget)
                                  }
                                >
                                  Turn off
                                </Button>
                              ) : null}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <ul
                  aria-label="Invite links"
                  className="divide-border divide-y md:hidden"
                >
                  {links.map((link) => {
                    const label = link.note.trim() || "No note";
                    const meta = INVITE_LINK_STATUS_META[link.status];
                    return (
                      <li
                        key={link.id}
                        className="flex min-w-0 flex-col gap-2 px-4 py-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 font-medium wrap-anywhere">
                            {label}
                          </span>
                          <StatusWord
                            word={inviteLinkStatusWord(link.status)}
                            tone={meta.tone}
                          />
                        </div>
                        <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
                          <span>{membershipRoleLabels[link.role]}</span>
                          <span>Approval: {link.approval ? "Yes" : "No"}</span>
                          <span>
                            {inviteLinkUsesText(link.uses, link.max_uses)}
                          </span>
                          <span>
                            Ends{" "}
                            {formatWorkspaceDateTime(link.ends_at, region, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </span>
                          {link.guest_access_ends_at ? (
                            <span>
                              Guest ends {utcDayText(link.guest_access_ends_at)}
                            </span>
                          ) : null}
                          <span>Maker: {link.maker.name}</span>
                        </div>
                        {link.status === "active" ? (
                          <Button
                            type="button"
                            variant="outline"
                            className="self-start"
                            aria-label={
                              link.note.trim()
                                ? `Turn off link ${link.note.trim()}`
                                : "Turn off link"
                            }
                            disabled={suspended}
                            onClick={(event) =>
                              openTurnOff(link, event.currentTarget)
                            }
                          >
                            Turn off
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </LoadingRegion>
        ) : null}
      </section>

      {dialog?.kind === "make" ? (
        <MakeInviteLinkDialog
          key={dialog.key}
          open={dialogOpen && !suspended}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === "turn-off" ? (
        <TurnOffLinkDialog
          key={dialog.key}
          open={dialogOpen && !suspended}
          link={dialog.link}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
