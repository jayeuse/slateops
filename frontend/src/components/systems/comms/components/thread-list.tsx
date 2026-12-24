import type { ReactNode } from "react";
import { Reply } from "lucide-react";

import { Empty, EmptyDescription } from "@/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LoadingRegion } from "@/components/ui/loading-region";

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

/** Shared active/inactive filter and hairline rows for Comms thread lists. */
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
        <div className="flex flex-col">
          {visibleItems.map((item) => (
            <button
              type="button"
              key={item.id}
              className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11! w-full items-center gap-3 border-b px-2 text-left text-sm outline-offset-[-2px] focus-visible:outline-2 xl:min-h-10!"
              onClick={() => onSelect(item)}
            >
              <Reply
                aria-hidden="true"
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate font-medium">
                {item.title}
              </span>
              <span className="text-muted-foreground max-w-[45%] shrink-0 truncate text-xs">
                {item.metadata}
              </span>
            </button>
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
