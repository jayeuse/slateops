import {
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuSeparator,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
} from "@/components/ui/context-menu";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
} from "@/components/ui/popover";
import {
  Avatar as AvatarRoot,
  AvatarFallback,
  AvatarBadge,
} from "@/components/ui/avatar";
import {
  MoreHorizontal,
  Smile,
  Pencil,
  Reply,
  MessagesSquare,
  Pin,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Person } from "../../shared/data/sample-people";
import { EMOTES } from "../domain/view-model";

const ProfilePopoverContext = createContext<{
  activeId: string | null;
  setActiveId: Dispatch<SetStateAction<string | null>>;
} | null>(null);

export function ProfilePopoverProvider({ children }: { children: ReactNode }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  return (
    <ProfilePopoverContext.Provider value={{ activeId, setActiveId }}>
      {children}
    </ProfilePopoverContext.Provider>
  );
}

export function Avatar({
  name,
  large = false,
  size = "default",
  presence,
}: {
  name: string;
  large?: boolean;
  size?: "sm" | "default" | "lg";
  presence?: string;
}) {
  return (
    <AvatarRoot
      size={large ? "lg" : size}
      className={large ? "size-16" : undefined}
    >
      <AvatarFallback
        aria-hidden="true"
        className={large ? "text-xl" : undefined}
      >
        {name
          .split(" ")
          .map((part) => part[0])
          .slice(0, 2)
          .join("")}
      </AvatarFallback>
      {presence && (
        <AvatarBadge
          role="img"
          aria-label={presence}
          className={cn(
            presence === "Offline"
              ? "bg-muted-foreground"
              : presence === "Busy"
                ? "bg-warn"
                : "bg-flow",
          )}
        />
      )}
    </AvatarRoot>
  );
}

export function FloatingList({
  label,
  icon,
  text,
  count,
  className,
  children,
}: {
  label: string;
  icon: ReactNode;
  text?: string;
  count?: number;
  className?: string;
  children: (close: (returnFocus?: boolean) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const [returning, setReturning] = useState(true);
  const closeList = (returnFocus = true) => {
    setReturning(returnFocus);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setReturning(true);
        setOpen(next);
      }}
    >
      <PopoverTrigger
        ref={openerRef}
        render={
          <Button
            variant="ghost"
            aria-label={label}
            className={cn(
              "gap-2 px-2 font-medium max-[1099px]:w-11 max-[1099px]:px-0",
              className,
            )}
          />
        }
      >
        {icon}
        {text && <span className="hidden min-[1100px]:inline">{text}</span>}
        {count !== undefined && count > 0 && (
          <span
            aria-hidden="true"
            className="text-muted-foreground hidden text-xs font-normal min-[1100px]:inline"
          >
            {count}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        aria-label={label}
        finalFocus={() => (returning ? (openerRef.current ?? false) : false)}
        className="slim-ui w-[min(360px,calc(100vw-24px))] p-4 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      >
        <div className="mb-3 flex items-center justify-between">
          <PopoverTitle className="text-sm font-semibold">{label}</PopoverTitle>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`Close ${label.toLowerCase()}`}
            onClick={() => closeList(true)}
          >
            <X />
          </Button>
        </div>
        {children(closeList)}
      </PopoverContent>
    </Popover>
  );
}

export function EmojiPicker({
  onSelect,
  disabled = false,
  triggerClassName,
}: {
  onSelect: (emoji: string) => void;
  disabled?: boolean;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Use emotes"
            disabled={disabled}
            className={cn(
              "rounded-concentric [--r-inset:8px] [--r-parent:var(--radius-container)]",
              triggerClassName,
            )}
          />
        }
      >
        <Smile className="size-4" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={12}

        aria-label="Emoji picker"
        className="slim-ui w-56 p-3"
      >
        <PopoverTitle className="text-muted-foreground mb-2 text-xs font-semibold">
          Common emotes
        </PopoverTitle>
        <div className="grid grid-cols-4 gap-1">
          {EMOTES.map(({ emoji, label }) => (
            <Tooltip key={emoji}>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Insert ${emoji}`}
                    // eslint-disable-next-line slateops/control-height -- An emoji is a picture to pick: it stays large.
                    className="size-11 text-xl"
                    onClick={() => {
                      onSelect(emoji);
                      setOpen(false);
                    }}
                  />
                }
              >
                {emoji}
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function ProfilePopover({
  person,
  roleName,
  presence,
  onMessage,
  children,
  className,
}: {
  person: Person;
  roleName: string;
  presence: string;
  onMessage: (name: string) => void;
  children?: ReactNode;
  className?: string;
}) {
  const selection = useContext(ProfilePopoverContext);
  const id = useId();
  if (!selection)
    throw new Error("ProfilePopover requires ProfilePopoverProvider.");
  const { activeId, setActiveId } = selection;
  const open = activeId === id;
  function setOpen(nextOpen: boolean) {
    // A closing profile must not dismiss the profile that replaced it.
    setActiveId((current) => (nextOpen ? id : current === id ? null : current));
  }
  const trigger = useRef<HTMLButtonElement | null>(null);
  return (
    <Popover open={open} onOpenChange={setOpen} triggerId={id}>
      <PopoverTrigger
        id={id}
        render={
          <Button
            type="button"
            variant="ghost"
            className="h-auto justify-start p-0"
          />
        }
        ref={trigger}
        aria-label={`View profile for ${person.name}`}
        className={cn(
          "focus-visible:ring-ring flex shrink-0 items-center rounded-md text-left outline-none focus-visible:ring-2",
          className,
        )}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
      >
        {children ?? <Avatar name={person.name} presence={presence} />}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="right"
        sideOffset={8}
        collisionPadding={12}

        aria-label="Member profile"
        finalFocus={() => (activeId === null ? trigger.current : false)}
        className="slim-ui w-[min(280px,calc(100vw-24px))] gap-0 p-0 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      >
        <div className="bg-muted shadow-well h-14 border-b" />
        <div className="flex flex-col gap-3 px-4 pb-4">
          <div className="border-popover -mt-8 w-fit rounded-full border-4">
            <Avatar name={person.name} large presence={presence} />
          </div>
          <div>
            <PopoverTitle className="font-semibold">{person.name}</PopoverTitle>
            <p className="text-muted-foreground mt-1 text-xs">{presence}</p>
          </div>
          {(() => {
            const facts = (
              [
                ["Role", roleName],
                ["Title", person.title],
                ["Department", person.primary],
              ] as const
            ).filter(([, value]) => value?.trim());
            return facts.length ? (
              <dl className="flex flex-col gap-2 text-sm">
                {facts.map(([label, value]) => (
                  <div
                    key={label}
                    className="grid grid-cols-[64px_minmax(0,1fr)] items-baseline gap-2"
                  >
                    <dt className="text-muted-foreground text-xs">{label}</dt>
                    <dd className="min-w-0 text-sm wrap-anywhere">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null;
          })()}
          <Button
            onClick={() => {
              setOpen(false);
              onMessage(person.id);
            }}
          >
            Message {person.name}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

type MessageMenuProps = {
  tabIndex?: number;
  sequence?: number;
  position?: number;
  pageSize?: number;
  onOpen?: () => void;
  id: string;
  /** Names the actions button, so each message's button is distinct. */
  label: string;
  /** The viewer wrote this message: they can schedule it, not report it. */
  own: boolean;
  className?: string;
  highlighted?: boolean;
  children: ReactNode;
  mutable: boolean;
  canReact: boolean;
  canReply: boolean;
  canCreateThread: boolean;
  canReport: boolean;
  canEdit: boolean;
  editExpired: boolean;
  canElevate: boolean;
  canDelete: boolean;
  pinned: boolean;
  allowedReactions?: string[];
  onTool?: (
    view: "message-history" | "report" | "outbox",
    opener: HTMLElement,
  ) => void;
  onReaction: (emoji: string) => void;
  onEdit: () => void;
  onReply: () => void;
  onThread: () => void;
  onPin: () => void;
  onDelete: () => void;
};
export function MessageMenu({
  tabIndex = -1,
  sequence,
  position,
  pageSize,
  onOpen,
  id,
  label,
  own,
  className,
  highlighted,
  children,
  mutable,
  canReact,
  canReply,
  canCreateThread,
  canReport,
  canEdit,
  editExpired,
  canElevate,
  canDelete,
  pinned,
  allowedReactions,
  onTool,
  onReaction,
  onEdit,
  onReply,
  onThread,
  onPin,
  onDelete,
}: MessageMenuProps) {
  const [open, setOpen] = useState(false);
  const [reactionOpen, setReactionOpen] = useState(false);
  const [buttonAnchor, setButtonAnchor] = useState<HTMLElement | null>(null);
  const article = useRef<HTMLDivElement | null>(null);
  return (
    <ContextMenu
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.();
        else setReactionOpen(false);
        setOpen(next);
      }}
    >
      <ContextMenuTrigger
        render={
          <article
            id={id}
            aria-posinset={position}
            aria-setsize={pageSize}
            tabIndex={tabIndex}
            aria-label={
              sequence === undefined ? label : `Message ${sequence}: ${label}`
            }
            data-highlighted={highlighted || undefined}
          />
        }
        ref={article}
        className={cn(
          "group focus-visible:ring-ring relative rounded-md outline-none select-text focus-visible:ring-2 max-sm:min-h-11 forced-colors:border forced-colors:border-[CanvasText]",
          highlighted && "bg-accent ring-border ring-1",
          className,
        )}
        onContextMenu={() => {
          onOpen?.();
          setButtonAnchor(null);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            onOpen?.();
            setButtonAnchor(event.currentTarget);
            setOpen(true);
          }
        }}
      >
        {children}
        <div
          role="group"
          aria-label="Message actions"
          className={cn(
            "bg-popover absolute top-0 right-2 z-10 hidden items-center rounded-[var(--radius)] border shadow-md sm:flex",
            "pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
            open && "pointer-events-auto opacity-100",
          )}
        >
          {mutable && canReact && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Add reaction"
              onClick={(event) => {
                event.stopPropagation();
                onOpen?.();
                setButtonAnchor(event.currentTarget);
                setReactionOpen(true);
                setOpen(true);
              }}
            >
              <Smile aria-hidden="true" className="size-4" />
            </Button>
          )}
          {mutable && canReply && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Reply"
              onClick={(event) => {
                event.stopPropagation();
                onReply();
              }}
            >
              <Reply aria-hidden="true" className="size-4" />
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`Message actions: ${label}`}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={(event) => {
              event.stopPropagation();
              onOpen?.();
              setButtonAnchor(event.currentTarget);
              setOpen(true);
            }}
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </Button>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={`Message actions: ${label}`}
          aria-haspopup="menu"
          aria-expanded={open}
          className="text-muted-foreground absolute top-0 right-0 sm:hidden"
          onClick={(event) => {
            event.stopPropagation();
            onOpen?.();
            setButtonAnchor(event.currentTarget);
            setOpen(true);
          }}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </ContextMenuTrigger>
      {open && (
        <ContextMenuContent
          anchor={buttonAnchor ?? undefined}
          sideOffset={4}
          collisionPadding={10}
          aria-label={`Message actions: ${label}`}
          finalFocus={() => buttonAnchor ?? article.current}
          className="slim-ui w-56"
        >
          <ContextMenuGroup>
            <ContextMenuSub open={reactionOpen} onOpenChange={setReactionOpen}>
              <ContextMenuSubTrigger disabled={!mutable || !canReact}>
                <Smile />
                Add reaction
              </ContextMenuSubTrigger>
              <ContextMenuSubContent
                side="right"
                align="start"
                sideOffset={5}
                collisionPadding={10}
                aria-label="Common reactions"
                className="slim-ui w-44"
              >
                <ContextMenuGroup>
                  {EMOTES.filter(
                    ({ emoji }) =>
                      !allowedReactions || allowedReactions.includes(emoji),
                  ).map(({ emoji, label }) => (
                    <ContextMenuItem
                      key={emoji}
                      aria-label={`React with ${emoji}`}
                      onClick={() => onReaction(emoji)}
                    >
                      <span className="text-lg">{emoji}</span>
                      {label}
                    </ContextMenuItem>
                  ))}
                </ContextMenuGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            {canEdit && (
              <ContextMenuItem disabled={editExpired} onClick={onEdit}>
                <Pencil />
                Edit message
              </ContextMenuItem>
            )}
            <ContextMenuItem disabled={!mutable || !canReply} onClick={onReply}>
              <Reply />
              Reply
            </ContextMenuItem>
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ContextMenuItem
              disabled={!mutable || !canCreateThread}
              onClick={onThread}
            >
              <MessagesSquare />
              Create thread
            </ContextMenuItem>
            {canElevate && (
              <ContextMenuItem onClick={onPin}>
                <Pin />
                {pinned ? "Unpin message" : "Pin message"}
              </ContextMenuItem>
            )}
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            {(
              [
                ...(own ? [] : ([["report", "Report message"]] as const)),
                ["message-history", "Edit history"],
                ...(own ? ([["outbox", "Schedule a copy"]] as const) : []),
              ] as const
            ).map(([view, itemLabel]) => (
              <ContextMenuItem
                key={view}
                disabled={
                  view === "report" ? !canReport : view === "outbox" && !mutable
                }
                onClick={() => {
                  const opener = article.current;
                  if (opener) onTool?.(view, opener);
                }}
              >
                {itemLabel}
              </ContextMenuItem>
            ))}
          </ContextMenuGroup>
          {canDelete && (
            <>
              <ContextMenuSeparator />
              <ContextMenuGroup>
                <ContextMenuItem variant="destructive" onClick={onDelete}>
                  <Trash2 />
                  Delete message
                </ContextMenuItem>
              </ContextMenuGroup>
            </>
          )}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

export function RowEditMenu({
  label,
  actionsLabel,
  showActions = true,
  children,
  onEdit,
  actions = [],
  mute,
  notification,
  archive,
}: {
  label: "Channel settings" | "Category settings";
  actionsLabel: string;
  showActions?: boolean;
  children: ReactNode;
  /** Absent for people who cannot change settings. */
  onEdit?: (opener: HTMLElement) => void;
  notification?: {
    value: "all" | "mentions" | "mute";
    disabled: boolean;
    onChange: (value: "all" | "mentions" | "mute") => void;
  };
  actions?: {
    label: string;
    onSelect: (opener: HTMLElement) => void;
    disabled?: boolean;
    opensDialog?: boolean;
  }[];
  mute?: {
    label: string;
    items: { label: string; onSelect: (opener: HTMLElement) => void }[];
  };
  archive?: {
    label: string;
    onSelect: (opener: HTMLElement) => void;
    opensDialog?: boolean;
  };
}) {
  const [open, setOpen] = useState(false);
  const [buttonAnchor, setButtonAnchor] = useState<HTMLElement | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const openingEditor = useRef(false);
  function openAt(anchor: HTMLElement) {
    openingEditor.current = false;
    setButtonAnchor(anchor);
    setOpen(true);
  }
  return (
    <ContextMenu
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) openingEditor.current = false;
        setOpen(nextOpen);
      }}
    >
      <ContextMenuTrigger
        ref={row}
        className="group relative"
        data-menu-open={open ? "true" : undefined}
        onContextMenu={() => {
          openingEditor.current = false;
          setButtonAnchor(null);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            openAt(
              event.target instanceof HTMLElement
                ? event.target
                : event.currentTarget,
            );
          }
        }}
      >
        {children}
        {showActions && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={actionsLabel}
            aria-haspopup="menu"
            aria-expanded={open}
            className={cn(
              "pointer-events-none absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 max-md:pointer-events-auto max-md:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
              open && "pointer-events-auto opacity-100",
            )}
            onClick={(event) => {
              event.stopPropagation();
              openAt(event.currentTarget);
            }}
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </Button>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent
        anchor={buttonAnchor ?? undefined}
        sideOffset={4}
        collisionPadding={10}
        aria-label={actionsLabel}
        finalFocus={() =>
          openingEditor.current
            ? false
            : (buttonAnchor ?? row.current?.querySelector("button") ?? false)
        }
        className="slim-ui w-48"
      >
        <ContextMenuGroup>
          {onEdit && (
            <ContextMenuItem
              onClick={() => {
                const opener = row.current?.querySelector("button");
                if (!opener) return;
                openingEditor.current = true;
                onEdit(opener);
              }}
            >
              <Pencil aria-hidden="true" />
              {label}
            </ContextMenuItem>
          )}
          {actions.map((action) => (
            <ContextMenuItem
              key={action.label}
              disabled={action.disabled}
              onClick={() => {
                const opener = row.current?.querySelector("button");
                if (opener) {
                  openingEditor.current = !!action.opensDialog;
                  action.onSelect(opener);
                }
              }}
            >
              {action.label}
            </ContextMenuItem>
          ))}
          {mute && (
            <ContextMenuSub>
              <ContextMenuSubTrigger>{mute.label}</ContextMenuSubTrigger>
              <ContextMenuSubContent className="slim-ui w-44">
                <ContextMenuGroup>
                  {mute.items.map((item) => (
                    <ContextMenuItem
                      key={item.label}
                      onClick={() => {
                        const opener = row.current?.querySelector("button");
                        if (opener) {
                          openingEditor.current = false;
                          item.onSelect(opener);
                        }
                      }}
                    >
                      {item.label}
                    </ContextMenuItem>
                  ))}
                </ContextMenuGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          {notification && (
            <ContextMenuSub>
              <ContextMenuSubTrigger disabled={notification.disabled}>
                Notify:{" "}
                {
                  { all: "All", mentions: "Mentions", mute: "Mute" }[
                    notification.value
                  ]
                }
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="slim-ui">
                <ContextMenuRadioGroup
                  value={notification.value}
                  onValueChange={(value) => {
                    if (
                      value === "all" ||
                      value === "mentions" ||
                      value === "mute"
                    )
                      notification.onChange(value);
                  }}
                  aria-label="Conversation notifications"
                >
                  {(["all", "mentions", "mute"] as const).map((value) => (
                    <ContextMenuRadioItem key={value} value={value}>
                      {
                        { all: "All", mentions: "Mentions", mute: "Mute" }[
                          value
                        ]
                      }
                    </ContextMenuRadioItem>
                  ))}
                </ContextMenuRadioGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
        </ContextMenuGroup>
        {archive && (
          <>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem
                onClick={() => {
                  const opener = row.current?.querySelector("button");
                  if (opener) {
                    openingEditor.current = !!archive.opensDialog;
                    archive.onSelect(opener);
                  }
                }}
              >
                {archive.label}
              </ContextMenuItem>
            </ContextMenuGroup>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
