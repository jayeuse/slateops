"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  editionPriceWords,
  limitRows,
} from "@/components/systems/manage/domain/license-rules";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { SettingsRow } from "@/components/ui/settings-row";
import { SkeletonText } from "@/components/ui/skeleton-parts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";

import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import {
  myPlanOptions,
  type AccountPlan,
} from "@/components/systems/platform/adapters/plan-api";
import { planStateWords } from "../domain/plan";
import { FactValue, focusReturn } from "./rows";

/**
 * Plan in Account settings, cloud only (P8): the level of this account, its
 * last day, the use of the person's own organization, and how to get more.
 */
export function PlanSection({
  region,
}: {
  region: WorkspaceRegion | undefined;
}) {
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const query = useQuery({ ...myPlanOptions(), refetchOnMount: "always" });
  const identity = useQuery(authMeOptions());
  const plan = query.data;
  const hasAnyOrganization = (identity.data?.memberships.length ?? 0) > 0;
  // The section appears after the browser looked for the address's anchor.
  useEffect(() => {
    if (window.location.hash !== "#plan") return;
    title.current?.scrollIntoView({ block: "start" });
    title.current?.focus({ preventScroll: true });
  }, []);
  const state = plan
    ? planStateWords(plan, (value) => formatWorkspaceDate(value, region))
    : null;
  return (
    <section
      id="plan"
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
          Plan
        </h2>
      </div>
      <LoadingRegion
        loading={query.isPending}
        label="Loading your plan…"
        skeleton={<SkeletonText lines={2} seed={59} />}
      >
        {plan ? (
          <div className="grid min-w-0 gap-1">
            <SettingsRow label="Level">
              <FactValue
                action={
                  <Button
                    ref={opener}
                    type="button"
                    variant="outline"
                    onClick={() => setOpen(true)}
                  >
                    Limits and prices…
                  </Button>
                }
              >
                <span className="font-medium">{plan.name}</span>
                {state ? `, ${state}` : null}
              </FactValue>
            </SettingsRow>
            <SettingsRow label="Counts in">
              <p className="flex min-h-11 min-w-0 items-center break-words xl:min-h-8">
                {plan.own_organization
                  ? plan.own_organization.name
                  : hasAnyOrganization
                    ? "You do not own an organization. A plan counts only in the organization that you own."
                    : "No organization yet. A plan counts only in the organization that you own."}
              </p>
            </SettingsRow>
            {plan.read_only ? (
              <Alert variant="warning">
                Your organization uses more than this plan allows. Its members
                and guests can only read until it uses less.
              </Alert>
            ) : null}
            <PlanDialog
              plan={plan}
              open={open}
              onOpenChange={setOpen}
              finalFocus={() => focusReturn(opener.current, "plan")()}
            />
          </div>
        ) : query.isError ? (
          <ReadError
            message="Your plan could not be loaded."
            reference={apiErrorReference(query.error)}
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        ) : null}
      </LoadingRegion>
    </section>
  );
}

function PlanDialog({
  plan,
  open,
  onOpenChange,
  finalFocus,
}: {
  plan: AccountPlan;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: () => HTMLElement | false;
}) {
  const id = useId();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        finalFocus={finalFocus}
      >
        <DialogFrameHeader
          title={<DialogTitle>Limits and prices</DialogTitle>}
          description={
            <DialogDescription>
              {plan.own_organization
                ? `What ${plan.own_organization.name} uses on ${plan.name}.`
                : `What an organization that you own can have on ${plan.name}.`}
            </DialogDescription>
          }
          closeLabel="Close limits and prices"
          onClose={() => onOpenChange(false)}
        />
        <Table aria-label="Limits">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Limit</TableHead>
              {plan.own_organization ? (
                <TableHead scope="col" className="text-right">
                  In use
                </TableHead>
              ) : null}
              <TableHead scope="col" className="text-right">
                Most
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {limitRows(plan).map((row) => (
              <TableRow key={row.limit} className="hover:bg-transparent">
                <TableHead
                  scope="row"
                  className="text-foreground font-normal whitespace-normal"
                >
                  {row.label}
                  {row.full ? (
                    <span className="text-warn-text"> · full</span>
                  ) : null}
                </TableHead>
                {plan.own_organization ? (
                  <TableCell className="text-right tabular-nums">
                    {row.used}
                  </TableCell>
                ) : null}
                <TableCell className="text-right tabular-nums">
                  {row.allowed}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <section aria-labelledby={`${id}-prices`} className="min-w-0 text-sm">
          <h3 id={`${id}-prices`} className="font-semibold">
            Prices
          </h3>
          <dl className="mt-2 grid min-w-0 gap-2">
            {plan.plans.map((item) => (
              <div
                key={item.level}
                className="grid min-w-0 gap-x-4 sm:grid-cols-[8.5rem_minmax(0,1fr)]"
              >
                <dt className="font-medium">
                  {item.name}
                  {item.level === plan.level ? (
                    <span className="text-muted-foreground font-normal">
                      {" "}
                      · yours
                    </span>
                  ) : null}
                </dt>
                <dd className="text-muted-foreground min-w-0">
                  {editionPriceWords(item)}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-3">
            Office and Headquarters also have OpenComms, dashboards, reports,
            automations, the Gantt view and the audit viewer.
          </p>
          <p className="text-muted-foreground mt-2">
            To change your plan, ask Slate Operations support.
          </p>
        </section>
      </DialogContent>
    </Dialog>
  );
}
