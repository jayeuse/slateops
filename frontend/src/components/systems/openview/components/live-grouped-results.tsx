"use client";

import type { ReactNode } from "react";
import type { OpenViewGroupSelector } from "../adapters/analytics-api";
import { ReadError } from "@/components/ui/read-error";
import { Card } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { GroupButtonsSkeleton } from "./openview-skeletons";

type GroupOption = {
  key: string;
  label: string;
  count: number;
  selected: boolean;
  selector: OpenViewGroupSelector;
};

/** The group-button grid and button base, shared with the loading skeleton. */
export const GROUP_GRID =
  "grid grid-cols-1 gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";
export const GROUP_BUTTON_BASE =
  "flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left shadow-xs";

type LiveGroupedResultsProps = {
  fieldName: string;
  range: string;
  loading: boolean;
  error: string;
  /** The failed read's request ID, shown as its error reference. */
  errorReference?: string;
  hasPage: boolean;
  groups: readonly GroupOption[];
  pending: boolean;
  /** Live updates notice for the group directory. */
  updates?: ReactNode;
  /** The shared end control inside the group scroller. */
  end?: ReactNode;
  /** The group list's own scroll box (50 groups per page). */
  scrollRef?: (element: HTMLDivElement | null) => void;
  onRetry: () => void;
  onSelectGroup: (group: OpenViewGroupSelector) => void;
};

export function LiveGroupedResults({
  fieldName,
  range,
  loading,
  error,
  errorReference,
  hasPage,
  groups,
  pending,
  updates,
  end,
  scrollRef,
  onRetry,
  onSelectGroup,
}: LiveGroupedResultsProps) {
  return (
    <Card
      aria-label="Grouping results"
      className="min-w-0 self-auto overflow-hidden"
    >
      <div
        data-slot="card-header"
        className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3"
      >
        <div>
          <h2 data-slot="section-title" className="font-medium">
            Groups by {fieldName}
          </h2>
        </div>
        <p aria-live="polite" className="text-muted-foreground text-sm">
          {loading ? "Loading groups…" : range}
        </p>
      </div>

      {updates}

      {error ? (
        <ReadError
          message={error}
          reference={errorReference}
          retrying={loading}
          disabled={pending}
          className="m-3"
          onRetry={onRetry}
        />
      ) : null}

      {loading && !hasPage ? (
        <LoadingRegion
          loading
          label="Loading groups…"
          className="min-w-0"
          skeleton={<GroupButtonsSkeleton />}
        />
      ) : groups.length ? (
        <div
          ref={scrollRef}
          data-slot="group-scroll"
          className="max-h-56 overflow-y-auto"
        >
          <ul aria-label="View groups" className={GROUP_GRID}>
            {groups.map((group) => (
              <li key={group.key} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={group.selected}
                  aria-label={`${group.label}, ${group.count} records`}
                  className={`${GROUP_BUTTON_BASE} focus-visible:ring-ring focus-visible:ring-2 ${group.selected ? "border-primary bg-action-tint text-action-text" : "bg-popover hover:over-tint-hover"}`}
                  disabled={pending}
                  onClick={() => onSelectGroup(group.selector)}
                >
                  <span className="truncate font-medium">{group.label}</span>
                  <span className="text-muted-foreground shrink-0 text-sm">
                    {group.count}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {end}
        </div>
      ) : hasPage ? (
        <p className="text-muted-foreground px-4 py-8 text-center">
          No groups match this view.
        </p>
      ) : null}
    </Card>
  );
}
