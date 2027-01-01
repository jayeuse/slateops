"use client";
import {
  lazy,
  Suspense,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  Bell,
  ChevronDown,
  MessageSquare,
  MessagesSquare,
  Plus,
  Search,
  Table,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUserPreferences } from "@/components/theme-provider";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { DepartmentMark } from "@/components/systems/shared/components/department-mark";
import { cn } from "@/lib/utils";
import { Action } from "../../shared/components/ui";
import { RowEditMenu } from "./floating";
import { CommsMenu } from "./comms-menu";
import { preloadChannelEditor, type CommsDialogsState } from "./comms-dialogs";
import { newChannel, threadMessages, type Thread } from "../domain/view-model";
import { recordContext } from "../domain/records";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsClient } from "../state/client-context";
import { useCommsRead } from "../state/runtime";
import type { CommsConversation } from "../state/use-comms-conversation";
import type { NavigationState } from "../state/use-comms-navigation";
import { useCommsListActions } from "../state/use-comms-list-actions";
import {
  muteActive,
  muteDurations,
  useCommsSidebar,
  type SidebarRow,
} from "../state/use-comms-sidebar";
import { ConversationRow } from "./conversation-row";

const noSubscription = () => () => {};
/** Apple keyboards say Command; the static export renders Ctrl until hydrated. */
function useAppleKeyboard() {
  return useSyncExternalStore(
    noSubscription,
    () => /mac|iphone|ipad/i.test(navigator.platform),
    () => false,
  );
}

// Loaded on the first typed search, so a cold load carries none of it.
const PeopleMatches = lazy(() =>
  import("./people-matches").then((module) => ({
    default: module.PeopleMatches,
  })),
);

export function ConversationList({
  conversation,
  navigation,
  dialogs,
  select,
  openThread,
  findInputRef,
  onLeaveFind,
}: {
  conversation: CommsConversation;
  navigation: NavigationState;
  dialogs: CommsDialogsState;
  select: (id: string) => void;
  openThread: (thread: Thread, conversation: string) => void;
  findInputRef: RefObject<HTMLInputElement | null>;
  onLeaveFind: () => void;
}) {
  const { channels, categories, directs, records, messages, threads } =
    useCommsWorkspaceView();
  const { catalog, managedDepartmentIds } = useCommsClient();
  const { keyboardShortcuts, disabled: shortcutsDisabled } =
    useUserPreferences();
  const apple = useAppleKeyboard();
  const shortcut = keyboardShortcuts === true && !shortcutsDisabled;
  const { channel, menuAccess } = conversation;
  const [search, setSearch] = useState("");
  const channelsMenu = useRef<HTMLButtonElement>(null);
  const { moveCategory } = useCommsListActions();
  const actions = useCommsSidebar();
  // The same workspace creation check the conversation reads (one request);
  // it names the viewer's role, so a guest is never offered a conversation.
  const creationCheck = useCommsRead(
    "channel-creation:workspace",
    (client, signal) =>
      client.getChannelCreationCheck({ kind: "workspace" }, { signal }),
  );
  const role = creationCheck.data?.membership_role;
  const guest = role === "guest";
  const startTitleId = useId();
  // DR-5.7: while the filter has text, only what matches shows.
  // Trimmed, as the People read trims it; only spaces count as no text.
  const trimmed = search.trim();
  const typed = trimmed.toLowerCase();
  const visible = actions.rows.filter(
    (row) => !row.preferences.hidden && row.name.toLowerCase().includes(typed),
  );
  const hasChannels = actions.rows.some(
    (item) => item.conversation.kind === "channel",
  );
  // Channels exist but the viewer hid every one of them.
  const channelsHidden =
    !typed &&
    hasChannels &&
    !visible.some((item) => item.conversation.kind === "channel");
  const firstRun = !typed && !visible.length && !hasChannels;
  const hasDirect = visible.some(
    (item) => item.conversation.kind !== "channel",
  );
  // Direct-message actions wait for the role: a guest never sees them, even
  // while the check loads or after it fails (D3).
  const startsDirect = !!role && !guest;
  // Item 5: a typed search also lists people for whoever may start a direct.
  const findsPeople = startsDirect && !!typed;
  const openDirect = () => {
    dialogs.setDirectError("");
    dialogs.setDmOpen(true);
  };
  const createChannel = (opener: HTMLElement) =>
    dialogs.setEditor({
      opener,
      kind: "channel",
      value: newChannel(undefined),
    });
  const startGuidance = menuAccess.canCreate
    ? "Create the first channel for this organization."
    : "Channels you can read appear here.";
  const starred = visible.filter((row) => row.preferences.starred);
  const uncategorized = visible.filter(
    (item) =>
      item.conversation.kind === "channel" &&
      !item.conversation.category_id &&
      !item.preferences.starred,
  );
  const row = (item: SidebarRow) => (
    <ConversationRow
      key={item.conversation.id}
      row={item}
      navigation={navigation}
      dialogs={dialogs}
      actions={actions}
      select={select}
      openThread={openThread}
    />
  );
  const followedRecords = [
    ...new Map(
      [...messages, ...threads.flatMap(threadMessages)]
        .filter(
          (item) =>
            item.recordId &&
            (channels.some((channel) => channel.id === item.conversation) ||
              directs.some((direct) => direct.id === item.conversation)),
        )
        .sort((a, b) => b.created - a.created)
        .map((item) => [item.recordId!, item] as const),
    ).keys(),
  ]
    .flatMap((id) => records.find((record) => record.id === id) ?? [])
    .filter((record) => record.title.toLowerCase().includes(typed))
    .slice(0, 4);
  const directRows = visible.filter(
    (item) => item.conversation.kind !== "channel" && !item.preferences.starred,
  );
  return (
    <aside
      id="comms-channels"
      aria-label="Conversations"
      className="bg-card shadow-card flex h-full min-h-0 w-full flex-col border-r"
    >
      <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
        <CommsMenu
          hasChannel={!!channel}
          {...menuAccess}
          onSelect={dialogs.openSetting}
        />
        {/* An empty list carries its own labelled Create channel action. */}
        {menuAccess.canCreate && !firstRun && (
          <Action
            aria-label="Create channel"
            size="icon"
            variant="ghost"
            className="max-sm:min-w-11"
            onPointerEnter={preloadChannelEditor}
            onFocus={preloadChannelEditor}
            onClick={(event) => createChannel(event.currentTarget)}
          >
            <Plus className="size-4" />
          </Action>
        )}
      </div>
      <div className="px-2 pt-2">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2"
          />
          <Input
            ref={findInputRef}
            aria-label="Search conversations"
            placeholder="Find"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              if (search !== "") {
                setSearch("");
                return;
              }
              onLeaveFind();
            }}
            className="pr-12 pl-8"
          />
          {shortcut && (
            <kbd
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 font-sans text-xs pointer-coarse:hidden"
            >
              {apple ? "⌘K" : "Ctrl K"}
            </kbd>
          )}
        </div>
      </div>
      <nav aria-label="OpenComms views" className="flex flex-col px-2 pt-1">
        {(
          [
            ["inbox", "Inbox", MessageSquare],
            ["threads", "Threads", MessagesSquare],
            ["activity", "Activity", Bell],
          ] as const
        ).map(([view, label, Icon]) => (
          <Button
            key={view}
            variant={navigation.view === view ? "secondary" : "ghost"}
            className="w-full justify-start gap-2 px-2 text-left"
            onClick={() => navigation.showView(view)}
            aria-current={navigation.view === view ? "page" : undefined}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            {label}
          </Button>
        ))}
      </nav>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 pb-4">
          {firstRun ? (
            <section
              aria-labelledby={startTitleId}
              className="flex flex-col gap-3 px-2 pt-2 pb-4"
            >
              <div className="flex flex-col gap-1">
                <h2
                  id={startTitleId}
                  data-slot="empty-title"
                  className="text-sm font-semibold"
                >
                  {guest ? "No conversations yet" : "No channels yet"}
                </h2>
                <p className="text-muted-foreground text-sm">{startGuidance}</p>
              </div>
              {menuAccess.canCreate ? (
                <Action
                  variant="default"
                  className="w-full"
                  onPointerEnter={preloadChannelEditor}
                  onFocus={preloadChannelEditor}
                  onClick={(event) => createChannel(event.currentTarget)}
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Create channel
                </Action>
              ) : (
                startsDirect && (
                  <Action className="w-full" onClick={openDirect}>
                    Start direct message
                  </Action>
                )
              )}
            </section>
          ) : (
            starred.length > 0 && (
              <section aria-label="Starred" className="mb-3">
                <h2 className="text-muted-foreground px-2 py-2 text-xs font-semibold">
                  Starred
                </h2>
                {starred.map(row)}
              </section>
            )
          )}
          {findsPeople ? (
            <Suspense fallback={null}>
              <PeopleMatches
                search={search}
                matches={visible}
                show="empty"
                placement="list"
              />
            </Suspense>
          ) : (
            typed &&
            !visible.length && (
              <p className="text-muted-foreground px-2 py-3 text-sm">
                No conversations match.
              </p>
            )
          )}
          {channelsHidden && (
            <p className="text-muted-foreground px-2 py-3 text-sm">
              Channels are hidden. Browse channels to show them.
            </p>
          )}
          {actions.categories.map(({ category, preferences }, index) => {
            const categoryView = categories.find(
              (item) => item.id === category.id,
            )!;
            const departmentIndex = catalog.departments.findIndex(
              (item) => item.id === category.department_id,
            );
            const department = catalog.departments[departmentIndex];
            const items = visible.filter(
              (item) =>
                item.conversation.kind === "channel" &&
                item.conversation.category_id === category.id &&
                !item.preferences.starred,
            );
            if (typed && !items.length) return null;
            const keepsEmpty =
              managedDepartmentIds === "all" ||
              (category.department_id !== null &&
                managedDepartmentIds.has(category.department_id)) ||
              menuAccess.canCreateCategory ||
              preferences.mute.kind !== "off";
            if (!items.length && !keepsEmpty) return null;
            // A typed filter opens the category for this view only.
            const collapsed = preferences.collapsed && !typed;
            const collapsedItems = collapsed
              ? items.filter(
                  (item) =>
                    item.conversation.id === navigation.selected || item.unread,
                )
              : [];
            return (
              <Collapsible
                key={category.id}
                className="mb-4"
                open={!collapsed}
                onOpenChange={(open) =>
                  !typed &&
                  void actions.categoryChange(category.id, { collapsed: !open })
                }
              >
                <RowEditMenu
                  label="Category settings"
                  actionsLabel={`Category actions: ${category.name}`}
                  onEdit={
                    menuAccess.canManageChannel
                      ? (opener) =>
                          dialogs.setEditor({
                            kind: "category",
                            value: categoryView,
                            opener,
                          })
                      : undefined
                  }
                  actions={[
                    {
                      label: preferences.collapsed
                        ? "Expand category"
                        : "Collapse category",
                      onSelect: () =>
                        void actions.categoryChange(category.id, {
                          collapsed: !preferences.collapsed,
                        }),
                    },
                    ...(preferences.mute.kind !== "off"
                      ? [
                          {
                            label: "Unmute category",
                            onSelect: () =>
                              void actions.categoryChange(category.id, {
                                mute: { kind: "off" },
                              }),
                          },
                        ]
                      : []),
                    ...(menuAccess.canCreate
                      ? [
                          {
                            label: "Create channel in category",
                            opensDialog: true,
                            onSelect: (opener: HTMLElement) =>
                              dialogs.setEditor({
                                kind: "channel" as const,
                                value: newChannel(categoryView),
                                opener,
                              }),
                          },
                        ]
                      : []),
                    ...(menuAccess.canManageChannel
                      ? [
                          {
                            label: "Move category up",
                            disabled: index === 0,
                            onSelect: () => void moveCategory(category.id, -1),
                          },
                          {
                            label: "Move category down",
                            disabled: index === actions.categories.length - 1,
                            onSelect: () => void moveCategory(category.id, 1),
                          },
                          {
                            label: "Apply template",
                            opensDialog: true,
                            onSelect: (opener: HTMLElement) =>
                              dialogs.setTools({ view: "templates", opener }),
                          },
                        ]
                      : []),
                  ]}
                  mute={{
                    label: "Mute category",
                    items: muteDurations.map((duration) => ({
                      label: `${duration.charAt(0).toUpperCase()}${duration.slice(1)}`,
                      onSelect: () =>
                        void actions.mute(category.id, duration, "category"),
                    })),
                  }}
                >
                  <CollapsibleTrigger
                    render={
                      <Button
                        variant="ghost"
                        className="h-auto min-h-11 w-full justify-start gap-1 py-2 pr-12 pl-1 text-left xl:pr-10"
                      />
                    }
                  >
                    <ChevronDown
                      className={cn(
                        "size-3 shrink-0",
                        collapsed && "-rotate-90",
                      )}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">
                        {category.name}
                        {muteActive(preferences.mute) ? " · Muted" : ""}
                      </span>
                      {department && (
                        <span className="text-muted-foreground flex items-center gap-2 truncate text-xs font-normal">
                          <DepartmentMark departmentIndex={departmentIndex} />
                          {department.name}
                        </span>
                      )}
                    </span>
                  </CollapsibleTrigger>
                </RowEditMenu>
                {collapsed ? (
                  collapsedItems.map(row)
                ) : (
                  <CollapsibleContent>{items.map(row)}</CollapsibleContent>
                )}
              </Collapsible>
            );
          })}
          {(!typed || uncategorized.length > 0) && (
            <section aria-label="Channels" className="mb-4">
              <div className="flex items-center justify-between">
                <h2 className="text-muted-foreground px-2 py-2 text-xs font-semibold">
                  Channels
                </h2>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        ref={channelsMenu}
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={
                          menuAccess.canCreate
                            ? "Browse or create a channel"
                            : "Browse channels"
                        }
                      />
                    }
                  >
                    <Plus aria-hidden="true" className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="slim-ui w-56">
                    <DropdownMenuItem
                      onClick={() => navigation.showView("browse")}
                    >
                      <Search aria-hidden="true" /> Browse channels
                    </DropdownMenuItem>
                    {menuAccess.canCreate && (
                      <DropdownMenuItem
                        onClick={() => {
                          const opener = channelsMenu.current;
                          if (opener) createChannel(opener);
                        }}
                      >
                        <Plus aria-hidden="true" /> New channel
                      </DropdownMenuItem>
                    )}
                    {menuAccess.canCreateCategory && (
                      <DropdownMenuItem
                        onClick={() => {
                          const opener = channelsMenu.current;
                          if (opener)
                            dialogs.setEditor({
                              opener,
                              kind: "category",
                              value: { id: "", name: "", departmentId: "" },
                            });
                        }}
                      >
                        <Plus aria-hidden="true" /> New category
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {uncategorized.map(row)}
            </section>
          )}
          {menuAccess.canCreateCategory && !firstRun && !typed && (
            <Action
              variant="ghost"
              className="text-muted-foreground w-full justify-start"
              onClick={(event) =>
                dialogs.setEditor({
                  opener: event.currentTarget,
                  kind: "category",
                  value: { id: "", name: "", departmentId: "" },
                })
              }
            >
              <Plus className="size-3" />
              Create category
            </Action>
          )}
          {followedRecords.length > 0 && (
            <section className="mt-5">
              <h2 className="text-muted-foreground px-2 text-xs font-semibold">
                Records you follow
              </h2>
              <ul
                aria-label="Records you follow"
                className="mt-1 flex flex-col"
              >
                {followedRecords.map((record) => {
                  const { module } = recordContext(record);
                  return (
                    <li key={record.id}>
                      <Button
                        type="button"
                        variant={
                          navigation.recordId === record.id
                            ? "secondary"
                            : "ghost"
                        }
                        className="w-full justify-start gap-2 px-2 py-0 text-left font-normal"
                        onClick={() => navigation.setRecordId(record.id)}
                      >
                        <Table
                          aria-hidden="true"
                          className="text-muted-foreground size-4 shrink-0"
                        />
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-sm font-semibold">
                            {record.title}
                          </span>
                          <span className="text-muted-foreground truncate text-xs">
                            {[module, record.status]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {/* A guest cannot start one (D3); others may still add them to one. */}
          {(typed ? !!directRows.length : startsDirect || hasDirect) && (
            <>
              <div className="mt-5 flex min-h-11 items-center justify-between px-2">
                <h2 className="text-muted-foreground text-xs font-semibold">
                  Direct messages
                </h2>
                {startsDirect && (
                  <Action
                    size="icon"
                    variant="ghost"
                    className="max-sm:min-w-11"
                    aria-label="Start direct message"
                    onClick={openDirect}
                  >
                    <Plus className="size-4" />
                  </Action>
                )}
              </div>
              {directRows.map(row)}
            </>
          )}
          {findsPeople && (
            <Suspense fallback={null}>
              <PeopleMatches
                search={search}
                matches={visible}
                show="people"
                placement="list"
                onOpen={select}
              />
            </Suspense>
          )}
          {trimmed && (
            <div className="mt-4">
              <Button
                type="button"
                variant="ghost"
                className="w-full justify-start gap-2 px-2 text-left"
                onClick={() =>
                  dialogs.openSearch(trimmed, findInputRef.current)
                }
              >
                <Search
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span className="truncate">
                  Search messages for “{trimmed}”
                </span>
              </Button>
            </div>
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
