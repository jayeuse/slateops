"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toggleVariants } from "@/components/ui/toggle";
import {
  SegmentedPill,
  ToggleGroup,
  ToggleGroupItem,
} from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { pillOptionHeightClass } from "@/components/ui/pill";
import { PillLabel } from "@/components/ui/pill-label";
import { queryOpenViewAggregates } from "../adapters/analytics-api";
import { openViewKeys } from "../adapters/openview-queries";
import type {
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
} from "../adapters/views-api";

/** Choices shown in the strip; the rest are under More. */
const SHOWN = 3;
/** Choices counted; a choice field rarely has more. */
const COUNTED = 12;
/** The strip's All item; choice ids are UUIDs, so it cannot clash. */
const ALL = "all";

type QuickFilterChoice = { id: string; label: string; count: number };

/** The counted choices of the quick filter, and the count of All. */
export type QuickFilterCounts = {
  choices: QuickFilterChoice[];
  total: number | null;
  /** The first counts read; the strip holds its row with pills meanwhile. */
  pending: boolean;
};

/**
 * Counts the records' first choice field for the module page's quick filter
 * (OD14), with the count read Charts use. The counts leave out the strip's
 * own choice, so they stay put while one is chosen. No counts, or a field
 * with no recorded choice, gives no choices, and then there is no strip.
 */
export function useQuickFilterCounts({
  moduleId,
  fieldId,
  definition,
  refreshKey,
  enabled,
}: {
  moduleId: string;
  fieldId: string;
  /** The view's query without the strip's choice. */
  definition: OpenViewQueryDefinition;
  /** Changes when records change, so the counts read again. */
  refreshKey: number;
  enabled: boolean;
}): QuickFilterCounts {
  const counts = useQuery({
    queryKey: [
      ...openViewKeys.all,
      "quick-filter",
      moduleId,
      fieldId,
      definition,
      refreshKey,
    ],
    queryFn: () =>
      queryOpenViewAggregates({
        mode: "groups",
        moduleId,
        definition,
        aggregation: "count",
        dimension: { fieldId, expectedType: "select" },
        limit: COUNTED,
        offset: 0,
      }),
    enabled,
    // The strip keeps its last counts while the next ones read.
    placeholderData: keepPreviousData,
  });
  const items = enabled ? (counts.data?.items ?? []) : [];
  const pending = enabled && items.length === 0 && counts.isPending;
  return {
    choices: items.flatMap((item) =>
      item.key === null
        ? []
        : [{ id: item.key, label: item.label, count: item.recordCount }],
    ),
    // No total until the first counts land: "All 0" would assert a count.
    total: pending
      ? null
      : counts.data?.pagination.hasMore
        ? null
        : items.reduce((sum, item) => sum + item.recordCount, 0),
    pending,
  };
}

/**
 * The quick filter strip: "All 30 · Active 12 · Prospect 9 · More".
 */
export function QuickFilter({
  field,
  counts: { choices, total },
  value,
  disabled,
  onChange,
}: {
  field: Pick<OpenViewDataSourceField, "name">;
  counts: QuickFilterCounts;
  /** The chosen choice's id, or null for All. */
  value: string | null;
  disabled: boolean;
  onChange: (value: string | null) => void;
}) {
  const shown = choices.slice(0, SHOWN);
  const more = choices.slice(SHOWN);
  const chosenMore = more.find((choice) => choice.id === value);
  return (
    <ToggleGroup
      aria-label={field.name}
      variant="segmented"
      multiple={false}
      disabled={disabled}
      value={[value ?? ALL]}
      // On a phone the strip scrolls sideways; its right edge fades.
      className="w-full max-w-full flex-nowrap overflow-x-auto overflow-y-hidden max-md:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] max-md:pr-8 md:w-fit [&>*]:shrink-0"
      onValueChange={(selection) => {
        const next = selection[0];
        if (next === undefined) return;
        onChange(next === ALL ? null : next);
      }}
    >
      <ToggleGroupItem
        value={ALL}
        className="flex-none gap-2 text-sm whitespace-nowrap"
      >
        All
        {total === null ? null : (
          <span className="text-muted-foreground font-normal tabular-nums">
            {total}
          </span>
        )}
      </ToggleGroupItem>
      {shown.map((choice) => (
        <ToggleGroupItem
          key={choice.id}
          value={choice.id}
          className="flex-none gap-2 text-sm whitespace-nowrap"
        >
          {choice.label}
          <span className="text-muted-foreground font-normal tabular-nums">
            {choice.count}
          </span>
        </ToggleGroupItem>
      ))}
      {more.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={
              <button
                type="button"
                data-slot="toggle-group-item"
                data-pill-option=""
                data-current={chosenMore ? "true" : undefined}
                aria-label={
                  chosenMore
                    ? `${field.name}: ${chosenMore.label}`
                    : `More ${field.name} choices`
                }
                className={cn(
                  toggleVariants({ variant: "segmented" }),
                  pillOptionHeightClass,
                  "text-muted-foreground hover:text-foreground h-auto flex-none justify-center gap-1 px-3 text-sm whitespace-nowrap hover:bg-transparent focus-visible:ring-0",
                  "data-[current=true]:text-action-text relative data-[current=true]:font-semibold",
                )}
              />
            }
          >
            {chosenMore ? <SegmentedPill /> : null}
            <PillLabel>{chosenMore ? chosenMore.label : "More"}</PillLabel>
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="slim-ui">
            {more.map((choice) => (
              <DropdownMenuItem
                key={choice.id}
                role="menuitemradio"
                aria-checked={choice.id === value}
                onClick={() => onChange(choice.id)}
              >
                <Check
                  aria-hidden="true"
                  className={choice.id === value ? undefined : "invisible"}
                />
                {choice.label}
                <span className="text-muted-foreground ml-auto pl-4 tabular-nums">
                  {choice.count}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </ToggleGroup>
  );
}
