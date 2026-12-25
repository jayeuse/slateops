"use client";

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { Route } from "next";
import { Plus } from "lucide-react";
import { useDisplayWeekStart } from "@/components/use-display-region";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import type { WorkspaceRegion } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import type { KanbanCard } from "../adapters/board-kanban-schemas";
import type { WeekStart } from "../domain/calendar-dates";
import {
  MAX_STAGED,
  cardSpan,
  edgeWords,
  ganttAnnouncement,
  ganttDays,
  ganttGroups,
  ganttLines,
  ganttMonths,
  ganttTitle,
  ganttWeeks,
  ganttWindow,
  parseGanttGroup,
  parseGanttZoom,
  shiftGanttAnchor,
  todayOffset,
  unsavedWords,
  withStaged,
  type CardDates,
  type GanttGroup,
  type GanttZoom,
} from "../domain/gantt";
import { NO_FILTERS, cardName, cardTabs } from "../domain/kanban";
import { useCalendarPhone } from "../hooks/use-calendar-media";
import { useGanttStaging } from "../hooks/use-gantt-staging";
import { useKanbanBoardData } from "../hooks/use-kanban-board-data";
import { useKanbanCommands } from "../hooks/use-kanban-commands";
import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";
import { eventCardEditable } from "../domain/card-sheet";
import { KanbanCardSheet } from "./board-card-sheet";
import { BoardGanttCreateDialog } from "./board-gantt-create-dialog";
import { GanttBoardSkeleton } from "./board-loading-skeletons";
import { GANTT_KEYS_HINT, GanttChart } from "./board-gantt-chart";
import { GanttToolbar } from "./board-gantt-toolbar";
import { chartVar } from "./board-kanban-card";
import { BoardRemoveItemDialog } from "./board-remove-item-dialog";
import { apiErrorReference } from "@/lib/api-errors";

/** The Gantt's URL words: zoom, group, and the open card. */
export type BoardGanttParams = Partial<
  Record<"zoom" | "group" | "card", string | null>
>;

/**
 * A board's Gantt tab (BR72–BR76): the board's cards by their dates, grouped
 * by stage, assignee or label. Writers move a bar or its end, by pointer or
 * keyboard; each change is staged until Save changes sends them in one
 * batch. It reads the Kanban's complete card list, so another viewer's
 * change refreshes it while staged changes stay (G8).
 */
export function ServerBackedBoardGantt({
  board,
  search,
  region,
  today,
  weekStart: workspaceWeekStart,
  kanbanHref,
  primarySlot = null,
  onParams,
  onDraftStateChange,
}: {
  board: {
    id: string;
    level: "read" | "write" | "manage";
    status: "active" | "archived";
  };
  search: string;
  region: WorkspaceRegion;
  today: string;
  weekStart: WeekStart;
  kanbanHref: Route;
  primarySlot?: HTMLElement | null;
  onParams: (changes: BoardGanttParams) => void;
  onDraftStateChange: (dirty: boolean, pending: boolean) => void;
}) {
  const boardId = board.id;
  const active = board.status === "active";
  const canWrite = active && board.level !== "read";
  const canManage = active && board.level === "manage";
  const viewerId = useVerifiedWorkspaceUserId();
  const phone = useCalendarPhone();
  const weekStart = useDisplayWeekStart(workspaceWeekStart);
  const params = new URLSearchParams(search);
  const zoom = parseGanttZoom(params.get("zoom"), phone);
  // Phones group by stage, as the comp draws them (BR76).
  const group: GanttGroup = phone
    ? "stage"
    : parseGanttGroup(params.get("group"));
  const selectedCardId = params.get("card");
  const commands = useKanbanCommands(boardId);
  const {
    stagesRead,
    labelsRead,
    cardsRead,
    stages,
    labels,
    allCards,
    labelMap,
    people,
    hold,
  } = useKanbanBoardData({
    boardId,
    tab: "gantt",
    filters: NO_FILTERS,
    today,
    weekStart,
    phone,
  });
  const staging = useGanttStaging(boardId, allCards);
  const dirty = staging.staged.size > 0;
  useEffect(() => {
    onDraftStateChange(dirty, staging.saving);
  }, [dirty, staging.saving, onDraftStateChange]);
  useEffect(() => () => onDraftStateChange(false, false), [onDraftStateChange]);

  const [anchor, setAnchor] = useState<string | null>(null);
  // Today scrolls today into view again, even in the period it is in.
  const [todayTick, setTodayTick] = useState(0);
  const currentAnchor = anchor ?? today;
  const [announcement, setAnnouncement] = useState("");
  const [datesFor, setDatesFor] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const removing =
    removingId !== null
      ? (allCards.find((card) => card.id === removingId) ?? null)
      : null;
  useEffect(() => {
    if (removingId === null || removing !== null) return;
    setRemovingId(null);
    if (selectedCardId === removingId) {
      setDatesFor(null);
      onParams({ card: null });
    }
  }, [removingId, removing, selectedCardId, onParams]);
  const describedBy = useId();
  const requestArchive = (card: KanbanCard): Promise<boolean> => {
    if (cardTabs(card).length > 1) {
      setRemovingId(card.id);
      return Promise.resolve(false);
    }
    return commands.archive(card, cardName(card));
  };

  const shown = withStaged(allCards, staging.staged);
  const { groups, unscheduled } = ganttGroups({
    cards: shown,
    stages,
    labels,
    group,
    personName: (id) => people.get(id)?.name ?? null,
  });
  const window = currentAnchor
    ? ganttWindow(zoom, currentAnchor, weekStart)
    : null;
  // The legend lists the labels that color a bar (BR74), in board order.
  const used = new Set(
    shown.flatMap((card) => {
      if (!cardSpan(card) || card.record?.locked) return [];
      const first = labels.find((label) => card.labelIds.includes(label.id));
      return first ? [first.id] : [];
    }),
  );
  const legendLabels = labels.filter((label) => used.has(label.id));

  const stage = (card: KanbanCard, to: CardDates) => {
    const saved = allCards.find((item) => item.id === card.id) ?? card;
    const next = staging.stage(saved, to);
    if (next)
      setAnnouncement(ganttAnnouncement(cardName(card), to, next.size, region));
  };
  const undo = () => {
    const restored = staging.undo();
    if (restored.size > 0)
      setAnnouncement(`Changes restored. ${unsavedWords(restored.size)}.`);
  };
  const openCard = (card: KanbanCard) => {
    if (card.record?.locked) return;
    setDatesFor(null);
    onParams({ card: card.id });
  };
  const addDates = (card: KanbanCard) => {
    setDatesFor(card.id);
    onParams({ card: card.id });
  };

  const pending = stagesRead.isPending || cardsRead.isPending;
  const failed = stagesRead.isError || cardsRead.isError || labelsRead.isError;
  const selectedCard = selectedCardId
    ? (allCards.find((card) => card.id === selectedCardId) ?? null)
    : null;
  const count = staging.staged.size;

  const newItem = canWrite ? (
    <Button
      type="button"
      data-gantt-new-item=""
      onClick={() => setCreating(true)}
    >
      <Plus aria-hidden="true" />
      New item
    </Button>
  ) : null;

  return (
    <div className="slim-ui flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
      {primarySlot && newItem ? createPortal(newItem, primarySlot) : null}
      {window && allCards.length > 0 ? (
        <GanttToolbar
          title={ganttTitle(zoom, currentAnchor, weekStart, region, phone)}
          zoom={zoom}
          group={group}
          onPrevious={() =>
            setAnchor(shiftGanttAnchor(zoom, currentAnchor, -1))
          }
          onNext={() => setAnchor(shiftGanttAnchor(zoom, currentAnchor, 1))}
          onToday={() => {
            setAnchor(today);
            setTodayTick((tick) => tick + 1);
          }}
          onZoom={(next: GanttZoom) =>
            onParams({
              zoom: next === parseGanttZoom(null, phone) ? null : next,
            })
          }
          onGroup={(next) =>
            onParams({ group: next === "stage" ? null : next })
          }
        />
      ) : null}
      <p id={describedBy} className="sr-only">
        {GANTT_KEYS_HINT}
      </p>
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
      {failed && !pending ? (
        <ReadError
          message={
            stagesRead.data && cardsRead.data
              ? "The board could not be refreshed. It shows the last loaded cards."
              : "The Gantt could not be loaded."
          }
          reference={apiErrorReference(
            stagesRead.error ?? cardsRead.error ?? labelsRead.error,
          )}
          onRetry={() => void commands.refresh()}
        />
      ) : null}
      <LoadingRegion
        loading={pending || !window}
        label="Loading the Gantt"
        skeleton={<GanttSkeleton />}
        className="flex min-w-0 flex-col *:flex *:min-w-0 *:flex-col xl:min-h-0 xl:flex-1 xl:*:min-h-0 xl:*:flex-1"
      >
        {stagesRead.data && cardsRead.data && window ? (
          allCards.length === 0 ? (
            <section
              aria-label="Gantt"
              className="bg-card shadow-card rounded-container grid min-h-60 min-w-0 place-content-center gap-1 border p-6 text-center xl:min-h-0 xl:flex-1"
            >
              <p data-slot="empty-title" className="font-semibold">
                No items yet
              </p>
              <p className="text-muted-foreground text-sm">
                {canWrite
                  ? "Add an item and it shows here by its dates."
                  : "Board writers add items."}
              </p>
              {canWrite ? (
                <Button
                  data-gantt-new-item=""
                  className="mt-2 justify-self-center"
                  onClick={() => setCreating(true)}
                >
                  <Plus aria-hidden="true" />
                  New item
                </Button>
              ) : null}
            </section>
          ) : (
            <GanttChart
              boardId={boardId}
              stages={stages}
              today={today}
              pending={commands.pending}
              window={window}
              zoom={zoom}
              axis={{
                weeks: ganttWeeks(window, zoom, region),
                months: ganttMonths(window, region, zoom),
                days: ganttDays(window, zoom),
                lines: ganttLines(window, zoom),
                today: todayOffset(window, today),
              }}
              todayTick={todayTick}
              groups={groups}
              unscheduled={unscheduled}
              labels={labels}
              staged={staging.staged}
              region={region}
              phone={phone}
              viewerId={viewerId}
              canManage={canManage}
              canWrite={canWrite}
              canMove={canWrite && !phone && !staging.saving}
              describedBy={describedBy}
              facts={`${allCards.length} ${allCards.length === 1 ? "card" : "cards"} · ${unscheduled.length} unscheduled`}
              legend={
                legendLabels.length > 0 ? (
                  <ul
                    aria-label="Labels in use"
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm md:ml-auto"
                  >
                    {legendLabels.map((label) => (
                      <li
                        key={label.id}
                        className="inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <span
                          aria-hidden="true"
                          className="size-2.5 rounded-full"
                          style={{ background: chartVar(label.color) }}
                        />
                        {label.name}
                      </li>
                    ))}
                  </ul>
                ) : null
              }
              onStage={stage}
              onEdge={(card, side) =>
                setAnnouncement(edgeWords(cardName(card), side, zoom))
              }
              onOpen={openCard}
              onAddDates={addDates}
              onDragging={hold}
              onMoveTo={(card, stageId) => {
                const target = stages.find((stage) => stage.id === stageId);
                return target ? commands.move(card, target, null) : undefined;
              }}
              onAssign={(card, assigneeId) =>
                commands.saveFields(card, { assigneeId })
              }
              onDue={(card, dueOn) => commands.saveFields(card, { dueOn })}
              onToggleLabel={(card, labelId) =>
                void commands.setLabels(
                  card,
                  card.labelIds.includes(labelId)
                    ? card.labelIds.filter((id) => id !== labelId)
                    : [...card.labelIds, labelId],
                )
              }
              onSync={(card, changes) => void commands.setTabs(card, changes)}
              onArchive={requestArchive}
            />
          )
        ) : null}
      </LoadingRegion>
      {/* Results sit above the save bar; after a save or a Discard, one
          muted line takes the bar's place until the next change. */}
      <div
        className={cn(
          "flex shrink-0 flex-col gap-2",
          // Empty, it holds only the live region and takes no room.
          !(
            staging.full ||
            staging.problems.length > 0 ||
            staging.failure ||
            count > 0 ||
            staging.notice
          ) && "sr-only",
        )}
      >
        {staging.full ? (
          <Alert variant="warning">
            Save these changes first: one save holds {MAX_STAGED} cards.
          </Alert>
        ) : null}
        {staging.problems.length > 0 || staging.failure ? (
          <Alert
            role="alert"
            variant="destructive"
            reference={staging.failure ? staging.failureReference : undefined}
          >
            <ul className="flex flex-col gap-1">
              {staging.problems.map((problem) => (
                <li key={problem.cardId}>{problem.text}</li>
              ))}
              {staging.failure ? <li>{staging.failure}</li> : null}
            </ul>
          </Alert>
        ) : null}
        {count > 0 ? (
          <div className="bg-popover rounded-container flex flex-wrap items-center gap-3 border py-2 pr-3 pl-4 shadow-md">
            <span className="mr-auto flex items-center gap-2 font-semibold">
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-[var(--warn)]"
              />
              {unsavedWords(count)}
            </span>
            <Button
              type="button"
              variant="ghost"
              disabled={staging.saving}
              onClick={() => {
                // The result line below speaks now; the staged count
                // no longer holds.
                setAnnouncement("");
                staging.discard();
              }}
            >
              Discard
            </Button>
            <Button
              type="button"
              pending={staging.saving}
              pendingLabel="Saving…"
              onClick={() => {
                setAnnouncement("");
                void staging.save();
              }}
            >
              Save changes
            </Button>
          </div>
        ) : null}
        <div
          className={cn(
            "text-muted-foreground flex min-h-11 items-center gap-2 px-1 text-sm xl:min-h-8",
            (count > 0 || !staging.notice) && "sr-only",
          )}
        >
          <p role="status">{staging.notice}</p>
          {staging.canUndo && staging.notice ? (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="inline-flex min-h-11 items-center rounded-sm px-1 font-medium text-[var(--action-text)] outline-none hover:underline focus-visible:outline-2 focus-visible:outline-[var(--focus)] xl:min-h-8"
                onClick={undo}
              >
                Undo
              </button>
            </>
          ) : null}
        </div>
      </div>
      <KanbanCardSheet
        boardId={boardId}
        cardId={selectedCardId}
        listed={selectedCard}
        canWrite={canWrite}
        canManage={canManage}
        stages={stages}
        labels={labels}
        labelMap={labelMap}
        people={people}
        region={region}
        today={today}
        tab="gantt"
        kanbanHref={kanbanHref}
        focusDates={datesFor !== null && datesFor === selectedCardId}
        onMove={(card, target) =>
          commands.move(card, target, null, { quiet: true })
        }
        onSync={commands.setTabs}
        onArchive={requestArchive}
        onClose={() => {
          setDatesFor(null);
          onParams({ card: null });
        }}
      />
      <BoardGanttCreateDialog
        open={creating}
        stagesCount={stages.length}
        kanbanHref={kanbanHref}
        region={region}
        onClose={() => setCreating(false)}
        onAddObjective={async (input) => {
          await commands.addObjective({
            stageId: null,
            ...input,
            inGantt: true,
          });
        }}
        onAddRecord={async (input) => {
          await commands.addRecordCard({
            stageId: null,
            ...input,
            inGantt: true,
          });
        }}
      />
      <BoardRemoveItemDialog
        open={removing !== null}
        tab="gantt"
        otherTabs={
          removing ? cardTabs(removing).filter((tab) => tab !== "gantt") : []
        }
        hideDelete={
          removing !== null &&
          removing.kind === "event" &&
          !eventCardEditable(removing, viewerId, canManage)
        }
        onCancel={() => setRemovingId(null)}
        onConfirm={async (choice) => {
          const card = removing;
          if (!card) return;
          if (choice === "remove")
            await commands.removeFromTab(card, "gantt", { throwOnError: true });
          else
            await commands.archive(card, cardName(card), {
              throwOnError: true,
            });
          setRemovingId(null);
          if (selectedCardId === card.id) {
            setDatesFor(null);
            onParams({ card: null });
          }
        }}
      />
    </div>
  );
}

function GanttSkeleton() {
  return <GanttBoardSkeleton />;
}
