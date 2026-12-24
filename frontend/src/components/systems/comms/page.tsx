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

/** Focus a target once it exists and is laid out, up to 10 seconds. */
function focusWhenReady(
  resolve: () => HTMLElement | null,
  select = false,
): void {
  const deadline = performance.now() + 10_000;
  const step = () => {
    const target = resolve();
    if (target && target.getClientRects().length) {
      target.focus();
      if (select && target instanceof HTMLInputElement) target.select();
      if (document.activeElement === target) return;
    }
    if (performance.now() < deadline) requestAnimationFrame(step);
  };
  step();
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
  const findReturn = useRef<{
    element: HTMLElement | null;
    phone: Record<
      "conversation" | "view" | "thread" | "message" | "panel" | "tool",
      string | null
    > | null;
  } | null>(null);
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
        document.querySelector('[role="dialog"]')
      )
        return;
      if (isSearchWorkspaceKey(event)) {
        event.preventDefault();
        if (document.activeElement !== findInput.current) {
          const active = document.activeElement;
          findReturn.current = {
            element: active instanceof HTMLElement ? active : null,
            phone: null,
          };
          if (window.innerWidth < 768 && navigation.mobileConversation) {
            findReturn.current.phone = {
              conversation: navigation.query.get("conversation"),
              view: navigation.query.get("view"),
              thread: navigation.query.get("thread"),
              message: navigation.query.get("message"),
              panel: navigation.query.get("panel"),
              tool: navigation.query.get("tool"),
            };
            navigation.setMobileConversation(false);
          }
        }
        focusWhenReady(() => findInput.current, true);
        return;
      }
      const action = commsShortcutAction(event, preferences.shortcuts);
      if (action === "search") {
        event.preventDefault();
        const input = document.querySelector<HTMLInputElement>(
          '[aria-label="Search messages"]',
        );
        if (input && !input.getClientRects().length)
          document
            .querySelector<HTMLButtonElement>('[aria-controls="comms-details"]')
            ?.click();
        requestAnimationFrame(() => input?.focus());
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
    const saved = findReturn.current;
    findReturn.current = null;
    if (!saved) return;
    const hasTarget = [
      "conversation",
      "view",
      "thread",
      "message",
      "panel",
      "tool",
    ].some((key) => navigation.query.get(key));
    if (saved.phone && !hasTarget) navigation.update(saved.phone);
    const element = saved.element;
    if (!element || element === document.body) {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return;
    }
    focusWhenReady(() => {
      if (element.isConnected && element.getClientRects().length)
        return element;
      if (element.id) {
        const same = document.getElementById(element.id);
        if (same && same.getClientRects().length) return same;
      }
      return null;
    });
  };
  return (
    <CommsLayout
      resource={resource}
      layout={layout}
      navigation={navigation}
      patchPreferences={patchPreferences}
      tool={
        mainTool ? (
          <AdminTools
            key={tool}
            view={tool}
            embedded={{ registerGuard }}
            opener={dialogs.toolOpener}
            channelId={navigation.selected || undefined}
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
        !!navigation.query.get("tool") || !!dialogs.settings || !!dialogs.editor
      }
      list={
        <ConversationList
          conversation={conversation}
          navigation={navigation}
          dialogs={dialogs}
          select={actions.select}
          openThread={actions.openThread}
          findInputRef={findInput}
          onLeaveFind={leaveFind}
        />
      }
      conversation={
        navigation.view ? (
          <CommsDestinations
            navigation={navigation}
            select={actions.select}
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
          select={actions.select}
          fallbackOpener={layout.container}
        />
      }
    />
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
