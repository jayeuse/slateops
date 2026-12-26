"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import {
  Check,
  ChevronDown,
  ListChecks,
  MoreHorizontal,
  X,
} from "lucide-react";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { Alert } from "@/components/ui/alert";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SkeletonText } from "@/components/ui/skeleton-parts";
import { CardSheetSkeleton } from "./board-loading-skeletons";
import type { WorkspaceRegion } from "@/lib/date-time";
import { reportDone, reportError } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import type { CardTabs } from "../adapters/board-kanban-api";
import type {
  CardSheet,
  KanbanCard,
  KanbanLabel,
  KanbanStage,
} from "../adapters/board-kanban-schemas";
import {
  cardLink,
  cardMetaLine,
  EVENT_EDIT_REFUSAL,
  eventCardEditable,
  eventClockTime,
  otherTabsLabel,
} from "../domain/card-sheet";
import {
  CARD_TAB_NAMES,
  cardName,
  cardTabs,
  missingCardTabs,
  type CardTab,
} from "../domain/kanban";
import { useCardSheet, type CardSheetModel } from "../hooks/use-card-sheet";
import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";
import {
  AssigneeRow,
  DateRow,
  DescriptionField,
  LabelsRow,
  SheetRow,
  type CardFieldContext,
} from "./board-card-fields";
import { CardActivityList, CardChecklist } from "./board-card-checklist";
import { chartVar, type KanbanPerson } from "./board-kanban-card";
import { RecordCardSheetBody } from "./board-record-card-sheet";
import { ServerBoardAttachments } from "./server-backed-board-attachments";
import { ServerBoardRecordLinks } from "./server-backed-board-record-links";
import { CARD_SYNC_NO_STAGES_REASON } from "../domain/card-menu";

const tab = "shrink-0";

export type KanbanCardSheetProps = {
  boardId: string;
  /** The card the address names (`card=<id>`), or null when none is open. */
  cardId: string | null;
  /** The card as the board drew it, when it did. */
  listed: KanbanCard | null;
  canWrite: boolean;
  /** The viewer manages this board: may edit any event card's details. */
  canManage: boolean;
  stages: readonly KanbanStage[];
  labels: readonly KanbanLabel[];
  labelMap: ReadonlyMap<string, KanbanLabel>;
  people: ReadonlyMap<string, KanbanPerson>;
  region: WorkspaceRegion;
  today: string;
  /** The tab the sheet opened from. */
  tab: CardTab;
  /** The Kanban address for the zero-stage sync refusal. */
  kanbanHref: Route;
  /** A move from the sheet; it saves at once, with no toast. */
  onMove: (card: KanbanCard, stage: KanbanStage) => Promise<KanbanCard | null>;
  onSync: (
    card: KanbanCard,
    changes: Partial<CardTabs>,
  ) => Promise<KanbanCard | null>;
  /** Archive or remove: a single tab archives; two or more ask first. */
  onArchive: (card: KanbanCard) => void;
  onClose: () => void;
  /** The Gantt's "Add dates": the sheet opens on the card's first date field. */
  focusDates?: boolean;
  /** Managers: the Labels row opens the board's Labels editor (C4). */
  onCreateLabels?: () => void;
};

const DATES_FIELD = "[data-card-dates]";

/**
 * A card's sheet (BR64): an objective opens a right sheet in the record
 * sheet grammar; a record card opens the shared record sheet with "On this
 * board" first. Writers edit and readers read; a card the viewer cannot
 * open says so, with no Retry for a refusal (Role states). Phones show it
 * full screen (BR71).
 */
export function KanbanCardSheet(props: KanbanCardSheetProps) {
  const { boardId, cardId, listed, onClose } = props;
  const model = useCardSheet({ boardId, cardId, listed });
  const [editing, setEditing] = useState(false);
  const state = model.state;
  return (
    <Sheet
      open={cardId !== null}
      dismissible={!editing}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        className="slim-ui flex w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:w-[min(92vw,40rem)]"
        initialFocus={() =>
          (props.focusDates
            ? document.querySelector<HTMLElement>(DATES_FIELD)
            : null) ?? true
        }
        finalFocus={() =>
          (cardId
            ? document.querySelector<HTMLElement>(
                `[data-kanban-focus="${CSS.escape(cardId)}"]`,
              )
            : null) ?? true
        }
      >
        {state.kind === "ready" ? (
          <ReadySheet
            {...props}
            model={model}
            sheet={state.sheet}
            onEditingChange={setEditing}
          />
        ) : (
          <>
            <header className="flex shrink-0 items-start gap-3 border-b p-5 pr-3">
              <div className="min-w-0 flex-1">
                <SheetTitle className="text-lg leading-tight font-semibold">
                  {state.kind === "unavailable"
                    ? "This card is not available."
                    : state.kind === "error"
                      ? "This card could not be loaded."
                      : "Opening card"}
                </SheetTitle>
                {state.kind === "error" ? null : (
                  <SheetDescription className="text-muted-foreground mt-1 text-sm">
                    {state.kind === "unavailable"
                      ? "It may have been removed, or you may not have access."
                      : "Loading the card."}
                  </SheetDescription>
                )}
              </div>
              <CloseCard onClose={onClose} />
            </header>
            {state.kind === "error" ? (
              <div className="p-5">
                <ReadError
                  message="Check your connection, then try again."
                  reference={state.reference}
                  onRetry={state.retry}
                />
              </div>
            ) : state.kind === "loading" ? (
              <CardSheetSkeleton
                kind={listed?.kind === "record" ? "record" : "objective"}
              />
            ) : null}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CloseCard({
  onClose,
  disabled = false,
}: {
  onClose: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="shrink-0"
      aria-label="Close card"
      disabled={disabled}
      onClick={onClose}
    >
      <X aria-hidden="true" />
    </Button>
  );
}

function ReadySheet({
  model,
  sheet,
  onEditingChange,
  ...props
}: KanbanCardSheetProps & {
  model: CardSheetModel;
  sheet: CardSheet;
  onEditingChange: (editing: boolean) => void;
}) {
  const { boardId, canWrite, stages, region, today, onClose } = props;
  const currentTab = props.tab;
  const card = sheet.card;
  const viewerId = useVerifiedWorkspaceUserId();
  const eventCard = card.kind === "event";
  const eventDetailsEditable =
    eventCard && !eventCardEditable(card, viewerId, props.canManage)
      ? false
      : true;
  const context: CardFieldContext = {
    model,
    sheet,
    canWrite,
    canEditDetails: canWrite && eventDetailsEditable,
    region,
    onCreateLabels: props.onCreateLabels,
  };
  const stage = stages.find((item) => item.id === card.stageId) ?? null;
  const eventTimedClock = eventClockTime(card.event, region);
  const filesTarget =
    eventCard && card.event
      ? {
          kind: "event" as const,
          boardId,
          contentId: card.event.eventId,
        }
      : { kind: "card" as const, boardId, contentId: card.id };
  const canEditFiles = canWrite && eventDetailsEditable;
  const eventDetailsRefusal =
    eventCard && canWrite && !eventDetailsEditable ? EVENT_EDIT_REFUSAL : null;
  const [moving, setMoving] = useState(false);
  const [syncing, setSyncing] = useState<CardTab | null>(null);
  const otherTabs = otherTabsLabel(card, currentTab);
  const hideSingleTabArchive =
    eventCard && !eventDetailsEditable && cardTabs(card).length <= 1;
  const syncTo = async (target: CardTab) => {
    if (syncing !== null) return;
    setSyncing(target);
    try {
      await props.onSync(
        card,
        target === "kanban"
          ? { inKanban: true }
          : target === "gantt"
            ? { inGantt: true }
            : { inCalendar: true },
      );
    } finally {
      setSyncing(null);
    }
  };
  // A sheet that opened loading has no date field yet: focus it once ready.
  const focusedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!props.focusDates || focusedFor.current === card.id) return;
    focusedFor.current = card.id;
    document.querySelector<HTMLElement>(DATES_FIELD)?.focus();
  }, [props.focusDates, card.id]);
  const move = async (target: KanbanStage) => {
    if (target.id === card.stageId || moving) return;
    setMoving(true);
    try {
      if (await props.onMove(card, target)) model.moved(target.name);
    } finally {
      setMoving(false);
    }
  };
  const archive = () => {
    const asks = cardTabs(card).length > 1;
    props.onArchive(card);
    if (!asks) onClose();
  };
  const copyLink = (
    <DropdownMenuItem
      onClick={() => {
        void navigator.clipboard
          .writeText(
            cardLink(
              window.location.origin,
              boardId,
              card.id,
              card.inKanban,
              card.inGantt,
            ),
          )
          .then(
            () => reportDone("Link copied"),
            () => reportError("Could not copy the link"),
          );
      }}
    >
      Copy link
    </DropdownMenuItem>
  );
  const feedback = (
    <>
      {model.problem ? (
        <Alert
          role="alert"
          variant="destructive"
          reference={model.problemReference}
        >
          {model.problem}
        </Alert>
      ) : null}
      {/* Empty, it takes no room but stays a live region. */}
      <p role="status" className="text-muted-foreground text-sm empty:sr-only">
        {model.notice}
      </p>
    </>
  );

  if (card.record && !card.record.locked)
    return (
      <RecordCardSheetBody
        boardId={boardId}
        record={card.record}
        context={context}
        stages={stages}
        labels={props.labels}
        labelMap={props.labelMap}
        people={props.people}
        region={region}
        kanbanHref={props.kanbanHref}
        syncing={syncing}
        otherTabs={otherTabs}
        moving={moving}
        copyLink={copyLink}
        feedback={feedback}
        onMove={(target) => void move(target)}
        onSync={(target) => void syncTo(target)}
        onArchive={archive}
        onClose={onClose}
        onEditingChange={onEditingChange}
      />
    );

  const meta = cardMetaLine(card, stage?.name ?? null, region, today);
  return (
    <>
      {/* Phones put the actions on a row above the title, so it keeps
          the whole width (BR71). */}
      <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-1 border-b p-5 pr-3 sm:flex-nowrap">
        <div className="order-2 min-w-0 flex-1 basis-full sm:order-none sm:basis-auto">
          <p className="text-muted-foreground flex items-center gap-2 text-xs">
            <ListChecks aria-hidden="true" className="size-3.5" />
            {eventCard ? "Event" : "Objective"}
          </p>
          {canWrite && eventDetailsEditable ? (
            <>
              <SheetTitle className="sr-only">{cardName(card)}</SheetTitle>
              <TitleField context={context} />
            </>
          ) : (
            <SheetTitle className="mt-1 text-lg leading-tight font-semibold wrap-anywhere">
              {cardName(card)}
            </SheetTitle>
          )}
          <SheetDescription className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 text-sm">
            {stage ? (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ background: chartVar(stage.color) }}
              />
            ) : null}
            {/* One line of text: "Doing · Due Oct 30 · Also in Gantt". */}
            <span className="tabular-nums">
              {meta.stage}
              {meta.stage && (meta.due || otherTabs) ? " · " : ""}
              {meta.late ? (
                <span className="text-warn-text">{meta.due}</span>
              ) : (
                meta.due
              )}
              {meta.due && otherTabs ? " · " : ""}
              {otherTabs}
            </span>
          </SheetDescription>
        </div>
        <div className="order-1 ml-auto flex shrink-0 items-center gap-1 sm:order-none sm:ml-0">
          {canWrite && card.inKanban ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-2"
                    disabled={moving}
                  />
                }
              >
                Move to stage
                <ChevronDown aria-hidden="true" data-icon="inline-end" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="slim-ui min-w-48">
                {stages.map((item) => (
                  <DropdownMenuItem
                    key={item.id}
                    role="menuitemradio"
                    aria-checked={item.id === card.stageId}
                    onClick={() => void move(item)}
                  >
                    <Check
                      aria-hidden="true"
                      className={cn(item.id !== card.stageId && "invisible")}
                    />
                    {item.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="More card actions"
                />
              }
            >
              <MoreHorizontal aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="slim-ui min-w-48">
              {copyLink}
              {canWrite && !hideSingleTabArchive ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={archive}>
                    {cardTabs(card).length > 1
                      ? "Remove or delete…"
                      : eventCard
                        ? "Archive event"
                        : "Archive card"}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <CloseCard onClose={onClose} />
        </div>
      </header>
      {eventDetailsRefusal ? (
        <p
          role="note"
          className="text-muted-foreground shrink-0 border-b px-5 py-3 text-sm"
        >
          {eventDetailsRefusal}
        </p>
      ) : null}
      <Tabs
        defaultValue="details"
        className="min-h-0 flex-1 gap-0"
        onValueChange={(value) => {
          if (canEditFiles && (value === "files" || value === "links"))
            model.loadVersions();
        }}
      >
        <div className="shrink-0 border-b px-5 py-3">
          <TabsList
            aria-label="Card sections"
            className="max-w-full flex-nowrap justify-start overflow-x-auto overflow-y-hidden"
          >
            <TabsTrigger value="details" className={tab}>
              Details
            </TabsTrigger>
            <TabsTrigger value="files" className={tab}>
              Files
            </TabsTrigger>
            <TabsTrigger value="links" className={tab}>
              Linked records
            </TabsTrigger>
            <TabsTrigger value="activity" className={tab}>
              Activity
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent
          value="details"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3"
        >
          <div className="flex flex-col gap-5">
            {feedback}
            <div>
              <AssigneeRow context={context} people={props.people} />
              <DateRow
                label="Start"
                field="start"
                value={card.startOn}
                context={context}
                onSave={(date) => model.save("start", { startOn: date })}
              />
              <DateRow
                label="Due"
                field="due"
                value={card.dueOn}
                context={context}
                onSave={(date) => model.save("due", { dueOn: date })}
              />
              {eventTimedClock ? (
                <SheetRow label="Time">
                  <span className="tabular-nums">{eventTimedClock}</span>
                </SheetRow>
              ) : null}
              <LabelsRow
                context={context}
                labels={props.labels}
                labelMap={props.labelMap}
              />
            </div>
            {canWrite ? (
              <CardSyncGroup
                card={card}
                stages={stages}
                kanbanHref={props.kanbanHref}
                syncing={syncing}
                onSync={(target) => void syncTo(target)}
                eventDetailsEditable={eventDetailsEditable}
              />
            ) : null}
            <DescriptionField context={context} />
            <CardChecklist context={context} />
          </div>
        </TabsContent>
        <TabsContent
          value="files"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3"
        >
          {canEditFiles ? (
            model.versions ? (
              <ServerBoardAttachments
                access="edit"
                target={filesTarget}
                versions={model.versions}
                refreshVersions={model.refreshVersions}
                onBusyChange={() => undefined}
              />
            ) : (
              <div className="flex flex-col gap-2" aria-hidden="true">
                <SkeletonText size="label" width="60%" />
                <SkeletonText size="label" width="40%" />
              </div>
            )
          ) : (
            <ServerBoardAttachments access="read" target={filesTarget} />
          )}
        </TabsContent>
        <TabsContent
          value="links"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3"
        >
          {canEditFiles ? (
            model.versions ? (
              <ServerBoardRecordLinks
                access="edit"
                target={filesTarget}
                versions={model.versions}
                refreshVersions={model.refreshVersions}
              />
            ) : (
              <div className="flex flex-col gap-2" aria-hidden="true">
                <SkeletonText size="label" width="55%" />
                <SkeletonText size="label" width="45%" />
              </div>
            )
          ) : (
            <ServerBoardRecordLinks access="read" target={filesTarget} />
          )}
        </TabsContent>
        <TabsContent
          value="activity"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3"
        >
          <CardActivityList
            boardId={boardId}
            cardId={card.id}
            region={region}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}

function CardSyncGroup({
  card,
  stages,
  kanbanHref,
  syncing,
  onSync,
  eventDetailsEditable,
}: {
  card: KanbanCard;
  stages: readonly KanbanStage[];
  kanbanHref: Route;
  syncing: CardTab | null;
  onSync: (target: CardTab) => void;
  eventDetailsEditable: boolean;
}) {
  const missing = missingCardTabs(card);
  if (missing.length === 0) return null;
  const undated = !card.startOn && !card.dueOn;
  const eventCalendarBlocked = card.kind === "event" && !eventDetailsEditable;
  return (
    <section aria-label="Sync" className="flex flex-col gap-2">
      <h3 data-slot="section-title" className="text-sm font-medium">
        Sync
      </h3>
      <div className="flex flex-wrap gap-2">
        {missing.map((target) => {
          const blocked =
            (target === "kanban" && stages.length === 0) ||
            (target === "calendar" && (undated || eventCalendarBlocked));
          return (
            <Button
              key={target}
              type="button"
              variant="outline"
              disabled={blocked || syncing !== null}
              onClick={() => onSync(target)}
            >
              Sync to {CARD_TAB_NAMES[target]}
            </Button>
          );
        })}
      </div>
      {missing.includes("kanban") && stages.length === 0 ? (
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <p>{CARD_SYNC_NO_STAGES_REASON}</p>
          <GuardedWorkspaceLink
            href={kanbanHref}
            className="text-action-text focus-visible:outline-ring inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 xl:min-h-8"
          >
            Open Kanban
          </GuardedWorkspaceLink>
        </div>
      ) : null}
      {missing.includes("calendar") && undated ? (
        <p className="text-muted-foreground text-sm">
          Add a start or due date before syncing to Calendar.
        </p>
      ) : null}
    </section>
  );
}

/**
 * The objective's title, edited in place; it keeps the revision it began
 * from, and an empty title puts the saved one back.
 */
function TitleField({ context }: { context: CardFieldContext }) {
  const card = context.sheet.card;
  const saved = card.title ?? "";
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(
    null,
  );
  const commit = () => {
    // A save in flight locks the field, which blurs it: that blur is not a
    // second edit.
    if (!draft || context.model.saving === "title") return;
    const text = draft.text.trim();
    if (!text || text === saved) return setDraft(null);
    void context.model
      .save("title", { title: text }, draft.revision)
      .finally(() => setDraft(null));
  };
  // The sheet title in type and place; a field shows only under the pointer
  // and in focus. A plain one-row text area that grows with its words, so a
  // long title wraps as the sheet title does; the slim field size and skin
  // (a 32px well at 14px) do not turn it into a small field. Enter saves.
  return (
    <textarea
      aria-label="Card title"
      rows={1}
      maxLength={200}
      className="hover:border-input focus-visible:border-input focus-visible:outline-ring -mx-2 mt-1 field-sizing-content min-h-11 w-full min-w-0 resize-none overflow-hidden rounded-lg border border-transparent bg-transparent px-2 py-1 text-lg leading-tight font-semibold wrap-anywhere text-[color:var(--data-ink)] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 disabled:cursor-not-allowed xl:min-h-9"
      value={draft?.text ?? saved}
      disabled={context.model.saving === "title"}
      onChange={(event) => {
        // A title is one line: a pasted line break becomes a space.
        const text = event.currentTarget.value.replace(/\s*\n\s*/g, " ");
        setDraft((current) => ({
          text,
          revision: current?.revision ?? card.revision,
        }));
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape" && draft) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}
