"use client";

import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { dataTableHeadClassName } from "@/components/ui/data-table";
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
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { membershipRoleLabels } from "@/lib/auth-api";
import { cn } from "@/lib/utils";

import { CardHeader, cardClassName } from "../../manage/components/panel-ui";
import { accessKeys } from "../adapters/access-keys";
import {
  approveJoinRequest,
  declineJoinRequest,
  inviteLinksKeys,
  type JoinRequestItem,
} from "../adapters/invite-links-api";
import {
  inviteLinkErrorMessage,
  isInviteLinkRefused,
  joinRequestReasonText,
} from "../helpers/invite-links";

type PendingAction = {
  id: string;
  kind: "approve" | "decline";
};

export function JoinRequestsSection({
  query,
  disabled = false,
}: {
  query: UseQueryResult<{ items: JoinRequestItem[] }>;
  disabled?: boolean;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionError, setActionError] = useState<{
    message: string;
    reference?: string;
  } | null>(null);
  const inFlight = useRef(false);

  const refused = isInviteLinkRefused(query.error);
  const items = refused ? [] : (query.data?.items ?? []);

  async function runAction(item: JoinRequestItem, kind: "approve" | "decline") {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setPending({ id: item.id, kind });
    setActionError(null);
    try {
      if (kind === "approve") {
        await approveJoinRequest(item.id);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: inviteLinksKeys.all() }),
          queryClient.invalidateQueries({ queryKey: accessKeys.users }),
        ]);
        toast.add({ title: "Request approved", type: "success" });
      } else {
        await declineJoinRequest(item.id);
        await queryClient.invalidateQueries({
          queryKey: inviteLinksKeys.all(),
        });
        toast.add({ title: "Request declined", type: "success" });
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === "request_ended") {
        void queryClient.invalidateQueries({ queryKey: inviteLinksKeys.all() });
      }
      setActionError({
        message: inviteLinkErrorMessage(
          error,
          kind === "approve"
            ? "The request could not be approved. Try again."
            : "The request could not be declined. Try again.",
          { preferServerConflict: kind === "approve" },
        ),
        reference: apiErrorReference(error),
      });
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  return (
    <section
      aria-labelledby={`${id}-requests-title`}
      className={cn(cardClassName, "overflow-clip")}
    >
      <CardHeader id={`${id}-requests-title`}>Requests</CardHeader>

      {actionError ? (
        <div className="border-border border-b px-4 py-3">
          <Alert
            role="alert"
            variant="destructive"
            reference={actionError.reference}
          >
            {actionError.message}
          </Alert>
        </div>
      ) : null}

      {refused ? (
        <div className="p-4">
          <Alert role="alert" variant="destructive">
            You do not have permission to view join requests.
          </Alert>
        </div>
      ) : query.isError ? (
        <div className="p-4">
          <ReadError
            message={
              query.data
                ? "Requests could not be refreshed. The last list is still shown."
                : "Requests could not be loaded."
            }
            reference={apiErrorReference(query.error)}
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        </div>
      ) : null}

      {!refused ? (
        <LoadingRegion
          loading={query.isPending}
          label="Loading join requests…"
          skeleton={
            <SkeletonRows
              cells={[
                { kind: "text" },
                { kind: "text", width: 160 },
                { kind: "text", width: 80 },
                { kind: "text", width: 120 },
              ]}
              grid="minmax(0,1fr) 12rem 6rem 10rem"
              rows={2}
              seed={41}
            />
          }
        >
          {items.length === 0 && !query.isError ? (
            <p className="text-muted-foreground p-4 text-sm">No one waits.</p>
          ) : items.length > 0 ? (
            <>
              <div className="hidden md:block">
                <Table aria-label="Join requests">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead scope="col" className={dataTableHeadClassName}>
                        Name
                      </TableHead>
                      <TableHead scope="col" className={dataTableHeadClassName}>
                        Email
                      </TableHead>
                      <TableHead scope="col" className={dataTableHeadClassName}>
                        Role
                      </TableHead>
                      <TableHead scope="col" className={dataTableHeadClassName}>
                        Reason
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
                    {items.map((item) => {
                      const rowBusy = pending?.id === item.id;
                      const busyElsewhere = pending !== null && !rowBusy;
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="px-3 py-2 font-medium wrap-anywhere">
                            <span>{item.name}</span>
                            {item.note.trim() ? (
                              <span className="text-muted-foreground block text-xs font-normal">
                                {item.note}
                              </span>
                            ) : null}
                          </TableCell>
                          <TableCell className="px-3 py-2 wrap-anywhere">
                            {item.email}
                          </TableCell>
                          <TableCell className="px-3 py-2 whitespace-nowrap">
                            {membershipRoleLabels[item.role]}
                          </TableCell>
                          <TableCell className="px-3 py-2">
                            {joinRequestReasonText(item.reason)}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-right">
                            <div className="inline-flex items-center justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                aria-label={`Approve ${item.name}`}
                                disabled={disabled || busyElsewhere || rowBusy}
                                pending={rowBusy && pending?.kind === "approve"}
                                pendingLabel="Approving…"
                                onClick={() => void runAction(item, "approve")}
                              >
                                Approve
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                aria-label={`Decline ${item.name}`}
                                disabled={disabled || busyElsewhere || rowBusy}
                                pending={rowBusy && pending?.kind === "decline"}
                                pendingLabel="Declining…"
                                onClick={() => void runAction(item, "decline")}
                              >
                                Decline
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <ul
                aria-label="Join requests"
                className="divide-border divide-y md:hidden"
              >
                {items.map((item) => {
                  const rowBusy = pending?.id === item.id;
                  const busyElsewhere = pending !== null && !rowBusy;
                  return (
                    <li
                      key={item.id}
                      className="flex min-w-0 flex-col gap-2 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="font-medium wrap-anywhere">{item.name}</p>
                        <p className="text-muted-foreground text-sm wrap-anywhere">
                          {item.email}
                        </p>
                      </div>
                      <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
                        <span>{membershipRoleLabels[item.role]}</span>
                        <span>{joinRequestReasonText(item.reason)}</span>
                        {item.note.trim() ? <span>{item.note}</span> : null}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          aria-label={`Approve ${item.name}`}
                          disabled={disabled || busyElsewhere || rowBusy}
                          pending={rowBusy && pending?.kind === "approve"}
                          pendingLabel="Approving…"
                          onClick={() => void runAction(item, "approve")}
                        >
                          Approve
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          aria-label={`Decline ${item.name}`}
                          disabled={disabled || busyElsewhere || rowBusy}
                          pending={rowBusy && pending?.kind === "decline"}
                          pendingLabel="Declining…"
                          onClick={() => void runAction(item, "decline")}
                        >
                          Decline
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </LoadingRegion>
      ) : null}
    </section>
  );
}
