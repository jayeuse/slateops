"use client";

import {
  createContext,
  Fragment,
  useId,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useDraggable } from "@dnd-kit/core";
import { Check, FileText, Lock, MoreHorizontal } from "lucide-react";
import { PersonAvatar } from "@/components/person-avatar";
import { Button } from "@/components/ui/button";
import {
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import type { WorkspaceRegion } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import type { CardTabs } from "../adapters/board-kanban-api";
import type { KanbanCard, KanbanLabel } from "../adapters/board-kanban-schemas";
import type {
  CardMenuDueOption,
  CardMenuItem,
  CardMenuSubmenu,
} from "../domain/card-menu";
import {
  cardLabel,
  cardName,
  dueWords,
  recordFieldTexts,
  type CardTab,
} from "../domain/kanban";

/** The Kanban's way to sync a card from its menu, provided by the board tab. */
export const KanbanCardSyncContext = createContext<
  ((card: KanbanCard, changes: Partial<CardTabs>) => void) | null
>(null);

/** A person on a card: their name and avatar, when their card was read. */
export type KanbanPerson = { name: string; avatarUrl: string | null };

/** A chart series color as a CSS value (BR69). */
export const chartVar = (color: string | null) =>
  color ? `var(--${color})` : "var(--ink-muted)";

export function LabelChip({
  label,
}: {
  label: Pick<KanbanLabel, "color" | "name">;
}) {
  return (
    <span
      className="text-foreground inline-flex h-5 items-center gap-2 rounded-full px-2 text-xs font-medium whitespace-nowrap"
      style={{
        background: `color-mix(in oklab, ${chartVar(label.color)} 22%, var(--popover))`,
      }}
    >
      <span
        aria-hidden="true"
        className="size-2 rounded-full"
        style={{ background: chartVar(label.color) }}
      />
      {label.name}
    </span>
  );
}

/** What a card shows (BR63, BR67): no field-name labels, one fact line. */
function CardFace({
  card,
  labels,
  person,
  region,
  today,
}: {
  card: KanbanCard;
  labels: ReadonlyMap<string, KanbanLabel>;
  person: KanbanPerson | null;
  region: WorkspaceRegion;
  today: string;
}) {
  const due = dueWords(card, region, today);
  const record = card.record && !card.record.locked ? card.record : null;
  const chips = card.labelIds.flatMap((id) => {
    const label = labels.get(id);
    return label ? [label] : [];
  });
  const fields = recordFieldTexts(card, region);
  // The fact line shows only with something to say (BR67).
  const hasFacts = Boolean(
    record?.status || due || card.checklist.total > 0 || person,
  );
  return (
    <>
      {record ? (
        <span className="text-muted-foreground flex items-center gap-2 text-xs">
          <FileText aria-hidden="true" className="size-3.5" />
          {record.moduleName}
        </span>
      ) : null}
      {chips.length > 0 ? (
        <span className="flex flex-wrap gap-1">
          {chips.map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
        </span>
      ) : null}
      <span className="line-clamp-2 font-medium">{cardName(card)}</span>
      {fields.length > 0 ? (
        <span className="text-muted-foreground truncate text-xs tabular-nums">
          {fields.join(" · ")}
        </span>
      ) : null}
      {hasFacts ? (
        <span className="text-muted-foreground flex min-h-6 items-center gap-2 text-xs tabular-nums">
          {record?.status ? (
            <span className="bg-accent text-accent-foreground inline-flex h-5 items-center rounded-sm px-2 font-medium">
              {record.status.value}
            </span>
          ) : null}
          {due ? (
            <span className={cn(due.late && "text-warn-text font-medium")}>
              {due.text}
            </span>
          ) : null}
          {card.checklist.total > 0 ? (
            <span className="inline-flex items-center gap-1">
              <Check aria-hidden="true" className="size-3.5" />
              {card.checklist.done}/{card.checklist.total}
            </span>
          ) : null}
          {person ? (
            <span className="ml-auto" title={person.name}>
              <PersonAvatar
                id={card.assigneeId}
                name={person.name}
                avatarUrl={person.avatarUrl}
                size={24}
              />
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

/** The note body, shared by the board and the lifted copy under the pointer. */
export const noteClass =
  "bg-popover text-foreground border-[var(--card-edge,var(--border))] flex min-w-0 flex-col gap-2 rounded-concentric [--r-parent:var(--radius-container)] [--r-inset:4px] [--r-border:1px] border px-3 py-2 text-left text-sm shadow-xs";

export type CardDragState = "idle" | "lifted" | "source";

/** The lifted card under the pointer (BR67): raised lift, focus-color edge. */
export function KanbanCardOverlay(props: {
  card: KanbanCard;
  labels: ReadonlyMap<string, KanbanLabel>;
  person: KanbanPerson | null;
  region: WorkspaceRegion;
  today: string;
}) {
  return props.card.record?.locked ? (
    <div
      className={cn(
        noteClass,
        "w-full -rotate-[1.5deg] border-[var(--focus)] shadow-md",
      )}
    >
      <LockedFace />
    </div>
  ) : (
    <div
      className={cn(
        noteClass,
        "w-full -rotate-[1.5deg] cursor-grabbing border-[var(--focus)] shadow-md",
      )}
    >
      <CardFace {...props} />
    </div>
  );
}

function LockedFace() {
  return (
    <span className="text-muted-foreground flex items-center gap-2 text-sm">
      <Lock aria-hidden="true" className="size-3.5" />
      No access to this record
    </span>
  );
}

export type CardMenuHandlers = {
  onOpen: () => void;
  onMove: (stageId: string) => void;
  onAssign: (assigneeId: string | null) => void;
  onDue: (option: CardMenuDueOption) => void;
  onToggleLabel: (labelId: string) => void;
  onSync: (target: CardTab) => void;
  onCopyLink: () => void;
  onArchive: () => void;
};

function OptionText({
  label,
  reason,
  reasonId,
}: {
  label: string;
  reason: string | null;
  reasonId?: string;
}) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>{label}</span>
      {reason ? (
        <span
          id={reasonId}
          className="text-muted-foreground text-xs font-normal"
        >
          {reason}
        </span>
      ) : null}
    </span>
  );
}

function CardSubmenu({
  item,
  handlers,
  menuCardId,
  onAssignOpen,
  reasonId,
}: {
  item: CardMenuItem & { submenu: CardMenuSubmenu };
  handlers: CardMenuHandlers;
  menuCardId?: string;
  onAssignOpen?: (open: boolean) => void;
  reasonId?: string;
}) {
  const baseId = useId();
  const { submenu } = item;
  const listReason =
    submenu.kind === "labels"
      ? (submenu.options.find((option) => option.reason)?.reason ?? null)
      : null;
  const listReasonId = listReason ? `${baseId}-list-reason` : undefined;
  return (
    <ContextMenuSub
      onOpenChange={(open) => {
        if (submenu.kind === "assign") onAssignOpen?.(open);
      }}
    >
      <ContextMenuSubTrigger
        disabled={item.reason !== null}
        aria-label={item.reason ? item.label : undefined}
        aria-describedby={reasonId}
        className={item.reason ? "data-disabled:opacity-100" : undefined}
      >
        {item.label}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent
        data-card-menu={menuCardId}
        className="slim-ui min-w-44"
      >
        <ContextMenuGroup>
          {submenu.kind === "move"
            ? submenu.options.map((option, index) => {
                const reason = option.reason ?? null;
                const reasonId = reason
                  ? `${baseId}-${index}-reason`
                  : undefined;
                return (
                  <ContextMenuItem
                    key={option.id}
                    role="menuitemradio"
                    aria-checked={option.current}
                    aria-label={reason ? option.label : undefined}
                    aria-describedby={reasonId}
                    disabled={reason !== null}
                    className={reason ? "data-disabled:opacity-100" : undefined}
                    onClick={() => handlers.onMove(option.id)}
                  >
                    <Check
                      aria-hidden="true"
                      className={cn(!option.current && "invisible")}
                    />
                    <OptionText
                      label={option.label}
                      reason={reason}
                      reasonId={reasonId}
                    />
                  </ContextMenuItem>
                );
              })
            : null}
          {submenu.kind === "assign"
            ? submenu.options.map((option, index) => {
                const reason = option.reason ?? null;
                const disabled = reason !== null || option.disabled === true;
                const reasonId = reason
                  ? `${baseId}-${index}-reason`
                  : undefined;
                return (
                  <ContextMenuItem
                    key={option.id ?? index}
                    aria-label={disabled ? option.label : undefined}
                    aria-describedby={reasonId}
                    disabled={disabled}
                    className={
                      disabled ? "data-disabled:opacity-100" : undefined
                    }
                    onClick={() => {
                      if (option.action === "open-card") handlers.onOpen();
                      else handlers.onAssign(option.id);
                    }}
                  >
                    {option.action === "open-card" || option.disabled ? null : (
                      <Check
                        aria-hidden="true"
                        className={cn(!option.current && "invisible")}
                      />
                    )}
                    <OptionText
                      label={option.label}
                      reason={reason}
                      reasonId={reasonId}
                    />
                  </ContextMenuItem>
                );
              })
            : null}
          {submenu.kind === "due"
            ? submenu.options.map((option, index) => {
                const reason = option.reason ?? null;
                const reasonId = reason
                  ? `${baseId}-${index}-reason`
                  : undefined;
                return (
                  <ContextMenuItem
                    key={option.id}
                    aria-label={reason ? option.label : undefined}
                    aria-describedby={reasonId}
                    disabled={reason !== null}
                    className={reason ? "data-disabled:opacity-100" : undefined}
                    onClick={() => handlers.onDue(option)}
                  >
                    <OptionText
                      label={option.label}
                      reason={reason}
                      reasonId={reasonId}
                    />
                  </ContextMenuItem>
                );
              })
            : null}
          {submenu.kind === "labels"
            ? submenu.options.map((option) => {
                const reason = option.reason ?? null;
                return (
                  <ContextMenuItem
                    key={option.id}
                    role="menuitemcheckbox"
                    aria-checked={option.checked}
                    aria-label={reason ? option.label : undefined}
                    aria-describedby={reason ? listReasonId : undefined}
                    disabled={reason !== null}
                    className={reason ? "data-disabled:opacity-100" : undefined}
                    closeOnClick={false}
                    onClick={() => handlers.onToggleLabel(option.id)}
                  >
                    <Check
                      aria-hidden="true"
                      className={cn(!option.checked && "invisible")}
                    />
                    <LabelChip
                      label={{ name: option.label, color: option.color }}
                    />
                  </ContextMenuItem>
                );
              })
            : null}
          {submenu.kind === "sync"
            ? submenu.options.map((option, index) => {
                const reason = option.reason;
                const reasonId = reason
                  ? `${baseId}-${index}-reason`
                  : undefined;
                return (
                  <ContextMenuItem
                    key={option.id}
                    aria-label={option.label}
                    aria-describedby={reasonId}
                    disabled={reason !== null}
                    className={reason ? "data-disabled:opacity-100" : undefined}
                    onClick={() => handlers.onSync(option.id)}
                  >
                    <OptionText
                      label={option.label}
                      reason={reason}
                      reasonId={reasonId}
                    />
                  </ContextMenuItem>
                );
              })
            : null}
        </ContextMenuGroup>
        {submenu.kind === "labels" && listReason ? (
          <p
            id={listReasonId}
            className="text-muted-foreground px-2 py-1 text-xs font-normal"
          >
            {listReason}
          </p>
        ) : null}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** The items of one card menu, from the shared list (N17 menu 2 and 3). */
export function CardMenuItems({
  items,
  handlers,
  menuCardId,
  onAssignOpen,
}: {
  items: readonly CardMenuItem[];
  handlers: CardMenuHandlers;
  menuCardId?: string;
  onAssignOpen?: (open: boolean) => void;
}) {
  const baseId = useId();
  const listReason = items.find((item) => item.reason)?.reason ?? null;
  const listReasonId = listReason ? `${baseId}-list-reason` : undefined;
  const run = (id: CardMenuItem["id"]) => {
    if (id === "open") handlers.onOpen();
    else if (id === "copy-link") handlers.onCopyLink();
    else if (id === "archive") handlers.onArchive();
  };
  return (
    <>
      {items.map((item) => (
        <Fragment key={item.id}>
          {item.separated ? <ContextMenuSeparator /> : null}
          {item.submenu ? (
            <CardSubmenu
              item={item as CardMenuItem & { submenu: CardMenuSubmenu }}
              handlers={handlers}
              menuCardId={menuCardId}
              onAssignOpen={onAssignOpen}
              reasonId={item.reason ? listReasonId : undefined}
            />
          ) : (
            <ContextMenuItem
              disabled={item.reason !== null}
              aria-label={item.reason ? item.label : undefined}
              aria-describedby={item.reason ? listReasonId : undefined}
              className={item.reason ? "data-disabled:opacity-100" : undefined}
              onClick={() => run(item.id)}
            >
              {item.label}
            </ContextMenuItem>
          )}
        </Fragment>
      ))}
      {listReason ? (
        <p
          id={listReasonId}
          className="text-muted-foreground px-2 py-1 text-xs font-normal"
        >
          {listReason}
        </p>
      ) : null}
    </>
  );
}

export type KanbanCardProps = {
  card: KanbanCard;
  labels: readonly KanbanLabel[];
  labelMap: ReadonlyMap<string, KanbanLabel>;
  person: KanbanPerson | null;
  region: WorkspaceRegion;
  today: string;
  stages: readonly { id: string; name: string }[];
  canWrite: boolean;
  canManage: boolean;
  canDrag: boolean;
  pending: boolean;
  /** "lifted" by the keyboard; "source" while the pointer drags it. */
  drag: CardDragState;
  describedBy: string;
  /** This card's menu is open. */
  menuOpen: boolean;
  onOpen: (card: KanbanCard) => void;
  onKey: (card: KanbanCard, event: KeyboardEvent<HTMLElement>) => void;
  /** Focus left a lifted card: the move is cancelled. */
  onLiftLost: (card: KanbanCard) => void;
  onMenu: (card: KanbanCard, opener: HTMLElement) => void;
};

/**
 * One card on the board, as a note (BR66, BR67). The whole note opens the
 * card; writers drag it, lift it with Space, or move it from its menu
 * (WCAG 2.5.7). A locked record card shows no name and never opens.
 */
export function KanbanCardNote(props: KanbanCardProps) {
  const { card, canWrite, canDrag, pending, drag } = props;
  const { setNodeRef, listeners } = useDraggable({
    id: `card:${card.id}`,
    data: { type: "card", cardId: card.id },
    disabled: !canDrag || pending,
  });
  const locked = card.record?.locked === true;
  const name = cardName(card);
  const lifted = drag === "lifted";
  const frame = cn(
    noteClass,
    "hover:border-[var(--rule-strong)]",
    lifted && "shadow-md border-[var(--focus)] ring-2 ring-[var(--focus)]",
    drag === "source" && "border-dashed opacity-30",
    pending && "opacity-70",
  );
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (canWrite) props.onKey(card, event);
  };
  // A lift ends when focus leaves the card, except into its own menu.
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (!lifted) return;
    const next = event.relatedTarget;
    if (
      next instanceof Element &&
      (event.currentTarget.contains(next) ||
        next.closest(`[data-card-menu="${CSS.escape(card.id)}"]`))
    )
      return;
    props.onLiftLost(card);
  };
  // Space lifts instead of opening: a button would also click on key up.
  const onKeyUp = (event: KeyboardEvent<HTMLElement>) => {
    if (canWrite && event.key === " ") event.preventDefault();
  };
  // Readers see the button on an unlocked card; a locked card's writer
  // still has Move to and Archive.
  const showMenu = !locked || canWrite;
  const menuButton = showMenu ? (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={`Card actions for ${name}`}
      aria-haspopup="menu"
      aria-expanded={props.menuOpen}
      data-card-menu-opener={card.id}
      data-menu-open={props.menuOpen ? "" : undefined}
      // Hidden at rest only where a pointer can hover (wide screens);
      // tablets and phones always show it at 44px.
      className="absolute top-1 right-1 pointer-coarse:opacity-100 xl:[@media(hover:hover)]:[[data-card-note]:not(:hover)_&:not(:focus-visible):not([data-menu-open])]:opacity-0"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => props.onMenu(card, event.currentTarget)}
    >
      <MoreHorizontal aria-hidden="true" />
    </Button>
  ) : null;
  return (
    <div
      ref={setNodeRef}
      data-kanban-card={card.id}
      data-card-note=""
      className="group/card relative min-w-0"
      // Focus leaving the card and its menu ends a keyboard lift.
      onBlur={onBlur}
      {...(locked ? {} : listeners)}
    >
      {locked ? (
        <div
          role="group"
          aria-label="No access to this record"
          data-kanban-focus={card.id}
          tabIndex={canWrite ? 0 : undefined}
          aria-describedby={canWrite ? props.describedBy : undefined}
          className={cn(
            frame,
            "cursor-default border-dashed bg-[color-mix(in_oklab,var(--surface-sunken)_60%,var(--card))] pr-12 outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)] xl:pr-9",
            canDrag && "cursor-grab",
          )}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          {...listeners}
        >
          <LockedFace />
          {menuButton}
        </div>
      ) : (
        <>
          <button
            type="button"
            data-kanban-focus={card.id}
            aria-label={cardLabel(card, {
              region: props.region,
              today: props.today,
              labelNames: card.labelIds.flatMap((id) => {
                const label = props.labelMap.get(id);
                return label ? [label.name] : [];
              }),
              assignee: props.person?.name ?? null,
            })}
            aria-describedby={canWrite ? props.describedBy : undefined}
            className={cn(
              frame,
              "w-full outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)]",
              showMenu && "pr-12 xl:pr-9",
              canDrag ? "cursor-grab" : "cursor-pointer",
            )}
            onClick={() => props.onOpen(card)}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
          >
            <CardFace
              card={card}
              labels={props.labelMap}
              person={props.person}
              region={props.region}
              today={props.today}
            />
          </button>
          {menuButton}
        </>
      )}
    </div>
  );
}

/** The dashed place where a lifted card lands (BR67). */
export function DropSlot({ stageName }: { stageName: string }): ReactNode {
  return (
    <div
      aria-hidden="true"
      className="text-action-text rounded-concentric grid min-h-16 place-content-center border-[1.5px] border-dashed border-[var(--action)] text-xs font-medium [--r-inset:4px] [--r-parent:var(--radius-container)]"
    >
      Drops here · {stageName}
    </div>
  );
}

export const stageColorStyle = (color: string | null): CSSProperties =>
  ({ "--stage-color": chartVar(color) }) as CSSProperties;
