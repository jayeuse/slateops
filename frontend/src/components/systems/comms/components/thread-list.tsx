import type { ReactNode } from "react";

import { Empty, EmptyDescription } from "@/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LoadingRegion } from "@/components/ui/loading-region";

import { Action } from "../../shared/components/ui";
import { CommsThreadRowsSkeleton } from "./comms-skeletons";

export type CommsThreadFilter = "active" | "inactive";

export interface CommsThreadListItem {
  id: string;
  title: string;
  inactive: boolean;
  metadata: ReactNode;
}

export interface CommsThreadListProps {
  items: readonly CommsThreadListItem[];
  filter: CommsThreadFilter;
  onFilterChange: (filter: CommsThreadFilter) => void;
  onSelect: (item: CommsThreadListItem) => void;
  emptyDescription: string;
  /** The lists are still being read: no thread is known yet. */
  loading?: boolean;
  filterClassName?: string;
}

export function filterCommsThreadItems(
  items: readonly CommsThreadListItem[],
  filter: CommsThreadFilter,
): CommsThreadListItem[] {
  return items.filter((item) => item.inactive === (filter === "inactive"));
}

/** Shared active/inactive filter and card presentation for Comms thread lists. */
export function CommsThreadList({
  items,
  filter,
  onFilterChange,
  onSelect,
  emptyDescription,
  loading,
  filterClassName,
}: CommsThreadListProps) {
  const visibleItems = filterCommsThreadItems(items, filter);

  return (
    <>
      <ToggleGroup
        variant="segmented"
        className={filterClassName}
        value={[filter]}
        onValueChange={(values) => {
          const next = values[0];
          if (next === "active" || next === "inactive") {
            onFilterChange(next);
          }
        }}
      >
        <ToggleGroupItem value="active">Active</ToggleGroupItem>
        <ToggleGroupItem value="inactive">Resolved</ToggleGroupItem>
      </ToggleGroup>
      <LoadingRegion
        loading={visibleItems.length === 0 && !!loading}
        label="Loading threads…"
        skeleton={<CommsThreadRowsSkeleton rows={4} seed={2} />}
      >
        <div className="flex flex-col gap-1">
          {visibleItems.map((item) => (
            <Action
              type="button"
              key={item.id}
              className="h-auto w-full flex-col items-start gap-1 p-3 text-left whitespace-normal"
              onClick={() => onSelect(item)}
            >
              <span className="line-clamp-2 text-sm">{item.title}</span>
              <span className="text-muted-foreground text-xs">
                {item.metadata}
              </span>
            </Action>
          ))}
          {visibleItems.length === 0 && (
            <Empty>
              <EmptyDescription>{emptyDescription}</EmptyDescription>
            </Empty>
          )}
        </div>
      </LoadingRegion>
    </>
  );
}
