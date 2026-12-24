"use client";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import dynamic from "next/dynamic";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  ConfirmActionDialog,
  type ConfirmActionRequest,
} from "./confirm-action-dialog";
import { SkeletonInput } from "@/components/ui/skeleton-parts";
import type { ChannelDialog as ChannelEditor } from "./channel-dialog";
import type { CommsSettingsDialog as SettingsEditor } from "./settings-dialog";
import {
  AdminTools,
  mainToolViews,
  toolViews,
  type ToolView,
} from "./admin-tools";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import type { NavigationState } from "../state/use-comms-navigation";
import { newChannel, type Channel, type Category } from "../domain/view-model";
import type { OpenWorkspaceSetting } from "./comms-menu";

const CommsSearch = dynamic(() => import("./comms-search"), { ssr: false });

// Each lazy dialog has its own Suspense boundary below. Without one, the first
// open suspends the whole Comms page into its skeleton until the code arrives.
const loadChannelEditor = () => import("./channel-dialog");
const ChannelDialog = lazy(() =>
  loadChannelEditor().then((module) => ({ default: module.ChannelDialog })),
);
const DirectDialog = lazy(() =>
  import("./direct-dialog").then((module) => ({
    default: module.DirectDialog,
  })),
);
const CommsSettingsDialog = lazy(() =>
  import("./settings-dialog").then((module) => ({
    default: module.CommsSettingsDialog,
  })),
);
/** Starts loading the channel editor before the first click needs it. */
export function preloadChannelEditor() {
  // A failed preload is retried when the editor itself renders.
  void loadChannelEditor().catch(() => undefined);
}

/** The dialog frame shown at once while a dialog's code loads: the real title
 *  plus the editor's static labels with real disabled field shells. Labels
 *  stay honest because the editor kind is known before its chunk arrives. */
function DialogLoading({
  title,
  status,
  opener,
  onClose,
  className,
  editor,
}: {
  title: string;
  status: string;
  opener?: HTMLElement | null;
  onClose: () => void;
  className?: string;
  editor?: "channel" | "category";
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        aria-busy="true"
        finalFocus={() => opener ?? false}
        className={cn("slim-ui", className)}
      >
        <DialogTitle className="border-b px-5 py-4 sm:px-6">
          {title}
        </DialogTitle>
        <span role="status" className="sr-only">
          {status}
        </span>
        <div className="flex min-w-0 flex-col gap-4 p-5 sm:p-6">
          {editor ? (
            <>
              <div className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">
                  {editor === "channel" ? "Channel name" : "Category name"}
                </span>
                <SkeletonInput width="55%" />
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">Department</span>
                <SkeletonInput width="40%" />
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">Category</span>
                <SkeletonInput width="45%" />
              </div>
              {editor === "channel" && (
                <div className="flex min-w-0 flex-col gap-2">
                  <span className="text-sm font-medium">Channel topic</span>
                  <SkeletonInput width="70%" />
                </div>
              )}
            </>
          ) : (
            <>
              <SkeletonInput width="50%" />
              <SkeletonInput width="65%" />
              <SkeletonInput width="45%" />
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
const largeDialog =
  "flex h-[min(640px,90dvh)] max-h-[90dvh] max-w-[860px] flex-col p-0";
const createDialog = "flex max-h-[90dvh] max-w-[560px] flex-col p-0";
const scopeTitles = {
  workspace: "Workspace settings",
  category: "Category settings",
  channel: "Channel settings",
};
type Editor = (
  { kind: "channel"; value: Channel } | { kind: "category"; value: Category }
) & { opener: HTMLElement };
type Settings = Pick<
  ComponentProps<typeof SettingsEditor>,
  "scope" | "opener" | "initialSubject" | "initialTab"
>;
type Tools = {
  view: ToolView;
  opener: HTMLElement;
  channelId?: string;
  threadId?: string;
  messageId?: string;
};

export function useCommsDialogs(navigation: NavigationState) {
  const { channels, categories } = useCommsWorkspaceView();
  const channel = channels.find((item) => item.id === navigation.selected);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [confirm, setConfirm] = useState<ConfirmActionRequest | null>(null);
  const [dmOpen, setDmOpen] = useState(false);
  const [directError, setDirectError] = useState("");
  const [toolOpener, setToolOpener] = useState<HTMLElement | null>(null);
  const [search, setSearch] = useState<{
    id: number;
    query: string;
    opener: HTMLElement | null;
    open: boolean;
  } | null>(null);
  const searchKey = useRef(0);
  const openSearch = (query: string, opener: HTMLElement | null) => {
    searchKey.current += 1;
    setSearch({ id: searchKey.current, query, opener, open: true });
  };
  const setSearchOpen = (open: boolean) =>
    setSearch((current) => (current ? { ...current, open } : current));
  const setSearchQuery = (query: string) =>
    setSearch((current) =>
      current ? { ...current, query, open: true } : current,
    );
  const setTools = (tool: Tools) => {
    setToolOpener(tool.opener);
    navigation.update({
      tool: tool.view,
      // A main tool opened from the menu must not pick up a linked message.
      ...(tool.messageId || mainToolViews.includes(tool.view)
        ? { message: tool.messageId ?? null }
        : {}),
      ...(tool.threadId ? { thread: tool.threadId } : {}),
    });
  };
  const openSetting: OpenWorkspaceSetting = (setting, opener) => {
    if (setting === "browse") {
      navigation.showView("browse");
      return;
    }
    if (setting === "personal" || setting === "workspace") {
      setSettings({
        scope:
          setting === "personal"
            ? "personal"
            : { kind: "workspace", id: "workspace" },
        opener,
      });
    } else if (toolViews.includes(setting as ToolView)) {
      setTools({ view: setting as ToolView, opener, channelId: channel?.id });
    } else {
      const category = categories.find(
        (item) => item.id === channel?.categoryId,
      );
      if (setting === "create-channel")
        setEditor({
          kind: "channel",
          value: newChannel(category),
          opener,
        });
      else if (setting === "edit-channel" && channel)
        setEditor({ kind: "channel", value: channel, opener });
      else if (setting === "create-category")
        setEditor({
          kind: "category",
          value: { id: "", name: "", departmentId: "" },
          opener,
        });
      else if (setting === "edit-category" && category)
        setEditor({ kind: "category", value: category, opener });
    }
  };
  return {
    editor,
    setEditor,
    settings,
    setSettings,
    confirm,
    setConfirm,
    dmOpen,
    setDmOpen,
    directError,
    setDirectError,
    toolOpener,
    setTools,
    openSetting,
    search,
    openSearch,
    setSearchOpen,
    setSearchQuery,
  };
}
export type CommsDialogsState = ReturnType<typeof useCommsDialogs>;

export function CommsDialogs({
  state,
  navigation,
  select,
  fallbackOpener,
}: {
  state: CommsDialogsState;
  navigation: NavigationState;
  select: (id: string) => void;
  fallbackOpener: React.RefObject<HTMLDivElement | null>;
}) {
  const { channels, categories, roles } = useCommsWorkspaceView();
  const [fallback, setFallback] = useState<HTMLElement | null>(null);
  useEffect(() => setFallback(fallbackOpener.current), [fallbackOpener]);
  const tool = navigation.query.get("tool") as ToolView;
  const legacySettings = navigation.query.get("settings") === "permissions";
  const settings =
    state.settings ??
    (legacySettings && fallback
      ? {
          scope: navigation.query.get("channel")
            ? { kind: "channel" as const, id: navigation.query.get("channel")! }
            : { kind: "workspace" as const, id: "workspace" },
          opener: fallback,
          initialTab: "permissions",
          initialSubject: navigation.query.get("role")
            ? `role:${navigation.query.get("role")}`
            : "everyone",
        }
      : null);
  const closeSettings = () => {
    state.setSettings(null);
    if (legacySettings)
      navigation.update({ settings: null, channel: null, role: null });
  };
  return (
    <>
      <ConfirmActionDialog
        request={state.confirm}
        onClose={() => state.setConfirm(null)}
      />
      {state.search && (
        <CommsSearch
          key={state.search.id}
          open={state.search.open}
          onOpenChange={state.setSearchOpen}
          query={state.search.query}
          onQueryChange={state.setSearchQuery}
          defaultWhere="all"
          autoSubmit
          returnFocus={() => {
            const opener = state.search?.opener;
            return opener &&
              opener.isConnected &&
              opener.getClientRects().length
              ? opener
              : false;
          }}
          navigation={navigation}
        />
      )}
      {settings && (
        <Suspense
          fallback={
            <DialogLoading
              title={
                settings.scope === "personal"
                  ? "My preferences"
                  : scopeTitles[settings.scope.kind]
              }
              status="Loading settings…"
              opener={settings.opener}
              onClose={closeSettings}
              className={largeDialog}
            />
          }
        >
          <CommsSettingsDialog
            {...settings}
            channels={channels}
            categories={categories}
            roles={roles}
            onClose={closeSettings}
          />
        </Suspense>
      )}
      {toolViews.includes(tool) &&
        !mainToolViews.includes(tool) &&
        fallback && (
          <AdminTools
            view={tool}
            opener={state.toolOpener ?? fallback}
            channelId={navigation.selected || undefined}
            threadId={navigation.threadId || undefined}
            messageId={navigation.messageId || undefined}
            onClose={() => navigation.update({ tool: null })}
          />
        )}
      {state.editor && (
        <Suspense
          key={`${state.editor.kind}-${state.editor.value.id}`}
          fallback={
            <DialogLoading
              title={
                state.editor.value.id
                  ? scopeTitles[state.editor.kind]
                  : `Create ${state.editor.kind}`
              }
              status="Loading editor…"
              opener={state.editor.opener}
              onClose={() => state.setEditor(null)}
              className={state.editor.value.id ? largeDialog : createDialog}
              editor={state.editor.kind}
            />
          }
        >
          <ChannelDialog
            {...(state.editor as ComponentProps<typeof ChannelEditor>)}
            roles={roles}
            categories={categories}
            channels={channels}
            existing={state.editor.kind === "channel" ? channels : categories}
            onClose={() => state.setEditor(null)}
            onAcceptedChannelSave={select}
          />
        </Suspense>
      )}
      {state.dmOpen && (
        <Suspense
          fallback={
            <DialogLoading
              title="Start direct message"
              status="Loading…"
              onClose={() => state.setDmOpen(false)}
            />
          }
        >
          <DirectDialog
            onClose={() => state.setDmOpen(false)}
            select={select}
          />
        </Suspense>
      )}
    </>
  );
}
