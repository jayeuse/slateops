"use client";

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Zap } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import {
  apiErrorMessage,
  apiErrorReference,
  isEditionRefusal,
} from "@/lib/api-errors";
import {
  approveAutomationApproval,
  getAutomationApprovalRefusal,
  withdrawAutomationApproval,
  type AutomationApprovalItem,
} from "../adapters/automation-approvals-api";
import {
  departmentApprovalsOptions,
  invalidateAutomationApprovalQueries,
} from "../adapters/automations-queries";
import {
  approvalActionLines,
  approvalStateBadge,
} from "../domain/approval-words";

const SKELETON_ROWS = ["a", "b"] as const;

function ApprovalsSkeleton() {
  return (
    <Card
      aria-hidden="true"
      className="w-full min-w-0 self-auto overflow-hidden"
    >
      <ul className="divide-border flex min-w-0 flex-col divide-y">
        {SKELETON_ROWS.map((row) => (
          <li
            key={row}
            className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
          >
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-44 max-w-full" />
              <Skeleton className="h-3.5 w-56 max-w-full" />
              <Skeleton className="h-3.5 w-72 max-w-full" />
            </div>
            <Skeleton className="h-11 w-24 shrink-0 xl:h-8" />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ApprovalRow({
  item,
  busy,
  error,
  onApprove,
  onWithdraw,
}: {
  item: AutomationApprovalItem;
  busy: boolean;
  error: string | null;
  onApprove: () => void;
  onWithdraw: () => void;
}) {
  const badge = approvalStateBadge(item.state);
  const summaryLines = item.actions.flatMap(approvalActionLines);
  const waiting = item.state === "waiting";
  return (
    <li className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Zap
            aria-hidden="true"
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="min-w-0 truncate text-sm font-medium">
            {item.automationName}
          </span>
          <Badge variant={badge.variant} className="shrink-0">
            {badge.label}
          </Badge>
        </div>
        <p className="text-muted-foreground text-xs wrap-anywhere">
          From {item.sourceDepartmentName} · {item.sourceModuleName}
        </p>
        {summaryLines.map((line, index) => (
          <p
            key={`${item.automationId}-summary-${index}`}
            className="text-xs leading-relaxed wrap-anywhere"
          >
            {line}
          </p>
        ))}
        {item.state === "approved" && item.approvedByName ? (
          <p className="text-muted-foreground text-xs wrap-anywhere">
            Approved by {item.approvedByName}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-danger-text text-xs wrap-anywhere">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {/* One button for both states, so keyboard focus stays on it after a change. */}
        <Button
          type="button"
          variant={waiting ? "secondary" : "outline"}
          className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
          aria-label={`${waiting ? "Approve" : "Withdraw"} ${item.automationName}`}
          pending={busy}
          pendingLabel={waiting ? "Approving…" : "Withdrawing…"}
          disabled={busy}
          onClick={waiting ? onApprove : onWithdraw}
        >
          {waiting ? "Approve" : "Withdraw"}
        </Button>
      </div>
    </li>
  );
}

/**
 * The target department's Approvals block (docs/specs/automations-approval.md
 * A7 to A9, AP-11): workflows from other departments that create records here,
 * with Approve and Withdraw. Managers of the target department only; the screen
 * already hides the page from everyone else.
 */
export function DepartmentAutomationApprovals({
  departmentId,
  enabled,
}: {
  departmentId: string;
  enabled: boolean;
}) {
  const id = useId();
  const headingId = `${id}-heading`;
  const queryClient = useQueryClient();
  const query = useQuery(departmentApprovalsOptions(departmentId, enabled));
  const [pending, setPending] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!enabled || isEditionRefusal(query.error)) return null;

  const items = query.data ?? [];
  if (!query.isPending && !query.isError && items.length === 0) return null;

  const changeApproval = async (
    item: AutomationApprovalItem,
    action: "approve" | "withdraw",
  ) => {
    if (pending) return;
    setPending(item.automationId);
    setErrors((current) => {
      if (!(item.automationId in current)) return current;
      const next = { ...current };
      delete next[item.automationId];
      return next;
    });
    try {
      if (action === "approve")
        await approveAutomationApproval(
          departmentId,
          item.automationId,
          item.fingerprint,
        );
      else await withdrawAutomationApproval(departmentId, item.automationId);
      await invalidateAutomationApprovalQueries(queryClient, departmentId);
    } catch (error) {
      const refusal = getAutomationApprovalRefusal(error);
      const message =
        refusal?.kind === "stale"
          ? "This automation changed. Reload to review it."
          : refusal?.kind === "missing"
            ? "This workflow no longer targets this department."
            : apiErrorMessage(
                error,
                action === "approve"
                  ? "Could not approve this workflow. Try again."
                  : "Could not withdraw this approval. Try again.",
              );
      setErrors((current) => ({ ...current, [item.automationId]: message }));
      if (refusal) void query.refetch();
    } finally {
      setPending(null);
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          data-slot="section-title"
          className="text-base font-semibold"
        >
          Approvals
        </h2>
        <p className="text-muted-foreground text-xs">
          Workflows from other departments that create records here
        </p>
      </div>

      <LoadingRegion
        loading={query.isPending}
        label="Loading approvals…"
        skeleton={<ApprovalsSkeleton />}
      >
        {query.isError && !query.data ? (
          <Alert
            role="alert"
            variant="destructive"
            reference={apiErrorReference(query.error)}
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <span>Approvals could not load.</span>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              onClick={() => void query.refetch()}
            >
              Try again
            </Button>
          </Alert>
        ) : (
          <Card className="w-full min-w-0 self-auto overflow-hidden">
            <ul
              aria-label="Automation approvals"
              className="divide-border flex min-w-0 flex-col divide-y"
            >
              {items.map((item) => (
                <ApprovalRow
                  key={item.automationId}
                  item={item}
                  busy={pending !== null}
                  error={errors[item.automationId] ?? null}
                  onApprove={() => void changeApproval(item, "approve")}
                  onWithdraw={() => void changeApproval(item, "withdraw")}
                />
              ))}
            </ul>
          </Card>
        )}
      </LoadingRegion>
    </section>
  );
}
