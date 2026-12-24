"use client";
import { useRef, useState } from "react";
import {
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Hash,
  Plus,
  Search,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useCommsRead } from "../state/runtime";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { listCountText, listTotalText } from "@/lib/list-pagination";

export type WorkspaceSetting =
  | "browse"
  | "create-channel"
  | "edit-channel"
  | "create-category"
  | "edit-category"
  | "personal"
  | "workspace"
  | "templates"
  | "history"
  | "moderation"
  | "outbox"
  | "retention"
  | "export";
export type CommsMenuAccess = {
  canManageChannel: boolean;
  canCreate: boolean;
  canCreateCategory: boolean;
  canAdminister: boolean;
};
export type OpenWorkspaceSetting = (
  setting: WorkspaceSetting,
  opener: HTMLElement,
) => void;

function RecoverableBadge({
  count,
  capped,
}: {
  count: number;
  /** A room's total is capped at 10,000, so the sum is a lower bound. */
  capped: boolean;
}) {
  return (
    <Badge variant="warning" className="ml-auto">
      <span aria-hidden="true">{listTotalText(count, capped)}</span>
      <span className="sr-only">
        {listCountText(count, capped, "removed message", "removed messages")} to
        review
      </span>
    </Badge>
  );
}
export function CommsMenuSections({
  hasChannel,
  canManageChannel,
  canCreate,
  canCreateCategory,
  canAdminister,
  onSelect,
  getOpener,
}: CommsMenuAccess & {
  hasChannel: boolean;
  onSelect: OpenWorkspaceSetting;
  getOpener: () => HTMLElement | null;
}) {
  const { bootstrap } = useCommsWorkspaceView();
  // Conversations the viewer manages (channels and groups, never another
  // person's direct messages), where removed messages can be reviewed.
  const rooms = (bootstrap?.conversations ?? [])
    .filter(
      ({ conversation }) =>
        conversation.kind !== "direct" && conversation.level === "manage",
    )
    .map(({ conversation }) => conversation.id);
  const counts = useCommsRead(
    `moderation-count:${rooms.join(",")}`,
    async (client, signal) => {
      let total = 0;
      let capped = false;
      for (const room of rooms) {
        const { pagination } = await client.listRemovedMessages(
          room,
          { limit: 1 },
          { signal },
        );
        total += pagination.total;
        capped ||= pagination.total_is_capped;
      }
      return { total, capped };
    },
    canAdminister,
  );
  const recoverableCount = counts.data?.total;
  const recoverableCapped = counts.data?.capped ?? false;
  const groups = [
    [{ id: "personal", label: "My preferences", icon: UserRound }],
    canManageChannel
      ? [
          { id: "edit-channel", label: "Channel settings", icon: Hash },
          { id: "edit-category", label: "Category settings", icon: FolderOpen },
        ]
      : [],
    [
      { id: "browse", label: "Browse channels", icon: Search },
      ...(canCreate
        ? [{ id: "create-channel", label: "New channel", icon: Plus }]
        : []),
      ...(canCreateCategory
        ? [{ id: "create-category", label: "New category", icon: FolderPlus }]
        : []),
    ],
  ].filter((group) => group.length > 0) as {
    id: WorkspaceSetting;
    label: string;
    icon: typeof Hash;
  }[][];
  const adminGroups = [
    {
      label: "Messages and safety",
      tools: [
        { id: "moderation", label: "Moderation" },
        { id: "outbox", label: "Scheduled messages" },
        { id: "retention", label: "Message retention" },
        { id: "export", label: "Export messages" },
      ],
    },
    {
      label: "Setup",
      tools: [
        { id: "workspace", label: "Workspace settings" },
        { id: "templates", label: "Channel templates" },
        { id: "history", label: "Settings history" },
      ],
    },
  ] as const;
  const select = (id: WorkspaceSetting) => {
    const opener = getOpener();
    if (opener) onSelect(id, opener);
  };
  return (
    <>
      {groups.map((group, index) => (
        <DropdownMenuGroup key={group[0].id}>
          {index > 0 && <DropdownMenuSeparator />}
          {group.map(({ id, label, icon: Icon }) => (
            <DropdownMenuItem
              key={id}
              disabled={id.startsWith("edit-") && !hasChannel}
              onClick={() => select(id)}
            >
              <Icon aria-hidden="true" /> {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      ))}
      {canAdminister && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ShieldCheck aria-hidden="true" className="shrink-0" />
              <span className="shrink-0">Admin tools</span>
              {recoverableCount !== undefined && recoverableCount > 0 && (
                <RecoverableBadge
                  count={recoverableCount}
                  capped={recoverableCapped}
                />
              )}
              {counts.status === "loading" && (
                <span
                  role="status"
                  aria-label="Loading moderation count"
                  className="ml-auto"
                >
                  …
                </span>
              )}
              {counts.error && (
                <span
                  role="status"
                  className="text-muted-foreground ml-auto min-w-0 truncate text-xs"
                >
                  Count unavailable
                </span>
              )}
            </DropdownMenuSubTrigger>
            <DropdownMenuContent
              side="right"
              sideOffset={6}
              className="slim-ui w-56 max-w-[calc(100vw-32px)] p-2"
            >
              {adminGroups.map((group, index) => (
                <DropdownMenuGroup key={group.label}>
                  {index > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-semibold">
                    {group.label}
                  </DropdownMenuLabel>
                  {group.tools.map(({ id, label }) => (
                    <DropdownMenuItem key={id} onClick={() => select(id)}>
                      {label}
                      {id === "moderation" &&
                        recoverableCount !== undefined &&
                        recoverableCount > 0 && (
                          <RecoverableBadge
                            count={recoverableCount}
                            capped={recoverableCapped}
                          />
                        )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenuSub>
        </>
      )}
    </>
  );
}
export function CommsMenu({
  compact = false,
  hasChannel,
  canManageChannel,
  canCreate,
  canCreateCategory,
  canAdminister,
  onSelect,
}: CommsMenuAccess & {
  compact?: boolean;
  hasChannel: boolean;
  onSelect: OpenWorkspaceSetting;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div
      className={cn("flex min-w-0 items-center gap-1", compact && "md:hidden")}
    >
      <h1
        className={cn(
          "truncate pl-2 font-semibold tracking-tight",
          compact && "pl-0 text-xs",
        )}
      >
        OpenComms
      </h1>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          ref={trigger}
          aria-label="OpenComms menu"
          className={cn(
            "hover:bg-tint-hover focus-visible:ring-ring grid size-11 shrink-0 place-items-center rounded-md outline-none focus-visible:ring-2",
            compact && "size-7",
          )}
        >
          <ChevronDown aria-hidden="true" className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="slim-ui w-60 max-w-[calc(100vw-32px)] p-2 whitespace-nowrap">
          <CommsMenuSections
            hasChannel={hasChannel}
            canManageChannel={canManageChannel}
            canCreate={canCreate}
            canCreateCategory={canCreateCategory}
            canAdminister={canAdminister}
            onSelect={onSelect}
            getOpener={() => trigger.current}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
