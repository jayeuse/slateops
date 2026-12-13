"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, ShieldCheck } from "lucide-react";

import { DepartmentMark } from "@/components/sandbox/department-mark";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonBadge, skeletonWidth } from "@/components/ui/skeleton-parts";

import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";

import { authMeOptions, userAccessOptions } from "../adapters/access-queries";
import { canAddAccess } from "../helpers/add-access";
import { presentAccess, type AccessRow } from "../helpers/people";
import {
  useAccessCatalog,
  catalogDepartments,
  catalogModules,
} from "../hooks/use-access-catalog";
import type { AccessUser, AccessUserAccess } from "../state/api";
import { AccessLevelBadge } from "./access-level-badge";
import { AddAccessForm } from "./add-access-form";
import { useDepartmentOrder } from "./people-row-parts";
import { ErrorReference } from "@/components/ui/error-reference";
import { apiErrorReference } from "@/lib/api-errors";

// A person's effective access: per department and module, the level and the
// groups that give it. The backend decides it; this view only names it.

// One access entry per department: the mark and name, the module line, the
// source line, and the level badge, in the list's divided card.
function AccessSkeleton() {
  return (
    <ul
      aria-hidden="true"
      className="divide-border rounded-concentric bg-popover divide-y border px-4 shadow-xs"
    >
      {Array.from({ length: 2 }, (_, row) => (
        <li
          key={row}
          className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="min-w-0 space-y-2">
            <p className="flex min-w-0 items-center gap-2">
              <Skeleton className="size-2 shrink-0 rounded-xs" />
              <Skeleton
                className="h-4 min-w-0 flex-1"
                style={{ width: skeletonWidth(3, row, 96, 180) }}
              />
            </p>
            <Skeleton
              className="h-4"
              style={{ width: skeletonWidth(4, row, 72, 128) }}
            />
            <Skeleton
              className="h-4"
              style={{ width: skeletonWidth(5, row, 120, 220) }}
            />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <SkeletonBadge width={skeletonWidth(6, row, 56, 88)} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function InactiveNote({ admin }: { admin: boolean }) {
  return (
    <Alert variant="warning" role="status">
      This account is not active, so it has no access now.{" "}
      {admin
        ? "Full access returns once it is active."
        : "Its groups apply again once it is active."}
    </Alert>
  );
}

function AccessEntry({
  row,
  position,
}: {
  row: AccessRow;
  position: (id: string) => number | null;
}) {
  const mark = position(row.departmentId);
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-2 font-medium">
          {mark === null ? null : <DepartmentMark departmentIndex={mark} />}
          <span className="min-w-0 break-words">{row.departmentName}</span>
        </p>
        <p className="text-muted-foreground text-sm break-words">
          {row.moduleName ?? "All modules"}
        </p>
        <p className="text-muted-foreground mt-1 text-sm break-words">
          From{" "}
          {row.sources.length
            ? row.sources
                .map((source) => `${source.name} (${source.levelLabel})`)
                .join(", ")
            : "no group"}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <AccessLevelBadge level={row.level} />
        {row.capped ? <Badge variant="outline">Guest limit</Badge> : null}
      </div>
    </li>
  );
}

/**
 * "Add access" under the list (DR-10.2): the outline button opens the inline
 * form in the tab; after a success or Cancel, focus returns to the button
 * and the status line says what was added.
 */
function AddAccess({
  person,
  access,
}: {
  person: AccessUser;
  access: AccessUserAccess;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    opener.current?.focus();
  }, [open]);
  function close(next = "") {
    setStatus(next);
    refocus.current = true;
    setOpen(false);
  }
  return (
    <div className="space-y-2">
      {open ? (
        <AddAccessForm
          person={person}
          access={access}
          onAdded={(next) => close(next)}
          onCancel={() => close()}
        />
      ) : (
        <Button
          ref={opener}
          type="button"
          variant="outline"
          className="min-h-11 w-full sm:w-auto"
          onClick={() => {
            setStatus("");
            setOpen(true);
          }}
        >
          <Plus aria-hidden="true" />
          Add access
        </Button>
      )}
      <p role="status" className="text-muted-foreground text-sm">
        {status}
      </p>
    </div>
  );
}

export function PersonAccess({ person }: { person: AccessUser }) {
  const [now] = useState(() => Date.now());
  const position = useDepartmentOrder();
  // The Access page already read the signed-in identity; this only reads
  // that cached answer, never a second request.
  const viewer = useQuery({ ...authMeOptions(), enabled: false });
  const signedInId = useVerifiedWorkspaceUserId();
  const addable = canAddAccess(
    viewer.data?.id === signedInId ? viewer.data : null,
    person,
  );
  // The route refuses deleted people: they have no access to explain.
  const access = useQuery({
    ...userAccessOptions(person.id),
    enabled: !person.is_deleted,
  });
  const departments = useAccessCatalog({
    kind: "departments",
    selectedIds: access.data?.entries.map((entry) => entry.department_id) ?? [],
    listEnabled: false,
    enabled: Boolean(access.data) && !person.is_deleted,
  });
  const modules = useAccessCatalog({
    kind: "modules",
    selectedIds:
      access.data?.entries.flatMap((entry) =>
        entry.module_id ? [entry.module_id] : [],
      ) ?? [],
    listEnabled: false,
    enabled: Boolean(access.data) && !person.is_deleted,
  });
  const failed =
    access.isError || Boolean(departments.error) || Boolean(modules.error);
  const loading =
    !failed &&
    (access.isPending ||
      departments.selectedLoading ||
      modules.selectedLoading);
  const view =
    access.data && !failed
      ? presentAccess(
          access.data,
          person,
          catalogDepartments(departments.selectedItems),
          catalogModules(modules.selectedItems),
          now,
        )
      : null;

  return (
    <section aria-label="Access" className="space-y-3">
      {person.is_deleted ? (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm">
          Deleted people have no access. Restore this person to see it again.
        </p>
      ) : failed ? (
        <div role="alert" className="space-y-3 rounded-lg border p-4">
          <p className="text-sm">Access could not be loaded.</p>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => {
              if (access.isError) void access.refetch();
              if (departments.error) void departments.retry();
              if (modules.error) void modules.retry();
            }}
          >
            Retry
          </Button>
          <ErrorReference
            id={
              access.isError
                ? apiErrorReference(access.error)
                : departments.error
                  ? departments.reference
                  : modules.reference
            }
          />
        </div>
      ) : (
        <LoadingRegion
          loading={loading}
          label="Loading access…"
          skeleton={<AccessSkeleton />}
        >
          {view?.kind === "full" ? (
            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded-lg border p-4">
                <ShieldCheck
                  aria-hidden="true"
                  className="text-muted-foreground mt-1 size-5 shrink-0"
                />
                <div>
                  <p className="font-medium">Full access</p>
                  <p className="text-muted-foreground text-sm">
                    Administrators can read, change, and manage everything in
                    every department.
                  </p>
                </div>
              </div>
              {view.inactive ? <InactiveNote admin /> : null}
            </div>
          ) : view?.kind === "entries" ? (
            <div className="space-y-3">
              {view.inactive ? <InactiveNote admin={false} /> : null}
              {view.guestCapped || (addable && person.role === "guest") ? (
                <Alert role="status">
                  Guests can only read. Where a group gives more, this person
                  still gets Read.
                </Alert>
              ) : null}
              {view.rows.length ? (
                <ul
                  aria-label="Access by department"
                  className="divide-border rounded-concentric bg-popover divide-y border px-4 shadow-xs"
                >
                  {view.rows.map((row) => (
                    <AccessEntry key={row.key} row={row} position={position} />
                  ))}
                </ul>
              ) : view.inactive ? null : (
                <p className="text-muted-foreground rounded-lg border p-4 text-sm">
                  No access yet.
                </p>
              )}
              {addable && access.data ? (
                <AddAccess
                  key={person.id}
                  person={person}
                  access={access.data}
                />
              ) : null}
            </div>
          ) : null}
        </LoadingRegion>
      )}
    </section>
  );
}
