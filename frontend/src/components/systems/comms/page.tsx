"use client";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useUserPreferences } from "@/components/theme-provider";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { commsShortcutAction, isSearchWorkspaceKey } from "@/lib/shortcuts";
import {
  useWorkspaceNavigationGuard,
  type WorkspaceNavigationGuard,
} from "@/components/workspace-navigation-guard";
import {
  AdminTools,
  mainToolViews,
  type ToolView,
} from "./components/admin-tools";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import {
  useCommsWorkspace,
  CommsWorkspaceProvider,
  useCommsWorkspaceView,
} from "./state/use-comms-workspace";
import { useCommsCommands } from "./state/runtime";
import { useCommsConversation } from "./state/use-comms-conversation";
import { useCommsClient } from "./state/client-context";
import { useCommsPanelLayout } from "./state/use-comms-panel-layout";
import { useCommsPreferences } from "./state/use-comms-preferences";
import {
  createCommsNavigationActions,
  useCommsNavigationState,
} from "./state/use-comms-navigation";
import { createCommsConversationOperations } from "./state/use-comms-conversation-operations";
import { reportCommsError } from "./state/comms-feedback";
import { threadMessages } from "./domain/view-model";
import { CommsLayout, CommsSkeleton } from "./components/comms-layout";
import { ConversationList } from "./components/conversation-list";
import { ConversationHeader } from "./components/conversation-header";
import { ConversationView } from "./components/conversation-view";
import { CommsDialogs, useCommsDialogs } from "./components/comms-dialogs";
const RightPane = dynamic(() =>
  import("./components/right-pane").then((module) => module.RightPane),
);
const CommsDestinations = dynamic(() =>
  import("./components/comms-destinations").then(
    (module) => module.CommsDestinations,
  ),
);
const CommsSearch = dynamic(() => import("./components/comms-search"), {
  ssr: false,
});

/** Focus a target once it exists and is laid out, stopping on cancel or focus move. */
function focusWhenReady(
  resolve: () => HTMLElement | null,
  select = false,
): () => void {
  const start = document.activeElement;
  const deadline = performance.now() + 10_000;
  let frame = 0;
  let stopped = false;
  const cancel = () => {
    stopped = true;
    cancelAnimationFrame(frame);
  };
  const step = () => {
    if (stopped) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== start) {
      if (active === resolve()) return;
      stopped = true;
      return;
    }
    const target = resolve();
    if (target && target.getClientRects().length) {
      target.focus();
      if (select && target instanceof HTMLInputElement) target.select();
      if (document.activeElement === target) {
        stopped = true;
        return;
      }
    }
    if (performance.now() < deadline) frame = requestAnimationFrame(step);
    else stopped = true;
  };
  step();
  return cancel;
}

function CommsScreen({
  resource,
}: {
  resource: ReturnType<typeof useCommsWorkspace>["commsResource"];
}) {
  // Start shared display metadata with the frame, not after history arrives.
  useWorkspaceDisplayRegion();
  const { channels, messages, threads, threadsLoading } =
    useCommsWorkspaceView();
  const allMessages = [...messages, ...threads.flatMap(threadMessages)];
  const navigation = useCommsNavigationState(
    channels[0]?.id,
    allMessages,
    threads,
  );
  const conversation = useCommsConversation(navigation.selected);
  const { preferences, canView, canParticipate } = conversation;
  const { keyboardShortcuts, disabled: shortcutsDisabled } =
    useUserPreferences();
  const dialogs = useCommsDialogs(navigation);
  const patchPreferences = useCommsPreferences(preferences);
  const { run, isPending } = useCommsCommands();
  const toolGuard = useRef<WorkspaceNavigationGuard | null>(null);
  const findInput = useRef<HTMLInputElement | null>(null);
  const findReturn = useRef<HTMLElement | null>(null);
  const findFocusCancel = useRef<(() => void) | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchReturn = useRef<HTMLElement | null>(null);
  const searchButton = useRef<HTMLButtonElement | null>(null);
  const conversationMenu = useRef<HTMLButtonElement | null>(null);
  const {
    client: searchClient,
    scope: searchScope,
    error: searchError,
  } = useCommsClient();
  const searchAvailable =
    !!searchClient &&
    !!searchScope &&
    !searchScope.signal.aborted &&
    !searchError;
  const [searchQueryState, setSearchQueryState] = useState<{
    owner: typeof searchClient;
    query: string;
  } | null>(null);
  const searchQuery =
    searchQueryState?.owner === searchClient ? searchQueryState.query : "";
  const setSearchQuery = (value: string) => {
    if (searchClient)
      setSearchQueryState({ owner: searchClient, query: value });
  };
  const [searchMountedFor, setSearchMountedFor] = useState<
    typeof searchClient | null
  >(null);
  const previousSearchClient = useRef(searchClient);
  useEffect(() => {
    if (previousSearchClient.current === searchClient) return;
    previousSearchClient.current = searchClient;
    setSearchOpen(false);
    searchReturn.current = null;
  }, [searchClient]);
  useEffect(() => {
    if (searchOpen && searchAvailable && searchClient)
      setSearchMountedFor(searchClient);
  }, [searchOpen, searchAvailable, searchClient]);
  const searchMounted =
    searchAvailable && (searchOpen || searchMountedFor === searchClient);
  const openSearch = (returnTo: HTMLElement | null) => {
    searchReturn.current = returnTo;
    setSearchOpen(true);
  };
  const searchReturnFocus = () => {
    const previous = searchReturn.current;
    searchReturn.current = null;
    if (
      previous &&
      previous !== document.body &&
      previous.isConnected &&
      previous.getClientRects().length
    )
      return previous;
    if (window.matchMedia("(min-width: 640px)").matches) {
      if (searchButton.current?.getClientRects().length)
        return searchButton.current;
    } else if (conversationMenu.current?.getClientRects().length) {
      return conversationMenu.current;
    }
    if (searchButton.current?.getClientRects().length)
      return searchButton.current;
    if (findInput.current?.getClientRects().length) return findInput.current;
    return false;
  };
  const runFindFocus = (resolve: () => HTMLElement | null, select = false) => {
    findFocusCancel.current?.();
    findFocusCancel.current = focusWhenReady(resolve, select);
  };
  // On a phone the list closes on a pick, so focus moves to the back button.
  const focusOpened = () => {
    const active = document.activeElement;
    if (
      window.innerWidth < 768 &&
      (!active || active === document.body || active.closest("aside"))
    )
      runFindFocus(() =>
        document.querySelector<HTMLElement>(
          '[data-comms-back], button[aria-label="Conversations"]',
        ),
      );
  };
  useEffect(
    () => () => {
      findFocusCancel.current?.();
      findFocusCancel.current = null;
    },
    [],
  );
  const queryString = navigation.query.toString();
  const lastQuery = useRef(queryString);
  useEffect(() => {
    if (lastQuery.current === queryString) return;
    lastQuery.current = queryString;
    setFindOpen(false);
    findReturn.current = null;
    findFocusCancel.current?.();
    findFocusCancel.current = null;
    if (navigation.mobileConversation) focusOpened();
  }, [queryString, navigation.mobileConversation]);
  const registerGuard = useCallback(
    (guard: WorkspaceNavigationGuard | null) => {
      toolGuard.current = guard;
    },
    [],
  );
  const tool = navigation.query.get("tool") as ToolView;
  const mainTool = mainToolViews.includes(tool);
  const guardWorkspaceNavigation = useCallback<WorkspaceNavigationGuard>(
    (href, resume) => {
      if (!isPending()) return toolGuard.current?.(href, resume) ?? true;
      reportCommsError(
        "Finish the current OpenComms change before leaving this page.",
      );
      return false;
    },
    [isPending],
  );
  useWorkspaceNavigationGuard(guardWorkspaceNavigation);
  const currentThread = canView
    ? threads.find(
        (item) =>
          item.id === navigation.threadId &&
          item.conversation === navigation.selected,
      )
    : undefined;
  // A thread link opens its panel while the thread lists are still read.
  const threadLoading =
    canView &&
    !!navigation.threadId &&
    !!navigation.selected &&
    !currentThread &&
    threadsLoading;
  const openRecord = !currentThread && !threadLoading && !!navigation.recordId;
  const layout = useCommsPanelLayout({
    preferences,
    hasThread: !mainTool && (!!currentThread || threadLoading || !!openRecord),
    membersVisible: !mainTool && !navigation.view && navigation.membersVisible,
  });
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const actions = createCommsNavigationActions({
    state: navigation,
    preferences,
    clockNow,
    allMessages,
    threads,
    canParticipate,
    patchPreferences,
  });
  const operations = createCommsConversationOperations({
    run,
    thread: currentThread,
    select: actions.select,
    setDirectError: dialogs.setDirectError,
    setNotice: reportCommsError,
    setDmOpen: dialogs.setDmOpen,
    setThreadId: navigation.setThreadId,
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (
        keyboardShortcuts !== true ||
        shortcutsDisabled ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      )
        return;
      // A shortcut that the person chose wins over Find.
      const action = commsShortcutAction(event, preferences.shortcuts);
      if (!action && isSearchWorkspaceKey(event)) {
        event.preventDefault();
        if (document.activeElement !== findInput.current) {
          const active = document.activeElement;
          findReturn.current = active instanceof HTMLElement ? active : null;
        }
        setFindOpen(true);
        runFindFocus(() => findInput.current, true);
        return;
      }
      if (action === "search") {
        event.preventDefault();
        const active = document.activeElement;
        openSearch(
          active instanceof HTMLElement && active !== document.body
            ? active
            : null,
        );
      }
      if (action === "newMessage") {
        event.preventDefault();
        document
          .getElementById(
            `composer-${currentThread?.id ?? navigation.selected}`,
          )
          ?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    preferences.shortcuts,
    currentThread?.id,
    navigation,
    keyboardShortcuts,
    shortcutsDisabled,
  ]);
  const leaveFind = () => {
    setFindOpen(false);
    const element = findReturn.current;
    if (!element) return;
    findReturn.current = null;
    if (element === document.body) {
      findFocusCancel.current?.();
      findFocusCancel.current = null;
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return;
    }
    runFindFocus(() => {
      if (element.isConnected && element.getClientRects().length)
        return element;
      if (element.id) {
        const same = document.getElementById(element.id);
        if (same && same.getClientRects().length) return same;
      }
      return null;
    });
  };
  const choose = (id: string) => {
    setFindOpen(false);
    findReturn.current = null;
    findFocusCancel.current?.();
    findFocusCancel.current = null;
    focusOpened();
    actions.select(id);
  };
  return (
    <>
      <CommsLayout
        resource={resource}
        layout={layout}
        navigation={navigation}
        patchPreferences={patchPreferences}
        findOpen={findOpen}
        tool={
          mainTool ? (
            <AdminTools
              key={tool}
              view={tool}
              embedded={{ registerGuard }}
              opener={dialogs.toolOpener}
              channelId={navigation.selected || undefined}
              messageId={navigation.messageId || undefined}
              onClose={navigation.closeTool}
            />
          ) : undefined
        }
        rightKind={
          currentThread || threadLoading
            ? "thread"
            : openRecord
              ? "record"
              : "members"
        }
        dialogOpen={
          !!navigation.query.get("tool") ||
          !!dialogs.settings ||
          !!dialogs.editor
        }
        list={
          <ConversationList
            conversation={conversation}
            navigation={navigation}
            dialogs={dialogs}
            select={choose}
            openThread={actions.openThread}
            findInputRef={findInput}
            onLeaveFind={leaveFind}
          />
        }
        conversation={
          navigation.view ? (
            <CommsDestinations
              navigation={navigation}
              select={choose}
              openThread={actions.openThread}
            />
          ) : !navigation.selected &&
            !navigation.messageId &&
            !navigation.threadId ? (
            <Empty
              role="region"
              aria-label="No conversation open"
              className="bg-card shadow-card h-full rounded-none"
            >
              <h2 className="text-sm font-semibold">No conversation open</h2>
              <EmptyDescription>
                Conversations you open appear here.
              </EmptyDescription>
            </Empty>
          ) : (
            <ConversationView
              conversation={conversation}
              navigation={navigation}
              dialogs={dialogs}
              header={
                <ConversationHeader
                  conversation={conversation}
                  navigation={navigation}
                  dialogs={dialogs}
                  wide={layout.wide}
                  jumpToMessage={actions.jumpToMessage}
                  searchOpen={searchOpen}
                  onSearchOpenChange={(open) => {
                    if (open) openSearch(null);
                    else setSearchOpen(false);
                  }}
                  searchButtonRef={searchButton}
                  conversationMenuRef={conversationMenu}
                />
              }
              startThread={operations.startThread}
              startDirect={operations.startDirect}
              jumpToMessage={actions.jumpToMessage}
              beginReply={actions.beginReply}
              scrollToLatest={actions.scrollToLatest}
              hydrated={resource.hydrated}
              desktop={layout.desktop}
            />
          )
        }
        right={
          <RightPane
            navigation={navigation}
            conversation={conversation}
            dialogs={dialogs}
            currentThread={currentThread}
            threadLoading={threadLoading}
            operations={operations}
            jumpToMessage={actions.jumpToMessage}
            wide={layout.wide}
          />
        }
        dialogs={
          <CommsDialogs
            state={dialogs}
            navigation={navigation}
            select={choose}
            fallbackOpener={layout.container}
          />
        }
      />
      {searchMounted && (
        <CommsSearch
          open={searchOpen}
          onOpenChange={setSearchOpen}
          query={searchQuery}
          onQueryChange={setSearchQuery}
          returnFocus={searchReturnFocus}
          navigation={navigation}
        />
      )}
    </>
  );
}
function CommsWorkspace() {
  const { commsResource, workspace } = useCommsWorkspace();
  return (
    <CommsWorkspaceProvider value={workspace}>
      <CommsScreen resource={commsResource} />
    </CommsWorkspaceProvider>
  );
}
export default function Comms() {
  return (
    <Suspense fallback={<CommsSkeleton />}>
      <CommsWorkspace />
    </Suspense>
  );
}
