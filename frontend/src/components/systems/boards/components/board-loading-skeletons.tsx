"use client";

import { useRef } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonText,
  SkeletonMark,
  SkeletonFileCard,
  SkeletonInput,
  SkeletonParagraphs,
  skeletonUnit,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { Button } from "@/components/ui/button";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ListFilter,
} from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { CalendarItem } from "../domain/calendar-items";
import { NO_FILTERS } from "../domain/kanban";
import { useCalendarPhone } from "../hooks/use-calendar-media";
import { SheetRow } from "./board-card-fields";
import { KanbanToolbar } from "./board-kanban-toolbar";
import { GanttToolbar } from "./board-gantt-toolbar";
import { BoardCalendarToolbar } from "./board-calendar-toolbar";

/** Nothing to do: the surrounding skeleton is inert while loading. */
function ignoreAction(): void {
  /* skeleton chrome is inert */
}

/**
 * Shared loading silhouettes for the Boards area. Every skeleton mirrors the
 * real component's shell classes and responsive geometry (the contract's
 * frame-first rule), with deterministic width variety by seed — never
 * Math.random, never animate-pulse.
 *
 * References read: ui.md, components.md, accessibility.md,
 * ui-design-best-practices, react-best-practices.
 */

/** Board directory rows: the mark, the name, the kind, the level chip. */
export function DirectoryRowsSkeleton({
  rows = 12,
  seed = 7,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <div className="bg-card border-card-edge shadow-card rounded-container flex flex-col gap-px overflow-hidden border">
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="flex min-h-11 items-center gap-3 px-3 text-sm xl:min-h-10"
        >
          <SkeletonMark size={24} />
          <SkeletonText
            size="label"
            seed={seed}
            width={skeletonWidth(seed, row, 30, 55)}
            className="min-w-0 flex-1"
          />
          <SkeletonText
            size="label"
            width={skeletonWidth(seed + 2, row, 48, 80)}
            className="max-sm:hidden"
          />
          <SkeletonBadge
            shape="status"
            width={44 + ((seed + row * 3) % 3) * 8}
          />
        </div>
      ))}
    </div>
  );
}

const KANBAN_CARDS = [6, 4, 5, 3];

/** One nested task card: module line, label chips, title, facts, avatar. */
function KanbanCardSkeleton({ seed, index }: { seed: number; index: number }) {
  // Every card differs from its neighbours: chips, avatar, status and title
  // length all derive from the column seed and the card index, so no two
  // adjacent cards — in any column — draw the same picture.
  const pick = seed + index * 5;
  const chips = pick % 4 === 0 ? 0 : pick % 2 === 0 ? 2 : 1;
  const showAvatar = (seed + index * 7) % 3 !== 0;
  const showStatus = (seed + index * 3) % 3 !== 0;
  const titleLines = (seed + index) % 3;
  return (
    <div className="bg-popover text-foreground rounded-concentric flex min-w-0 flex-col gap-2 border border-[var(--card-edge,var(--border))] px-3 py-2 text-left text-sm shadow-xs [--r-border:1px] [--r-inset:4px] [--r-parent:var(--radius-container)]">
      <SkeletonText size="caption" width={skeletonWidth(seed, index, 35, 60)} />
      {chips > 0 ? (
        <span className="flex flex-wrap gap-1">
          {Array.from({ length: chips }, (_, chip) => (
            <SkeletonBadge
              key={chip}
              shape="pill"
              width={40 + ((seed + index * 3 + chip * 17) % 4) * 12}
            />
          ))}
        </span>
      ) : null}
      {titleLines === 0 ? (
        <SkeletonText
          size="body"
          seed={seed + index}
          width={skeletonWidth(seed + index, 0, 60, 95)}
        />
      ) : (
        <SkeletonText
          size="body"
          lines={titleLines === 1 ? 1.6 : 1.7}
          seed={seed + index}
        />
      )}
      <span className="flex min-h-6 items-center gap-2">
        {showStatus ? <SkeletonBadge shape="tag" width={52} /> : null}
        <SkeletonText
          size="caption"
          width={skeletonWidth(seed + 5, index, 40, 70)}
        />
        {showAvatar ? <SkeletonAvatar size={24} className="ml-auto" /> : null}
      </span>
    </div>
  );
}

/**
 * The Kanban board while stages and cards load: the real filter toolbar
 * (inert), then recessed stage columns (the well pair) holding nested task
 * cards. The first column holds the most cards; phones show only it.
 */
export function KanbanBoardSkeleton() {
  const phone = useCalendarPhone();
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div inert>
        <KanbanToolbar
          filters={NO_FILTERS}
          onFilters={ignoreAction}
          people={[]}
          labels={[]}
          manage={false}
          phone={phone}
          onEditLabels={ignoreAction}
        />
      </div>
      <div className="border-card-edge shadow-card rounded-container grid h-[40rem] grid-cols-1 gap-3 border p-3 md:grid-cols-3 xl:h-full xl:grid-cols-4">
        {KANBAN_CARDS.map((cards, column) => (
          <div
            key={column}
            data-skeleton-well=""
            className="bg-muted shadow-well border-border rounded-container flex min-h-0 min-w-0 flex-col border max-md:[&:not(:first-child)]:hidden"
          >
            <div className="rounded-concentric flex h-11 w-full min-w-0 items-center gap-2 border-b-2 border-[var(--rule-strong)] px-2 text-sm [--r-border:1px] [--r-inset:0px] [--r-parent:var(--radius-container)] xl:h-8">
              <Skeleton circle className="size-2 shrink-0" />
              <SkeletonText
                size="label"
                width={skeletonWidth(11, column, 30, 55)}
                className="min-w-0 flex-1"
              />
              <SkeletonText size="caption" width={20} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-hidden px-1 pt-2 pb-1">
              {Array.from({ length: cards }, (_, index) => (
                <KanbanCardSkeleton
                  key={index}
                  seed={column * 13 + 3}
                  index={index}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const GANTT_ROWS = 12;

/** One task row's bar: a seeded offset and length, so neighbours never match. */
function ganttBar(index: number): { from: number; width: number } {
  const from = Math.round(skeletonUnit(23, index) * 48);
  const width = 14 + Math.round(skeletonUnit(29, index) * 32);
  return { from: Math.min(from, 100 - width), width };
}

/**
 * The Gantt panel while cards load: the real toolbar (inert; only the period
 * title is data), the facts and legend row, then grouped task rows — a name
 * cell beside a recessed track with staggered timeline bars. Keeps the real
 * grid geometry and row heights.
 */
export function GanttBoardSkeleton() {
  const phone = useCalendarPhone();
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div inert>
        <GanttToolbar
          title={<SkeletonText size="heading" width={140} />}
          zoom={phone ? "month" : "quarter"}
          group="stage"
          onPrevious={ignoreAction}
          onNext={ignoreAction}
          onToday={ignoreAction}
          onZoom={ignoreAction}
          onGroup={ignoreAction}
        />
      </div>
      <section
        aria-label="Gantt"
        className="bg-card shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border max-md:max-h-[calc(100dvh-var(--app-top-height,3.5rem))] xl:min-h-0 xl:flex-1"
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
          <SkeletonText size="caption" width={160} />
          <span className="flex items-center gap-4 md:ml-auto">
            {[0, 1, 2].map((index) => (
              <span key={index} className="flex items-center gap-2">
                <Skeleton circle className="size-2.5" />
                <SkeletonText size="caption" width={48} />
              </span>
            ))}
          </span>
        </div>
        <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] md:grid-cols-[15.5rem_minmax(0,1fr)]">
          <div className="bg-card sticky top-0 z-[6] h-[52px] border-b" />
          <div className="bg-card sticky top-0 z-[5] border-b px-4 py-2">
            <Skeleton className="h-8" />
          </div>
          <div
            aria-hidden="true"
            className="bg-muted pointer-events-none border-b border-l px-3 py-3"
          >
            <SkeletonText size="label" width="70%" />
          </div>
          <div
            aria-hidden="true"
            className="bg-muted relative border-b border-l px-3 py-2"
          >
            <Skeleton
              well
              className="absolute top-1/2 h-6 -translate-y-1/2 rounded-sm"
              style={{ left: "8%", width: "52%" }}
            />
          </div>
          {Array.from({ length: GANTT_ROWS }, (_, index) => {
            const bar = ganttBar(index);
            return (
              <div key={index} className="contents">
                <div className="bg-card sticky left-0 z-[3] flex h-11 min-w-0 items-center gap-2 border-b border-dotted px-3 py-0 text-sm md:pl-5 xl:h-10">
                  <SkeletonText
                    size="label"
                    seed={21}
                    width={skeletonWidth(21, index, 30, 90)}
                    className="min-w-0 flex-1"
                  />
                </div>
                <div className="bg-muted relative h-11 border-b border-l border-dotted xl:h-10">
                  <Skeleton
                    well
                    className="absolute top-1/2 h-6 -translate-y-1/2 rounded-sm"
                    style={{ left: `${bar.from}%`, width: `${bar.width}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

const POST_LIST_ROWS = 12;

/** Posts list rows: the title and the author/date meta, at row height. */
export function PostListRowsSkeleton({ seed = 31 }: { seed?: number }) {
  return (
    <div className="flex flex-col">
      {Array.from({ length: POST_LIST_ROWS }, (_, row) => (
        <div
          key={row}
          className="flex min-h-14 flex-col justify-center gap-2 border-b px-4 py-2 xl:min-h-[3.25rem]"
        >
          <SkeletonText
            size="body"
            seed={seed}
            width={skeletonWidth(seed, row, 55, 92)}
          />
          <SkeletonText
            size="caption"
            seed={seed + 1}
            width={skeletonWidth(seed + 1, row, 35, 60)}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * The Posts tab while the feed loads: the list panel (toolbar, rows, pager)
 * beside the reading pane (heading, meta, tapered paragraphs, links).
 * Phones show only the list, as the loaded view does with no selection.
 */
export function PostsBoardSkeleton() {
  return (
    <div className="slim-ui flex min-w-0 flex-col gap-4 lg:grid lg:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)] xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(20rem,24rem)_minmax(0,1fr)] xl:grid-rows-[minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col xl:min-h-0">
        <section
          aria-label="Posts"
          className="border-card-edge bg-card text-card-foreground shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border lg:min-h-0 xl:flex-1"
        >
          <div className="flex shrink-0 flex-col gap-2 border-b p-3">
            <div className="flex min-w-0 items-center gap-1">
              <SkeletonInput width="35%" className="min-w-0 flex-1" />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 xl:size-8 [&_svg]:size-4"
                disabled
                aria-label="Filters"
              >
                <ListFilter aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 xl:size-8 [&_svg]:size-4"
                disabled
                aria-label="Sort"
              >
                <ArrowUpDown aria-hidden="true" />
              </Button>
            </div>
            {/* The status tabs vary with the viewer's access: their row's
                height stays, so the list never shifts. */}
            <span aria-hidden="true" className="min-h-11 xl:min-h-8" />
          </div>
          <PostListRowsSkeleton />
          <nav
            aria-label="Post pages"
            className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2"
          >
            <SkeletonText size="caption" width={64} />
            <span className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 xl:size-8"
                disabled
                aria-label="Previous page"
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 xl:size-8"
                disabled
                aria-label="Next page"
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </span>
          </nav>
        </section>
      </div>
      <div className="flex min-w-0 flex-col max-lg:hidden xl:min-h-0">
        <PostPaneSkeleton />
      </div>
    </div>
  );
}

/** The reading pane while a post loads: heading, meta, body, links. */
export function PostPaneSkeleton() {
  return (
    <article
      aria-label="Post"
      className="border-card-edge bg-card text-card-foreground shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border lg:min-h-0 xl:flex-1"
    >
      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 border-b px-5 pt-3 pb-4">
        <div className="col-span-2 row-start-2 flex min-w-0 flex-col gap-2 pt-1 lg:col-span-1 lg:row-start-1">
          <SkeletonText size="heading" seed={41} width="75%" />
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <SkeletonAvatar size={24} />
            <SkeletonText size="label" width={140} />
            <SkeletonText size="label" width={120} />
          </span>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 px-5 py-5">
        <SkeletonParagraphs paragraphs={[3.75, 2.55]} seed={43} />
        <div className="flex max-w-2xl flex-col gap-3">
          <SkeletonFileCard seed={44} />
          <SkeletonFileCard seed={49} className="max-w-md" />
        </div>
      </div>
    </article>
  );
}

const MONTH_BARS: { week: number; from: number; width: number }[] = [
  { week: 0, from: 42, width: 30 },
  { week: 1, from: 8, width: 22 },
  { week: 1, from: 58, width: 18 },
  { week: 2, from: 28, width: 26 },
  { week: 3, from: 8, width: 20 },
  { week: 3, from: 48, width: 30 },
  { week: 4, from: 22, width: 24 },
  { week: 5, from: 58, width: 16 },
];

/**
 * A month grid silhouette: the weekday header, six fixed week rows with day
 * numbers and staggered event bars. Rows keep the real fixed heights, so the
 * grid holds its space before the workspace date or events arrive.
 */
export function MonthGridSkeleton({ seed = 51 }: { seed?: number }) {
  const weeks = [0, 1, 2, 3, 4, 5];
  return (
    <>
      <section
        aria-label="Calendar"
        className="border-card-edge bg-card shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border max-md:hidden xl:flex-1"
      >
        <div className="text-muted-foreground grid h-6 shrink-0 grid-cols-7 items-center border-b px-2 text-xs font-medium">
          {Array.from({ length: 7 }, (_, day) => (
            <SkeletonText key={day} size="caption" width={24} />
          ))}
        </div>
        <div className="relative grid grid-rows-[repeat(6,7rem)] xl:flex-1 xl:grid-rows-[repeat(6,minmax(73px,1fr))]">
          {weeks.map((week) => (
            <div
              key={week}
              className="relative min-h-0 overflow-hidden border-b last:border-b-0"
            >
              <div
                aria-hidden="true"
                className="absolute inset-0 grid grid-cols-7"
              >
                {Array.from({ length: 7 }, (_, day) => (
                  <span key={day} className="border-l first:border-l-0">
                    <span className="ml-1 grid h-6 min-w-6 place-items-center justify-self-start rounded-full px-2">
                      <SkeletonText size="caption" width={14} />
                    </span>
                  </span>
                ))}
              </div>
              {MONTH_BARS.filter((bar) => bar.week === week).map(
                (bar, index) => (
                  <Skeleton
                    key={index}
                    className="absolute top-8 h-6 rounded-full"
                    style={{ left: `${bar.from}%`, width: `${bar.width}%` }}
                  />
                ),
              )}
            </div>
          ))}
        </div>
      </section>
      <div className="flex flex-col gap-2 md:hidden">
        <section
          aria-label="Calendar"
          className="bg-card shadow-card rounded-container overflow-hidden border"
        >
          <div className="grid grid-cols-7 border-b px-2 py-2">
            {Array.from({ length: 7 }, (_, day) => (
              <span key={day} className="flex flex-col items-center gap-1">
                <Skeleton circle className="size-6" />
                <Skeleton circle className="size-1.5" />
              </span>
            ))}
          </div>
        </section>
        <CalendarDayRowsSkeleton seed={seed} />
      </div>
    </>
  );
}

/** Day-list rows for phones: the time, the swatch and title, the meta. */
export function CalendarDayRowsSkeleton({
  rows = 4,
  seed = 53,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <section
      aria-label="Selected day"
      className="border-card-edge bg-card shadow-card rounded-container overflow-hidden border"
    >
      <div className="bg-accent/50 flex min-h-8 items-center rounded-b-none border-b px-4 py-1">
        <SkeletonText size="caption" width={skeletonWidth(seed, 0, 40, 70)} />
      </div>
      <ul>
        {Array.from({ length: rows }, (_, row) => (
          <li key={row}>
            <div className="grid min-h-14 w-full grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-b px-4 py-2 md:min-h-10">
              <SkeletonText size="caption" width={56} />
              <span className="flex min-w-0 items-center gap-2">
                <Skeleton className="size-2.5 shrink-0 rounded-xs" />
                <SkeletonText
                  size="label"
                  seed={seed}
                  width={skeletonWidth(seed, row + 1, 50, 90)}
                  className="min-w-0 flex-1"
                />
              </span>
              <SkeletonText
                size="caption"
                width={skeletonWidth(seed + 2, row, 30, 55)}
                className="col-start-2"
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Upcoming groups: day headers over event rows. */
export function UpcomingListSkeleton({
  groups = 2,
  rowsPerGroup = 3,
  seed = 61,
}: {
  groups?: number;
  rowsPerGroup?: number;
  seed?: number;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      {Array.from({ length: groups }, (_, group) => (
        <section key={group} aria-label="Upcoming day">
          <div className="bg-accent/50 flex min-h-8 items-center rounded-b-none border-b px-4 py-1">
            <SkeletonText
              size="caption"
              width={skeletonWidth(seed, group, 35, 60)}
            />
          </div>
          <ul>
            {Array.from({ length: rowsPerGroup }, (_, row) => (
              <li key={row}>
                <div className="grid min-h-14 w-full grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-b px-4 py-2 md:min-h-10 md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,15rem)] md:py-2">
                  <SkeletonText size="caption" width={64} />
                  <span className="flex min-w-0 items-center gap-2">
                    <Skeleton className="size-2.5 shrink-0 rounded-xs" />
                    <SkeletonText
                      size="label"
                      seed={seed + group}
                      width={skeletonWidth(seed + group, row, 50, 88)}
                      className="min-w-0 flex-1"
                    />
                  </span>
                  <SkeletonText
                    size="caption"
                    width={skeletonWidth(seed + 9, row, 30, 55)}
                    className="col-start-2 md:col-start-auto"
                  />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The calendar list rail while reads are pending: checkbox, swatch, name. */
export function CalendarRailSkeleton({
  rows = 3,
  seed = 71,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <div className="flex flex-col gap-1" aria-hidden="true">
      <SkeletonText size="caption" width={80} />
      <ul className="flex flex-col">
        {Array.from({ length: rows }, (_, row) => (
          <li
            key={row}
            className="flex min-h-11 flex-wrap items-center gap-2 gap-x-2 rounded-lg px-1 xl:min-h-8"
          >
            <Skeleton className="size-4 rounded" />
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Skeleton className="size-2.5 shrink-0 rounded-xs" />
              <SkeletonText
                size="label"
                seed={seed}
                width={skeletonWidth(seed, row, 45, 80)}
                className="min-w-0 flex-1"
              />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Calendar tab while the workspace date or events load: the toolbar row
 * (title, view switch, search), the rail beside the month grid on wide
 * screens, and a day list on phones.
 */
export function CalendarBoardSkeleton() {
  const todayRef = useRef<HTMLButtonElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  return (
    <div className="flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
      <div inert>
        <BoardCalendarToolbar
          calendars={null}
          title={<SkeletonText size="heading" width={160} />}
          view="month"
          show="all"
          showOptions={["all"]}
          search=""
          navigation={{ previous: "Previous month", next: "Next month" }}
          todayRef={todayRef}
          titleRef={titleRef}
          onPrevious={ignoreAction}
          onNext={ignoreAction}
          onToday={ignoreAction}
          onView={ignoreAction}
          onShow={ignoreAction}
          onSearch={ignoreAction}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-4 xl:min-h-0 xl:flex-1 min-[90rem]:grid min-[90rem]:grid-cols-[232px_minmax(0,1fr)] min-[90rem]:grid-rows-[minmax(0,1fr)]">
        <aside
          aria-label="Calendars"
          className="border-card-edge bg-card text-card-foreground shadow-card hidden min-h-0 flex-col gap-4 overflow-hidden border p-3 min-[90rem]:flex"
        >
          <div className="flex flex-col gap-2">
            <SkeletonText size="label" width={140} />
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: 14 }, (_, day) => (
                <Skeleton key={day} circle className="size-6" />
              ))}
            </div>
          </div>
          <CalendarRailSkeleton />
          <CalendarRailSkeleton rows={2} seed={73} />
        </aside>
        <div className="flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
          <MonthGridSkeleton />
        </div>
      </div>
    </div>
  );
}

/** The event sheet while an event loads: facts, details, attachments. */
export function EventSheetSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <dl className="divide-y text-sm">
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="grid min-h-10 min-w-0 gap-1 py-2 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-center sm:gap-4"
          >
            <SkeletonText size="label" width={72} />
            <SkeletonText size="label" width={skeletonWidth(81, row, 40, 75)} />
          </div>
        ))}
      </dl>
      <SkeletonText size="body" lines={3.6} seed={83} />
      <div className="flex flex-col gap-3">
        <SkeletonFileCard seed={84} />
        <SkeletonFileCard seed={86} />
      </div>
    </div>
  );
}

/**
 * A card sheet while the card loads: the header, the real tab row (by card
 * kind when the board drew it, else the objective tabs), then the Details
 * fields in real labelled shells, a description, and checklist rows.
 */
export function CardSheetSkeleton({
  kind = "objective",
}: {
  /** The card's kind when the board already drew it; else objective tabs. */
  kind?: "record" | "objective";
}) {
  const tabs =
    kind === "record"
      ? ["On this board", "Details", "Linked records", "Files", "History"]
      : ["Details", "Files", "Linked records", "Activity"];
  return (
    <>
      <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-1 border-b p-5 pr-3 sm:flex-nowrap">
        <div className="order-2 flex min-w-0 flex-1 basis-full flex-col gap-2 sm:order-none sm:basis-auto">
          <SkeletonText size="caption" width={72} />
          <SkeletonText size="heading" lines={2} seed={91} />
          <SkeletonText size="label" width={180} />
        </div>
      </header>
      <div className="shrink-0 border-b px-5 py-3">
        <Tabs defaultValue={tabs[0]}>
          <TabsList
            aria-label="Card sections"
            className="max-w-full flex-nowrap justify-start overflow-x-auto overflow-y-hidden"
          >
            {tabs.map((tab) => (
              <TabsTrigger key={tab} value={tab} disabled className="shrink-0">
                {tab}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3">
        <div className="flex flex-col gap-5">
          <div>
            {kind === "record" ? (
              <SheetRow label="Stage">
                <SkeletonInput width="30%" className="w-full max-w-48" />
              </SheetRow>
            ) : null}
            <SheetRow label="Assignee">
              <SkeletonAvatar size={24} />
              <SkeletonText size="label" width={120} />
            </SheetRow>
            <SheetRow label="Start">
              <SkeletonInput width="40%" className="w-full max-w-48" />
            </SheetRow>
            <SheetRow label="Due">
              <SkeletonInput width="40%" className="w-full max-w-48" />
            </SheetRow>
            <SheetRow label="Labels">
              <SkeletonBadge shape="pill" width={64} />
              <SkeletonBadge shape="pill" width={48} />
            </SheetRow>
          </div>
          {kind === "objective" ? (
            <>
              <section aria-label="Description" className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Description</h3>
                <div className="relative min-w-0">
                  <Textarea
                    disabled
                    aria-hidden="true"
                    tabIndex={-1}
                    className="min-h-20"
                    data-skeleton-field
                  />
                  <div className="pointer-events-none absolute inset-0 px-3 py-2">
                    <SkeletonText size="body" lines={2.6} seed={93} />
                  </div>
                </div>
              </section>
              <section aria-label="Checklist" className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Checklist</h3>
                {[0, 1, 2].map((item) => (
                  <div
                    key={item}
                    className="flex min-h-11 items-center gap-3 xl:min-h-8"
                  >
                    <input
                      type="checkbox"
                      disabled
                      aria-hidden="true"
                      tabIndex={-1}
                      className="accent-foreground size-4 shrink-0"
                    />
                    <SkeletonText
                      size="label"
                      seed={97}
                      width={skeletonWidth(97, item, 45, 80)}
                      className="min-w-0 flex-1"
                    />
                  </div>
                ))}
              </section>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}

/**
 * Board settings Details while management access is checked: label-left
 * field rows and the save row, at the real label column.
 */
export function SettingsDetailsSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-5" aria-hidden="true">
      <div className="flex flex-col gap-1">
        <div className="grid min-w-0 gap-2 py-2 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
          <span className="text-muted-foreground text-sm sm:pt-2">Name</span>
          <SkeletonInput width="45%" />
        </div>
        <div className="grid min-w-0 gap-2 py-2 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
          <span className="text-muted-foreground text-sm sm:pt-2">
            Description
          </span>
          <div className="relative min-w-0">
            <Textarea
              disabled
              aria-hidden="true"
              tabIndex={-1}
              className="min-h-20"
              data-skeleton-field
            />
            <div className="pointer-events-none absolute inset-0 px-3 py-2">
              <SkeletonText size="body" lines={2.4} seed={95} />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-2 sm:pl-36">
          {/* Save changes needs manage access: held as space until known. */}
          <span aria-hidden="true" className="min-h-11 xl:min-h-8" />
        </div>
      </div>
    </div>
  );
}

/** Access group rows while groups load: the name and the level control. */
export function BoardGroupsSkeleton({
  rows = 3,
  seed = 101,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ul aria-label="Board groups" className="divide-border divide-y">
      {Array.from({ length: rows }, (_, row) => (
        <li key={row} className="flex min-w-0 flex-col gap-1 py-2 xl:py-1">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, row, 35, 60)}
              className="min-w-0 flex-1"
            />
            <span className="flex items-center gap-2">
              <SkeletonInput width="50%" className="w-28" />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Activity rows: the dot, the verb, who and when. */
export function ActivityFeedSkeleton({
  rows = 6,
  seed = 111,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ol
      aria-label="Board activity"
      className="divide-border flex min-w-0 flex-col divide-y rounded-lg border"
    >
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="flex min-h-14 min-w-0 items-start gap-2 px-3 py-2 text-sm xl:min-h-10 xl:items-center xl:py-0"
        >
          <span className="flex h-lh shrink-0 items-center xl:h-auto">
            <Skeleton circle className="size-2" />
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, row, 25, 45)}
            />
            <SkeletonText
              size="label"
              seed={seed + 1}
              width={skeletonWidth(seed + 1, row, 30, 55)}
              className={cn("min-w-0 flex-1")}
            />
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * Synthetic calendar items for a loading grid. They run through the real
 * month/week layout (bars take the top lanes, chips stack below), so the
 * skeleton holds the exact slots the events will fill. Render them with
 * `SkeletonCalendarChip` (or the skeleton branch of `CalendarRow`), never
 * with the interactive chip: they carry no data and open nothing.
 */
export const SKELETON_CALENDAR_ID = "__skeleton";

function skeletonEvent(
  key: string,
  startDate: string,
  endDate: string,
  allDay: boolean,
  startMinute: number | null,
  endMinute: number | null,
): CalendarItem {
  return {
    key,
    calendarId: SKELETON_CALENDAR_ID,
    kind: "event",
    title: "",
    startDate,
    endDate,
    allDay,
    startMinute,
    endMinute,
    location: "",
    repeat: "none",
    authorId: null,
    target: { kind: "event", eventId: "__skeleton", occurrenceDate: startDate },
  };
}

/** A YYYY-MM-DD day's fallback skeleton rows for an empty phone day list. */
export function fallbackSkeletonItems(date: string): CalendarItem[] {
  return [
    skeletonEvent(`${date}-fb-0`, date, date, false, 540, 600),
    skeletonEvent(`${date}-fb-1`, date, date, false, 840, 900),
  ];
}

/** A YYYY-MM-DD day shifted forward, without a date library. */
export function addSkeletonDays(date: string, offset: number): string {
  const time = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );
  return new Date(time + offset * 86_400_000).toISOString().slice(0, 10);
}

export function skeletonCalendarItems(
  days: readonly string[],
  seed = 131,
): CalendarItem[] {
  const out: CalendarItem[] = [];
  days.forEach((date, index) => {
    const pick = skeletonUnit(seed, index);
    if (pick < 0.42) {
      // One or two timed chips on the day.
      const count = pick < 0.18 ? 2 : 1;
      for (let chip = 0; chip < count; chip += 1) {
        const start =
          540 + Math.round(skeletonUnit(seed + 1, index * 2 + chip) * 420);
        out.push(
          skeletonEvent(
            `sk-${index}-${chip}`,
            date,
            date,
            false,
            start,
            start + 60,
          ),
        );
      }
    } else if (pick < 0.52 && index + 2 < days.length) {
      // A short multi-day all-day bar starting on the day.
      const span = 1 + Math.round(skeletonUnit(seed + 2, index) * 2);
      out.push(
        skeletonEvent(
          `sk-bar-${index}`,
          date,
          days[index + span],
          true,
          null,
          null,
        ),
      );
    } else if (pick < 0.62) {
      // A one-day all-day chip.
      out.push(skeletonEvent(`sk-day-${index}`, date, date, true, null, null));
    }
  });
  return out;
}
