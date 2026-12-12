"use client";
import { Toast } from "@base-ui/react/toast";
import {
  CheckCircle2,
  CircleAlert,
  Info,
  TriangleAlert,
  X,
  XCircle,
} from "lucide-react";
import { useSyncExternalStore } from "react";
import { ErrorReference } from "@/components/ui/error-reference";
import { cn } from "@/lib/utils";
type NoticeData = {
  workspaceRevision?: number;
  reference?: string;
  appearance?: "filled";
};
type NoticeOptions = {
  title: string;
  description?: string;
  type: "success" | "error" | "info" | "warning";
  /** "filled" draws a solid, colored notice with a larger icon so its kind
   * reads at a glance. Omit it for the plain card every other page uses. */
  appearance?: "plain" | "filled";
  action?: { label: string; onClick: () => void };
  /** The full request ID of the failed request (error notices only); the
   * notice shows it as its error reference. */
  reference?: string;
  /** Runs when closing or when private admission is suspended. */
  onClose?: () => void;
};
const manager = Toast.createToastManager<NoticeData>();
const privateNotices = new Map<string, () => void>();
const listeners = new Set<() => void>();
let workspaceRevision = 0;
let workspaceActive = false;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getRevision = () => workspaceRevision;

function addNotice(
  { action, appearance, onClose, reference, ...options }: NoticeOptions,
  privateNotice: boolean,
) {
  if (privateNotice && !workspaceActive) {
    onClose?.();
    return null;
  }
  const admittedRevision = workspaceRevision;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    onClose?.();
  };
  const id: string = manager.add({
    ...options,
    data: {
      ...(privateNotice ? { workspaceRevision: admittedRevision } : {}),
      ...(options.type === "error" && reference ? { reference } : {}),
      ...(appearance === "filled" ? { appearance } : {}),
    },
    onClose: close,
    onRemove: () => privateNotices.delete(id),
    priority: options.type === "error" ? "high" : "low",
    // An action (Undo) needs time to reach by keyboard.
    timeout: options.type === "error" ? 0 : action ? 12000 : 6000,
    actionProps: action && {
      children: action.label,
      onClick: () => {
        if (
          closed ||
          (privateNotice &&
            (!workspaceActive || admittedRevision !== workspaceRevision))
        )
          return;
        action.onClick();
        manager.close(id);
      },
    },
  });
  if (privateNotice && !closed) privateNotices.set(id, close);
  return id;
}

export const toast = {
  resumeWorkspace() {
    workspaceActive = true;
  },
  clearWorkspace() {
    workspaceActive = false;
    workspaceRevision++;
    for (const listener of listeners) listener();
    for (const [id, close] of [...privateNotices]) {
      try {
        // The provider's separate announcer also reads ending notices. Clear
        // private content and actions before their normal final removal.
        manager.update(id, {
          title: "",
          description: "",
          actionProps: undefined,
          priority: "low",
        });
        manager.close(id);
      } finally {
        close();
      }
    }
  },
  /** Errors stay until dismissed; other notices expire. Actions close their notice. */
  add(options: NoticeOptions) {
    return addNotice(options, true);
  },
  /** Public MFA cleanup must remain available outside a verified workspace. */
  addPublic(options: NoticeOptions) {
    return addNotice(options, false);
  },
  /** Ends a notice early, such as an Undo that no longer applies. */
  close(id: string | null | undefined) {
    if (id) manager.close(id);
  },
};
/** Solid colors for the "filled" look; the white ink meets 4.5:1 on each. */
const FILLED: Record<NoticeOptions["type"], string> = {
  success: "border-white/10 bg-toast-success text-toast-ink",
  info: "border-white/10 bg-toast-info text-toast-ink",
  warning: "border-white/10 bg-toast-warning text-toast-ink",
  error: "border-white/10 bg-toast-danger text-toast-ink",
};
function ToastList() {
  const { toasts } = Toast.useToastManager<NoticeData>();
  const revision = useSyncExternalStore(subscribe, getRevision, getRevision);
  return (
    <Toast.Portal>
      {/* A notice never covers a primary control: bottom left on wider
          screens (over lists, clear of composers and page actions), and
          below the top bar and the server banner on phones
          (--app-top-height, set by the shell), where a composer fills the
          bottom edge. */}
      <Toast.Viewport
        // Base UI names this region "Notifications", which collides with the
        // Notifications inbox landmark.
        aria-label="Status messages"
        className="group/toasts fixed z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 outline-none max-sm:top-[calc(var(--app-top-height,3.5rem)+0.5rem)] max-sm:left-1/2 max-sm:-translate-x-1/2 sm:bottom-4 sm:left-4"
      >
        {toasts.map((item) => {
          const obsolete =
            item.data?.workspaceRevision !== undefined &&
            item.data.workspaceRevision !== revision;
          const filled = item.data?.appearance === "filled";
          const Icon =
            item.type === "success"
              ? CheckCircle2
              : item.type === "error"
                ? filled
                  ? XCircle
                  : CircleAlert
                : item.type === "warning"
                  ? TriangleAlert
                  : Info;
          return (
            <Toast.Root
              key={item.id}
              toast={item}
              ref={(node) => {
                if (!obsolete || !node) return;
                // Ending records reject manager updates. Finish only this
                // account's old animations so Base UI removes them before paint.
                for (const animation of node.getAnimations()) {
                  try {
                    animation.finish();
                  } catch {
                    animation.cancel();
                  }
                }
              }}
              hidden={obsolete}
              inert={obsolete}
              aria-hidden={obsolete || undefined}
              className={cn(
                "border-border bg-card text-card-foreground relative rounded-[var(--radius)] border p-4 shadow-lg transition-opacity duration-150 data-ending-style:opacity-0 data-limited:hidden data-starting-style:opacity-0 motion-reduce:transition-none",
                !filled &&
                  item.type === "error" &&
                  "border-danger-rule bg-danger-tint",
                filled &&
                  FILLED[(item.type ?? "info") as NoticeOptions["type"]],
                obsolete && "hidden",
              )}
            >
              <Toast.Content className="flex items-start gap-3">
                <Icon
                  className={cn(
                    "mt-0.5 shrink-0",
                    filled ? "size-5" : "size-4",
                    !filled && item.type === "error" && "text-destructive",
                  )}
                />
                <div className="flex flex-1 flex-col gap-1">
                  <Toast.Title className="text-sm font-medium" />
                  <Toast.Description
                    className={cn(
                      "text-sm",
                      filled ? "opacity-90" : "text-muted-foreground",
                    )}
                  />
                  {/* Not part of the announced title; F6 reaches its Copy. */}
                  <ErrorReference
                    id={item.type === "error" ? item.data?.reference : null}
                    className="mt-1"
                  />
                </div>
                {(item.actionProps || item.data?.reference) && (
                  <span className="sr-only">
                    Press F6 to reach this notice.
                  </span>
                )}
                {item.actionProps && (
                  <Toast.Action
                    className={cn(
                      "focus-visible:outline-ring -my-1 min-h-8 shrink-0 rounded-[var(--radius)] px-2.5 text-sm font-semibold outline-none focus-visible:outline-2",
                      filled
                        ? "hover:bg-white/15 focus-visible:outline-current"
                        : "text-action-text hover:bg-tint-hover",
                    )}
                  />
                )}
                {/* Base UI hides Close from assistive technology but keeps it
                    focusable; a focusable control must keep its name. */}
                <Toast.Close
                  aria-hidden={false}
                  aria-label="Dismiss notification"
                  className={cn(
                    "focus-visible:outline-ring rounded-sm p-1 outline-none focus-visible:outline-2",
                    filled
                      ? "hover:bg-white/15 focus-visible:outline-current"
                      : "text-muted-foreground hover:bg-tint-hover",
                  )}
                >
                  <X className="size-4" />
                </Toast.Close>
              </Toast.Content>
              {/* The notice's remaining life. Hovering or focusing the stack
                  pauses Base UI's timer, so the bar pauses with it. An error
                  stays until dismissed and shows none. */}
              {item.timeout && item.timeout > 0 ? (
                <span
                  aria-hidden="true"
                  data-slot="toast-lifespan"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-[var(--radius)] motion-reduce:hidden"
                >
                  <span
                    className={cn(
                      "block h-full w-full origin-left [animation:toast-lifespan_linear_forwards] group-focus-within/toasts:[animation-play-state:paused] group-hover/toasts:[animation-play-state:paused]",
                      filled
                        ? "bg-current opacity-50"
                        : item.type === "success"
                          ? "bg-success"
                          : item.type === "warning"
                            ? "bg-warn"
                            : "bg-primary",
                    )}
                    style={{ animationDuration: `${item.timeout}ms` }}
                  />
                </span>
              ) : null}
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
export function Toaster() {
  return (
    <Toast.Provider toastManager={manager}>
      <ToastList />
    </Toast.Provider>
  );
}
