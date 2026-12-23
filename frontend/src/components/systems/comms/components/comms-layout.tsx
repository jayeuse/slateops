"use client";
import { Activity, type CSSProperties, type ReactNode } from "react";
import {
  ArrowLeft,
  ChevronDown,
  MessageSquare,
  Pin,
  Search,
  Users,
  X,
} from "lucide-react";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert } from "@/components/ui/alert";
import { Action } from "../../shared/components/ui";
import {
  CommsComposerFrame,
  CommsConversationListSkeleton,
  CommsMembersSkeleton,
  CommsTimelineSkeleton,
} from "./comms-skeletons";
import { SkeletonBadge } from "@/components/ui/skeleton-parts";
import { ProfilePopoverProvider } from "./floating";
import { ConnectionBanner } from "./connection-banner";
import { cn } from "@/lib/utils";
import type { useCommsPanelLayout } from "../state/use-comms-panel-layout";
import type { useCommsWorkspace } from "../state/use-comms-workspace";
import type { NavigationState } from "../state/use-comms-navigation";
import type { CommsPreferences } from "../domain/configuration";
import { ErrorReference } from "@/components/ui/error-reference";

export function CommsSkeleton({
  channelWidth = 240,
  memberWidth = 240,
  conversationFirst = false,
  members = true,
}: {
  channelWidth?: number;
  memberWidth?: number;
  conversationFirst?: boolean;
  members?: boolean;
}) {
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1"
      style={
        {
          "--comms-channel-width": `${channelWidth}px`,
          "--comms-member-width": `${memberWidth}px`,
        } as CSSProperties
      }
    >
      <div
        className={cn(
          "bg-card shadow-card min-h-0 w-full shrink-0 flex-col border-r md:flex md:w-(--comms-channel-width)",
          conversationFirst ? "hidden" : "flex",
        )}
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
          <Button type="button" variant="ghost" disabled className="gap-1 px-2">
            OpenComms
            <ChevronDown aria-hidden="true" className="size-4" />
          </Button>
        </div>
        <div className="border-b px-2 py-2">
          <Button
            type="button"
            variant="ghost"
            disabled
            className="h-11 w-full justify-start gap-2 px-2 xl:h-8"
          >
            <Search aria-hidden="true" className="size-4" />
            <span className="min-w-0 truncate">Switch conversation</span>
          </Button>
        </div>
        <nav
          aria-label="OpenComms views"
          className="grid grid-cols-2 gap-1 px-2 pt-2"
        >
          {(["Inbox", "Activity", "Threads", "Browse channels"] as const).map(
            (label) => (
              <Button
                key={label}
                type="button"
                variant="ghost"
                disabled
                className="h-11 justify-start px-2 text-left text-xs leading-tight xl:h-8"
              >
                {label}
              </Button>
            ),
          )}
        </nav>
        <div className="p-3">
          <Input
            disabled
            aria-label="Search conversations"
            placeholder="Find a conversation…"
          />
        </div>
        <CommsConversationListSkeleton seed={1} className="min-h-0 flex-1" />
      </div>
      <div className="bg-border hidden w-px shrink-0 md:block" />
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col",
          conversationFirst ? "flex" : "hidden md:flex",
        )}
      >
        <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
          <Action
            type="button"
            className="md:hidden"
            size="icon"
            variant="ghost"
            aria-label="Conversations"
            disabled
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
          </Action>
          <Skeleton className="size-5 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Skeleton className="h-4 w-40 max-w-full" />
            <Skeleton className="hidden h-3 w-56 max-w-full lg:block" />
          </div>
          <Action
            type="button"
            variant="ghost"
            className="sm:hidden"
            aria-label="Details"
            disabled
          >
            Details
          </Action>
          <span className="hidden shrink-0 sm:inline-flex">
            <SkeletonBadge width={96} />
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled
            aria-label="Threads"
          >
            <MessageSquare aria-hidden="true" className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled
            aria-label="Pinned messages"
          >
            <Pin aria-hidden="true" className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled
            aria-label="Members"
          >
            <Users aria-hidden="true" className="size-4" />
          </Button>
          <div className="order-last w-full sm:w-40 lg:w-48">
            <Input
              disabled
              aria-label="Search messages"
              placeholder="Search messages"
              className="h-9 max-sm:min-h-11"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden px-2 py-4 sm:px-4">
          <CommsTimelineSkeleton rows={6} seed={7} />
        </div>
        <div className="shrink-0 border-t p-3">
          <CommsComposerFrame />
        </div>
      </div>
      {members && (
        <>
          <div className="bg-border hidden w-px shrink-0 xl:block" />
          <div className="bg-card shadow-card hidden min-h-0 shrink-0 flex-col gap-4 border-l p-4 xl:flex xl:w-(--comms-member-width)">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Members</h3>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled
                aria-label="Close members"
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>
            <Input
              disabled
              aria-label="Search members"
              placeholder="Find a member"
            />
            <CommsMembersSkeleton rows={5} seed={3} />
          </div>
        </>
      )}
    </div>
  );
}

type Props = {
  resource: ReturnType<typeof useCommsWorkspace>["commsResource"];
  layout: ReturnType<typeof useCommsPanelLayout>;
  navigation: NavigationState;
  patchPreferences: (patch: Partial<CommsPreferences>) => Promise<void>;
  list: ReactNode;
  conversation: ReactNode;
  tool?: ReactNode;
  right: ReactNode;
  dialogs: ReactNode;
  rightKind: "thread" | "record" | "members";
  dialogOpen: boolean;
};
export function CommsLayout({
  resource,
  layout,
  navigation,
  patchPreferences,
  list,
  conversation,
  tool,
  right,
  dialogs,
  rightKind,
  dialogOpen,
}: Props) {
  const {
    container,
    channelsPanel,
    rightPanel,
    desktop,
    wide,
    rightOpen,
    minimumChatWidth,
    channelMaximum,
    channelWidth,
    memberMaximum,
    memberWidth,
    threadMaximum,
    threadWidth,
  } = layout;
  const detail = rightKind !== "members";
  if (resource.status === "error" && !resource.hydrated)
    return (
      <section
        aria-label="OpenComms"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <Alert role="alert" variant="destructive">
          {resource.error}
        </Alert>
        <Action type="button" variant="outline" onClick={resource.reload}>
          Try again
        </Action>
        <ErrorReference id={resource.reference} />
      </section>
    );
  return (
    <ProfilePopoverProvider>
      <div
        ref={container}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden [&_button]:min-h-6 [&_button]:min-w-6 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      >
        <ConnectionBanner />
        {resource.data && resource.error && !resource.refreshing && (
          // A failed refresh is a request failure: the danger band, spoken as
          // an alert. It sits in the flow above the panes, so its reference
          // makes the panes shorter and covers nothing (D4 item 13).
          <div className="border-danger-rule bg-danger-tint text-foreground flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b px-4 text-xs">
            <p role="alert" className="flex-1">
              {`Showing the last saved conversations. ${resource.error}`}
            </p>
            <Action
              type="button"
              variant="ghost"
              size="sm"
              onClick={resource.reload}
            >
              Try again
            </Action>
            <ErrorReference
              id={resource.reference}
              className="mt-0 basis-full pb-2"
            />
          </div>
        )}
        <LoadingRegion
          loading={resource.status === "loading" && !resource.hydrated}
          label="Loading conversations"
          skeleton={
            <CommsSkeleton
              channelWidth={channelWidth}
              memberWidth={memberWidth}
              conversationFirst={navigation.mobileConversation}
              members={navigation.membersVisible}
            />
          }
          className="flex min-h-0 min-w-0 flex-1 *:flex *:min-h-0 *:min-w-0 *:flex-1"
        >
          {resource.hydrated && !resource.data && (
            <div className="bg-background absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 p-6">
              {resource.status === "error" ? (
                <>
                  <Alert role="alert" variant="destructive">
                    {resource.error}
                  </Alert>
                  <Action onClick={resource.reload}>Try again</Action>
                  <ErrorReference id={resource.reference} />
                </>
              ) : (
                <p role="status">Verifying conversation access…</p>
              )}
            </div>
          )}
          <Activity mode={resource.data ? "visible" : "hidden"}>
            {resource.refreshing && (
              // One line over the 44px connection strip while it refreshes.
              <p
                role="status"
                className="bg-background text-muted-foreground absolute inset-x-0 top-0 z-20 flex min-h-11 items-center border-b px-4 text-xs"
              >
                Refreshing conversations…
              </p>
            )}
            {dialogs}
            <ResizablePanelGroup
              orientation="horizontal"
              onLayoutChanged={(_, meta) => {
                if (!meta.isUserInteraction) return;
                const channelPixels = channelsPanel.current?.getSize().inPixels;
                const rightPixels = rightPanel.current?.getSize().inPixels;
                patchPreferences({
                  ...(desktop && channelPixels
                    ? { channelWidth: Math.round(channelPixels) }
                    : {}),
                  ...(rightOpen && rightPixels
                    ? rightKind === "thread"
                      ? { threadWidth: Math.round(rightPixels) }
                      : { memberWidth: Math.round(rightPixels) }
                    : {}),
                });
              }}
            >
              {(desktop || !navigation.mobileConversation) && (
                <ResizablePanel
                  id="channels"
                  panelRef={channelsPanel}
                  defaultSize={desktop ? channelWidth : "100%"}
                  minSize={desktop ? 200 : 0}
                  maxSize={desktop ? channelMaximum : "100%"}
                  groupResizeBehavior={
                    desktop ? "preserve-pixel-size" : "preserve-relative-size"
                  }
                >
                  {list}
                </ResizablePanel>
              )}
              {desktop && <ResizableHandle aria-label="Resize channels" />}
              {(desktop || navigation.mobileConversation) && (
                <ResizablePanel
                  id="conversation"
                  minSize={desktop ? minimumChatWidth : 0}
                >
                  <Activity mode={tool ? "hidden" : "visible"}>
                    {conversation}
                  </Activity>
                  {tool}
                </ResizablePanel>
              )}
              {rightOpen && (
                <>
                  <ResizableHandle
                    aria-label={`Resize ${rightKind}`}
                    onKeyDownCapture={(event) => {
                      if (event.key !== "Home" && event.key !== "End") return;
                      event.preventDefault();
                      event.stopPropagation();
                      const width =
                        event.key === "Home"
                          ? detail
                            ? 320
                            : 200
                          : detail
                            ? threadMaximum
                            : memberMaximum;
                      rightPanel.current?.resize(width);
                      patchPreferences(
                        detail
                          ? { threadWidth: width }
                          : { memberWidth: width },
                      );
                    }}
                  />
                  <ResizablePanel
                    key={rightKind}
                    id={rightKind}
                    panelRef={rightPanel}
                    defaultSize={detail ? threadWidth : memberWidth}
                    minSize={detail ? 320 : 200}
                    maxSize={detail ? threadMaximum : memberMaximum}
                    groupResizeBehavior="preserve-pixel-size"
                  >
                    <aside
                      id="comms-members"
                      aria-label={
                        rightKind === "thread"
                          ? "Thread panel"
                          : rightKind === "record"
                            ? "Record"
                            : "Channel members"
                      }
                      className="bg-card shadow-card h-full min-h-0 overflow-hidden border-l"
                    >
                      {right}
                    </aside>
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
            <div className="xl:hidden">
              {!wide && !dialogOpen && (navigation.memberOpen || detail) && (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open && rightKind === "thread")
                      navigation.setThreadId("");
                    else if (!open)
                      navigation.update({
                        conversation: navigation.selected,
                        panel: "none",
                        thread: null,
                        message: null,
                      });
                  }}
                >
                  <DialogContent
                    finalFocus={rightKind === "thread" ? false : undefined}
                    className={
                      detail
                        ? "h-[calc(100dvh-24px)] max-h-[calc(100dvh-24px)] max-w-lg overflow-hidden p-0 [&_button]:min-h-6 [&_button]:min-w-6 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
                        : "h-[85dvh] max-w-md [&_button]:min-h-6 [&_button]:min-w-6 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
                    }
                  >
                    <DialogTitle className="sr-only">
                      {rightKind === "thread"
                        ? "Thread"
                        : rightKind === "record"
                          ? "Record"
                          : "Members"}
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                      {rightKind === "thread"
                        ? "Replies to this message"
                        : rightKind === "record"
                          ? "A linked record and where it is mentioned"
                          : "People with access to this conversation"}
                    </DialogDescription>
                    {right}
                  </DialogContent>
                </Dialog>
              )}
            </div>
          </Activity>
        </LoadingRegion>
      </div>
    </ProfilePopoverProvider>
  );
}
