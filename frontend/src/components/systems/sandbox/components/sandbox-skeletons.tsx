"use client";

import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  GitCompareArrows,
  LayoutGrid,
  Maximize2,
  Plus,
  RotateCcw,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonBadge,
  SkeletonFieldRow,
  SkeletonInput,
  SkeletonMark,
  SkeletonText,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

import { SANDBOX_WORKBENCH_DEFAULT_WIDTH } from "../helpers/view-preferences";

/**
 * Faithful loading silhouettes for the Sandbox (batch 7). Chrome (tab bars,
 * toolbars, search boxes, filter chips, selects, buttons, section titles) is
 * the real component, disabled and inert; only fetched data (canvas nodes,
 * tree rows, version rows, facts, change entries) is a skeleton. Widths vary
 * by seed, never at random.
 */

function CanvasToolbarSkeleton() {
  return (
    <div className="flex flex-nowrap items-center justify-between gap-2 border-b px-4 py-1">
      <span className="text-muted-foreground hidden text-xs font-medium sm:inline">
        Design canvas
      </span>
      <div
        role="toolbar"
        aria-label="Canvas view controls"
        className="slim-ui flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1 md:flex-nowrap md:overflow-x-auto md:overflow-y-hidden [&>button]:shrink-0"
      >
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled
          aria-label="Add department"
          className="min-h-11 gap-2 max-sm:min-w-11 max-sm:px-0"
        >
          <Plus aria-hidden="true" />
          <span className="max-sm:sr-only">Add department</span>
        </Button>
        <span
          aria-hidden="true"
          className="bg-border mx-1 h-5 w-px shrink-0 max-md:hidden"
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          disabled
          aria-label="Zoom out"
          className="size-11 aria-disabled:opacity-50"
        >
          <ZoomOut aria-hidden="true" />
        </Button>
        <output
          role="status"
          aria-label="Canvas zoom"
          className="text-muted-foreground min-w-12 shrink-0 text-center text-xs tabular-nums max-sm:sr-only"
        >
          100%
        </output>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          disabled
          aria-label="Zoom in"
          className="size-11 aria-disabled:opacity-50"
        >
          <ZoomIn aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled
          aria-label="Fit canvas"
          className="min-h-11 max-sm:min-w-11 max-sm:px-0"
        >
          <Maximize2 aria-hidden="true" />
          <span className="max-sm:sr-only">Fit</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled
          className="min-h-11 max-sm:min-w-11 max-sm:px-0"
        >
          <LayoutGrid aria-hidden="true" />
          <span className="max-sm:sr-only">Auto-arrange</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled
          aria-label="View canvas"
          className="min-h-11"
        >
          View
        </Button>
      </div>
    </div>
  );
}

/** One department frame with module tables, as the canvas draws them. Each
 *  department names how many field lines each of its module cards holds, so
 *  departments never read as copies of each other. */
function CanvasDepartmentSkeleton({
  seed = 0,
  modules = [4, 3],
  className,
}: {
  seed?: number;
  /** Field-line counts, one per module card. */
  modules?: readonly number[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        "bg-card rounded-container w-64 shrink-0 border shadow-xs sm:w-72",
        className,
      )}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <SkeletonMark size={24} />
        <SkeletonText
          size="label"
          width={skeletonWidth(seed, 0, 30, 55)}
          className="flex-1"
        />
        <SkeletonText size="caption" width={skeletonWidth(seed, 9, 32, 48)} />
      </div>
      <div className="grid gap-2 p-3">
        {modules.map((lines, module) => (
          <div
            key={module}
            className="bg-popover rounded-concentric grid gap-2 border p-2"
          >
            <SkeletonText
              size="label"
              seed={seed + module * 11 + 1}
              width={skeletonWidth(seed, module * 11 + 1, 35, 70)}
            />
            {Array.from({ length: lines }, (_, line) => (
              <SkeletonText
                key={line}
                size="caption"
                seed={seed + module * 11 + line + 2}
                width={skeletonWidth(seed, module * 11 + line + 2, 50, 95)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** One "Needs attention" row: stalled mark, words and action, never words. */
function AttentionRowSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <div className="grid min-h-14 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-3 py-1 text-sm xl:min-h-10">
      <Skeleton className="size-7 rounded-lg" />
      <SkeletonText size="label" width={skeletonWidth(seed, 0, 55, 90)} />
      <Skeleton className="h-8 w-16" />
    </div>
  );
}

/** The Properties pane with nothing selected: the design summary. */
function InspectorSummarySkeleton() {
  return (
    <aside aria-label="Design inspector" className="flex h-full flex-col gap-5">
      <h2 data-slot="section-title" className="text-lg font-semibold">
        Summary
      </h2>
      <section
        aria-labelledby="sandbox-attention-heading-skeleton"
        className="flex flex-col gap-2"
      >
        <h3
          id="sandbox-attention-heading-skeleton"
          data-slot="section-title"
          className="text-sm font-semibold"
        >
          Needs attention
        </h3>
        <ul className="divide-border divide-y border-y">
          <li>
            <AttentionRowSkeleton seed={11} />
          </li>
          <li>
            <AttentionRowSkeleton seed={23} />
          </li>
          <li>
            <AttentionRowSkeleton seed={37} />
          </li>
        </ul>
      </section>
    </aside>
  );
}

/** The Structure tree: indented department, module and field rows. */
function StructureTreeSkeleton({
  seed = 0,
  rows = 7,
}: {
  seed?: number;
  rows?: number;
}) {
  return (
    <div className="flex flex-col">
      {Array.from({ length: rows }, (_, index) => {
        const level = [0, 1, 2, 2, 1, 2, 0][index % 7];
        return (
          <div
            key={index}
            style={{ paddingLeft: `${level * 1.25}rem` }}
            className="flex min-h-11 w-full min-w-0 items-center gap-1 rounded-lg px-2 text-left xl:min-h-9"
          >
            <Skeleton className="size-3.5 shrink-0" />
            <SkeletonText
              size="label"
              width={skeletonWidth(seed, index, 35, 80)}
              className="flex-1"
            />
            {index % 4 === 1 ? <SkeletonBadge width={52} /> : null}
          </div>
        );
      })}
    </div>
  );
}

/** The Build workbench beside the canvas (desktop): tabs over Properties. */
function WorkbenchSkeleton() {
  return (
    <div
      className="hidden shrink-0 flex-col xl:flex"
      style={{ width: SANDBOX_WORKBENCH_DEFAULT_WIDTH }}
    >
      <Tabs defaultValue="Inspector" className="min-h-0 flex-1 gap-0">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <TabsList
            aria-label="Workbench view"
            className="grid flex-1 grid-cols-2"
          >
            <TabsTrigger value="Structure" disabled>
              Structure
            </TabsTrigger>
            <TabsTrigger value="Inspector" disabled>
              Properties
            </TabsTrigger>
          </TabsList>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            disabled
            aria-label="Collapse workbench"
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
        <TabsContent
          value="Structure"
          className="relative min-h-0 flex-1 overflow-y-auto"
        >
          <aside
            aria-label="Organization structure"
            className="h-full min-w-0 p-3"
          >
            <StructureTreeSkeleton seed={5} />
          </aside>
        </TabsContent>
        <TabsContent
          value="Inspector"
          className="relative min-h-0 flex-1 overflow-y-auto"
        >
          <div className="p-5">
            <InspectorSummarySkeleton />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** The Build canvas and Properties, inside the real canvas frame. */
export function SandboxBuildSkeleton() {
  return (
    <>
      <div className="flex flex-col gap-3 xl:min-h-0 xl:flex-1">
        <Tabs
          defaultValue="Canvas"
          className="flex items-center gap-2 xl:hidden"
        >
          <TabsList
            aria-label="Designer panes"
            className="grid min-w-0 flex-1 grid-cols-3"
          >
            <TabsTrigger value="Canvas" disabled className="min-h-11">
              Canvas
            </TabsTrigger>
            <TabsTrigger value="Structure" disabled className="min-h-11">
              Structure
            </TabsTrigger>
            <TabsTrigger value="Inspector" disabled className="min-h-11">
              Properties
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="sandbox-ui border-card-edge bg-card shadow-card rounded-container flex overflow-hidden border xl:min-h-0 xl:flex-1">
          <div className="border-border flex min-w-0 flex-1 flex-col xl:border-r">
            <CanvasToolbarSkeleton />
            <div
              data-skin="canvas-frame"
              aria-label="Module design canvas"
              className="relative h-[420px] overflow-hidden xl:h-auto xl:min-h-0 xl:flex-1"
            >
              <div className="flex h-full flex-wrap content-start gap-6 overflow-hidden p-6">
                <CanvasDepartmentSkeleton seed={3} modules={[5, 3, 4]} />
                <CanvasDepartmentSkeleton
                  seed={41}
                  modules={[4, 6]}
                  className="max-sm:hidden"
                />
              </div>
            </div>
          </div>
          <div className="bg-border hidden w-px shrink-0 xl:block" />
          <WorkbenchSkeleton />
        </div>
      </div>
      <footer className="border-border text-muted-foreground flex flex-wrap justify-between gap-2 border-t pt-3 text-xs">
        <SkeletonText size="caption" width={280} />
      </footer>
    </>
  );
}

const HISTORY_FILTERS = [
  "All",
  "Checkpoints",
  "Published",
  "Imported",
] as const;

/** One version row: kind mark, label, time and number. */
function VersionRowSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <div className="border-border grid min-h-13 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2 border-b px-3 py-2 md:min-h-11 md:grid-cols-[1rem_minmax(0,1fr)_auto_2.75rem] md:py-0 xl:h-10 xl:min-h-10">
      <Skeleton className="size-3.5 shrink-0 max-md:row-span-2 md:row-auto md:row-span-1" />
      <div className="min-w-0">
        <SkeletonText size="label" width={skeletonWidth(seed, 0, 40, 75)} />
        <SkeletonText
          size="caption"
          width={skeletonWidth(seed, 1, 30, 55)}
          className="md:hidden"
        />
      </div>
      <SkeletonText
        size="label"
        width={56}
        className="items-end max-md:hidden"
      />
      <SkeletonText
        size="label"
        width={32}
        className="items-end max-md:hidden"
      />
    </div>
  );
}

/** The version timeline: day headings with rows beneath. */
export function VersionListSkeleton({
  rows = 12,
  seed = 0,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <div>
      {[0, 1].map((day) => (
        <div key={day}>
          <div className="bg-card border-border border-b px-3 py-2">
            <SkeletonText
              size="caption"
              width={skeletonWidth(seed + day, 0, 96, 140)}
            />
          </div>
          <div>
            {Array.from({ length: Math.ceil(rows / 2) }, (_, index) => (
              <VersionRowSkeleton
                key={index}
                seed={seed + day * 13 + index * 3}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Older and Newer selects with Compare: the real controls, disabled. */
function CompareControlsSkeleton() {
  return (
    <div className="grid min-w-0 gap-3 @min-[34rem]/detail:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] @min-[34rem]/detail:items-end">
      <Field className="min-w-0 gap-2">
        <FieldLabel
          htmlFor="sandbox-compare-older-skeleton"
          className="text-xs"
        >
          Older
        </FieldLabel>
        <NativeSelect
          id="sandbox-compare-older-skeleton"
          disabled
          value=""
          className="w-full [&_select]:min-h-11 [&_select]:truncate xl:[&_select]:min-h-8"
          data-skeleton-field
        >
          <NativeSelectOption value=""> </NativeSelectOption>
        </NativeSelect>
      </Field>
      <ChevronRight
        aria-hidden="true"
        className="text-muted-foreground hidden size-4 @min-[34rem]/detail:mb-2 @min-[34rem]/detail:block"
      />
      <Field className="min-w-0 gap-2">
        <FieldLabel
          htmlFor="sandbox-compare-newer-skeleton"
          className="text-xs"
        >
          Newer
        </FieldLabel>
        <NativeSelect
          id="sandbox-compare-newer-skeleton"
          disabled
          value=""
          className="w-full [&_select]:min-h-11 [&_select]:truncate xl:[&_select]:min-h-8"
          data-skeleton-field
        >
          <NativeSelectOption value=""> </NativeSelectOption>
        </NativeSelect>
      </Field>
      <Button
        type="button"
        variant="ghost"
        disabled
        className="min-h-11 justify-self-start xl:min-h-8"
      >
        <GitCompareArrows aria-hidden="true" />
        Compare<span className="sr-only"> versions</span>
      </Button>
    </div>
  );
}

/** One comparison area row: name, older-to-newer count, change badges. */
function CompareAreaRowSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <div className="border-border flex min-h-11 items-center gap-2 border-t px-3 py-2 first:border-t-0 xl:min-h-9">
      <SkeletonText size="label" width={skeletonWidth(seed, 0, 88, 120)} />
      <SkeletonText size="label" width={64} className="mx-auto" />
      <SkeletonBadge width={72} className="ml-auto" />
    </div>
  );
}

/** The Older-vs-Newer result table: four structure areas with badges. */
export function VersionCompareTableSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <div className="border-border rounded-concentric overflow-hidden border [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-container)]">
      {[0, 1, 2, 3].map((area) => (
        <CompareAreaRowSkeleton key={area} seed={seed + area * 5} />
      ))}
    </div>
  );
}

/** The selected version's detail: facts, Compare, Advanced. */
export function VersionDetailSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <>
      <div
        className={cn(
          "border-border flex min-h-14 flex-wrap items-center gap-x-2 gap-y-1 border-b py-2",
          "px-3 md:px-5",
        )}
      >
        <Button
          type="button"
          variant="ghost"
          disabled
          className="-ml-1 min-h-11 px-2 md:hidden"
        >
          <ChevronLeft aria-hidden="true" />
          <span className="sr-only">Back to </span>
          Versions
        </Button>
        <SkeletonText
          size="heading"
          width={skeletonWidth(seed, 0, 160, 240)}
          className="min-w-0 flex-1"
        />
        <SkeletonBadge width={72} />
        <SkeletonText size="label" width={32} />
        <Button
          type="button"
          variant="ghost"
          disabled
          className="ml-auto min-h-11 shrink-0 px-3 xl:min-h-8"
        >
          <RotateCcw aria-hidden="true" />
          Restore<span className="sr-only"> version</span>
        </Button>
      </div>
      <div className="grid min-h-0 min-w-0 flex-1 content-start gap-5 p-5">
        <SkeletonFieldRow rows={2} seed={seed + 1} />
        <section aria-label="Version comparison" className="grid min-w-0 gap-3">
          <h3 data-slot="section-title" className="font-semibold outline-none">
            Compare
          </h3>
          <CompareControlsSkeleton />
          <SkeletonText size="label" width={skeletonWidth(seed, 5, 200, 320)} />
          <VersionCompareTableSkeleton seed={seed + 7} />
        </section>
        <div className="flex min-h-11 items-center gap-2 xl:min-h-9">
          <Skeleton className="size-3.5 shrink-0" />
          <SkeletonText size="label" width={160} />
        </div>
      </div>
    </>
  );
}

/** The History section: timeline and detail panes with real chrome. */
export function SandboxHistorySkeleton() {
  return (
    <>
      <div className="slim-ui @container/history relative flex min-w-0 flex-col xl:min-h-0 xl:flex-1">
        <div className="grid min-w-0 gap-4 xl:min-h-0 xl:flex-1 @min-[900px]/history:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)]">
          <section
            aria-label="Version timeline"
            className="bg-card shadow-card border-card-edge rounded-container flex min-w-0 flex-col overflow-clip border xl:h-full xl:min-h-0"
          >
            <div className="border-border flex min-h-14 items-center gap-2 border-b px-4 py-2">
              <h2
                data-slot="section-title"
                className="font-semibold outline-none"
              >
                Versions
              </h2>
              <Skeleton className="h-4 w-8" />
              <Button
                type="button"
                variant="ghost"
                disabled
                className="ml-auto min-h-11 xl:min-h-8"
              >
                <Bookmark aria-hidden="true" />
                Save checkpoint
              </Button>
            </div>
            <div className="border-border grid gap-3 border-b p-3">
              <SkeletonText size="label" width={220} />
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-40 flex-1">
                  <Search
                    aria-hidden="true"
                    className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                  />
                  <Input
                    type="search"
                    disabled
                    aria-label="Find a version"
                    placeholder="Search labels and notes"
                    className="min-h-11 pl-9"
                    data-skeleton-field
                  />
                </div>
                <ToggleGroup
                  aria-label="Filter versions"
                  variant="segmented"
                  multiple={false}
                  value={["all"]}
                  className="w-fit flex-nowrap [&>*]:shrink-0"
                  onValueChange={() => {}}
                >
                  {HISTORY_FILTERS.map((item) => (
                    <ToggleGroupItem
                      key={item}
                      value={item === "All" ? "all" : item.toLowerCase()}
                      disabled
                      className="flex-none px-2 text-sm whitespace-nowrap"
                    >
                      {item}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            </div>
            <div className="min-w-0 overflow-y-auto max-md:overflow-visible md:max-h-80 xl:max-h-none xl:min-h-0 xl:flex-1">
              <VersionListSkeleton seed={3} />
            </div>
          </section>
          <section
            aria-label="Selected version"
            className="bg-card shadow-card border-card-edge rounded-container @container/detail flex min-w-0 flex-col border max-xl:hidden xl:h-full xl:min-h-0 xl:overflow-clip"
          >
            <VersionDetailSkeleton seed={17} />
          </section>
        </div>
      </div>
      <footer className="border-border text-muted-foreground flex flex-wrap justify-between gap-2 border-t pt-3 text-xs">
        <SkeletonText size="caption" width={280} />
      </footer>
    </>
  );
}

/** One review change row: the action badge and the changed item. */
function ReviewChangeRowSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <div className="flex items-start gap-2">
      <SkeletonBadge width={80} />
      <SkeletonText
        size="label"
        width={skeletonWidth(seed, 0, 45, 80)}
        className="flex-1"
      />
    </div>
  );
}

/** One review change group: its title over stalled rows. */
function ReviewChangeGroupSkeleton({
  title,
  seed = 0,
  rows = 3,
}: {
  title: string;
  seed?: number;
  rows?: number;
}) {
  return (
    <section aria-label={title} className="grid gap-2">
      <h4 className="text-sm font-medium">{title}</h4>
      <ul className="grid gap-2 text-sm">
        {Array.from({ length: rows }, (_, index) => (
          <li key={index} className="grid gap-2">
            <ReviewChangeRowSkeleton seed={seed + index * 2} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Review & Publish change summary while the review loads. */
export function PublishReviewSkeleton({ seed = 0 }: { seed?: number }) {
  return (
    <section aria-busy="true" className="grid gap-4">
      <h3 data-slot="section-title" className="font-medium">
        Changes
      </h3>
      <SkeletonText size="label" width={skeletonWidth(seed, 0, 180, 280)} />
      <ReviewChangeGroupSkeleton title="Departments" seed={seed + 1} rows={2} />
      <ReviewChangeGroupSkeleton title="Modules" seed={seed + 5} rows={3} />
      <ReviewChangeGroupSkeleton
        title="Relationships"
        seed={seed + 11}
        rows={2}
      />
    </section>
  );
}

/** The Published state's record links: real outlined rows, stalled text. */
export function PublishedRecordsSkeleton() {
  return (
    <section aria-label="Open records" className="grid gap-2">
      <h3 data-slot="section-title" className="font-medium">
        Open records
      </h3>
      <ul className="grid gap-2">
        {[0, 1].map((row) => (
          <li key={row}>
            <div className="border-border grid min-h-11 grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border px-3 text-sm xl:min-h-8">
              <Skeleton className="h-5 w-2" />
              <SkeletonText
                size="label"
                width={skeletonWidth(row * 3, 0, 45, 75)}
              />
              <SkeletonText size="label" width={48} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The lifecycle impact review: channel rows or purged file rows. */
export function LifecycleReviewSkeleton({
  operation,
  seed = 0,
}: {
  operation: "close" | "purge" | "reopen";
  seed?: number;
}) {
  if (operation === "purge")
    return (
      <div className="grid gap-2" aria-busy="true">
        <SkeletonText size="label" width={skeletonWidth(seed, 0, 200, 320)} />
        <div className="grid gap-2">
          {[0, 1].map((row) => (
            <div
              key={row}
              className="bg-popover border-border rounded-concentric flex min-w-0 items-center gap-3 border p-3 shadow-xs"
            >
              <SkeletonMark size={32} />
              <div className="min-w-0 flex-1">
                <SkeletonText
                  size="label"
                  width={skeletonWidth(seed, row * 2 + 1, 45, 70)}
                />
                <SkeletonText
                  size="caption"
                  width={skeletonWidth(seed, row * 2 + 2, 25, 40)}
                />
              </div>
            </div>
          ))}
        </div>
        <SkeletonInput width="45%" />
      </div>
    );
  return (
    <div className="grid gap-3 text-sm" aria-busy="true">
      <SkeletonText size="label" width={skeletonWidth(seed, 0, 220, 320)} />
      <div className="grid gap-2">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex items-start gap-2">
            <SkeletonBadge width={96} />
            <SkeletonText
              size="label"
              width={skeletonWidth(seed, row + 1, 40, 70)}
              className="flex-1"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
