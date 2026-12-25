"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import {
  JOB_KINDS,
  JOB_STATES,
  jobKindLabel,
  jobStatus,
} from "../domain/job-rules";

const STATE_FILTERS = [
  { id: "all", label: "All" },
  ...JOB_STATES.map((state) => ({ id: state.value, label: state.word })),
];
const KIND_OPTIONS = [
  { id: "all", label: "Any kind" },
  ...JOB_KINDS.map((kind) => ({ id: kind.value, label: kind.label })),
];

type JobFilterKey = "status" | "kind";

const filterLabels: Record<JobFilterKey, string> = {
  status: "Status",
  kind: "Kind",
};

/**
 * The Jobs filter row (MD9, N20): Status and Kind chips, Clear all when both
 * are active, and a quiet Refresh. The list API cannot search and keeps one
 * order, and returns only the current filter's total, so there is no search,
 * Sort, or per-state count.
 */
export function JobsToolbar({
  kind,
  state,
  onKindChange,
  onStateChange,
  onClearAll,
  locked,
  refreshDisabled,
  onRefresh,
}: {
  /** The chosen kind, or "" for every kind. */
  kind: string;
  /** The chosen state, or "" for every state. */
  state: string;
  onKindChange: (kind: string) => void;
  onStateChange: (state: string) => void;
  onClearAll: () => void;
  /** True while a command or a read owns the filters. */
  locked: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
}) {
  const wide = useFilterBarWideScreen();
  const [openFilter, setOpenFilter] = useState<JobFilterKey | null>(null);
  const pinnedKeys: readonly JobFilterKey[] = ["status", "kind"];
  const isActive = (key: JobFilterKey) =>
    key === "status" ? Boolean(state) : Boolean(kind);
  const firstInactivePinned = pinnedKeys.find((key) => !isActive(key)) ?? null;
  const visibleKeys = wide
    ? pinnedKeys
    : pinnedKeys.filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowKeys = wide
    ? []
    : pinnedKeys.filter((key) => !isActive(key) && key !== firstInactivePinned);
  const addItems: FilterBarAddItem[] = overflowKeys.map((key) => ({
    key,
    label: filterLabels[key],
    onSelect: () => setOpenFilter(key),
  }));
  const clearableCount = (state ? 1 : 0) + (kind ? 1 : 0);

  return (
    <FilterBar
      label="Jobs controls"
      addFilter={
        addItems.length > 0
          ? { items: addItems, ariaLabel: "Add filter", disabled: locked }
          : null
      }
      onClearAll={
        clearableCount > 1
          ? () => {
              setOpenFilter(null);
              onClearAll();
            }
          : null
      }
      clearAllDisabled={locked}
      actions={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label="Refresh Jobs"
                disabled={refreshDisabled}
                onClick={onRefresh}
              >
                <RefreshCw aria-hidden="true" />
              </Button>
            }
          />
          <TooltipContent>Refresh Jobs</TooltipContent>
        </Tooltip>
      }
    >
      {visibleKeys.map((key) => {
        const active = isActive(key);
        return (
          <FilterChip
            key={key}
            label={filterLabels[key]}
            summary={
              key === "status"
                ? state
                  ? jobStatus(state).word
                  : "All"
                : kind
                  ? jobKindLabel(kind)
                  : "Any"
            }
            active={active}
            open={openFilter === key}
            disabled={locked}
            onOpenChange={(open) => setOpenFilter(open ? key : null)}
            onRemove={
              active
                ? () => {
                    setOpenFilter(null);
                    if (key === "status") onStateChange("");
                    else onKindChange("");
                  }
                : undefined
            }
          >
            {key === "status" ? (
              <ChoiceFilterList
                idPrefix="jobs-status"
                mode="single"
                availableHeight
                ariaLabel="Status"
                selectedIds={[state || "all"]}
                options={STATE_FILTERS.map((option) => ({
                  ...option,
                  disabled: locked,
                }))}
                onSelect={(optionId) => {
                  if (locked) return;
                  onStateChange(optionId === "all" ? "" : optionId);
                }}
              />
            ) : (
              <ChoiceFilterList
                idPrefix="jobs-kind"
                mode="single"
                availableHeight
                ariaLabel="Kind"
                selectedIds={[kind || "all"]}
                options={KIND_OPTIONS.map((option) => ({
                  ...option,
                  disabled: locked,
                }))}
                onSelect={(optionId) => {
                  if (locked) return;
                  onKindChange(optionId === "all" ? "" : optionId);
                }}
              />
            )}
          </FilterChip>
        );
      })}
    </FilterBar>
  );
}
