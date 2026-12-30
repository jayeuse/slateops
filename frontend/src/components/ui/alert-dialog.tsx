"use client";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import {
  createContext,
  useContext,
  useState,
  type ComponentProps,
  type HTMLAttributes,
} from "react";
import { cn } from "@/lib/utils";
import { ServerConnectionAnnouncer } from "@/components/server-connection-banner";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { DialogCloseButton } from "./dialog";
export { DialogHeader as AlertDialogHeader } from "./dialog";

// Whether the X may close the open dialog; false while its action runs.
const Dismissible = createContext(true);
export interface AlertDialogProps extends AlertDialogPrimitive.Root.Props {
  dismissible?: boolean;
}
export function AlertDialog({
  dismissible = true,
  onOpenChange,
  ...props
}: AlertDialogProps) {
  const suspended = useWorkspaceInteractionSuspended();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(
    Boolean(props.defaultOpen),
  );
  return (
    <Dismissible.Provider value={dismissible}>
      <AlertDialogPrimitive.Root
        {...props}
        open={!suspended && (props.open ?? uncontrolledOpen)}
        onOpenChange={(open, details) => {
          if (suspended) {
            details.cancel();
            return;
          }
          if (!open && !dismissible) {
            details.cancel();
            return;
          }
          onOpenChange?.(open, details);
          if (!details.isCanceled && props.open === undefined)
            setUncontrolledOpen(open);
        }}
      />
    </Dismissible.Provider>
  );
}
export const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
export const AlertDialogCancel = AlertDialogPrimitive.Close;
/**
 * The question's surface. Its X is the last element, so focus starts on the
 * safe button; it does what Escape does, through `onOpenChange`.
 */
export function AlertDialogContent({
  className,
  children,
  closeButton = true,
  container,
  ...props
}: Omit<ComponentProps<typeof AlertDialogPrimitive.Popup>, "className"> & {
  className?: string;
  /** False when the content brings its own X (`DialogFrameHeader`). */
  closeButton?: boolean;
  /** Mount the portal inside a modal top-layer host such as the session curtain. */
  container?: ComponentProps<typeof AlertDialogPrimitive.Portal>["container"];
}) {
  const dismissible = useContext(Dismissible);
  return (
    <AlertDialogPrimitive.Portal container={container}>
      <AlertDialogPrimitive.Backdrop className="bg-scrim fixed inset-0 z-50 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none" />
      <AlertDialogPrimitive.Viewport className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
        <AlertDialogPrimitive.Popup
          data-slot="alert-dialog-content"
          className={cn(
            "border-border bg-card text-card-foreground rounded-overlay pointer-events-auto relative max-h-[90dvh] w-full max-w-md overflow-y-auto border p-5 shadow-lg transition-opacity duration-150 outline-none data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none",
            className,
          )}
          {...props}
        >
          {children}
          {closeButton ? (
            <DialogCloseButton label="Close dialog" disabled={!dismissible} />
          ) : null}
          {/* An alert dialog is always modal (D4 item 11). */}
          <ServerConnectionAnnouncer />
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Viewport>
    </AlertDialogPrimitive.Portal>
  );
}
/** Safe button first, then the action, on the right at every width. */
export function AlertDialogFooter({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "mt-5 flex flex-wrap items-center justify-end gap-2",
        className,
      )}
      {...props}
    />
  );
}
/** A verb and its noun ("Delete group?"); the description names the item. */
export function AlertDialogTitle({
  className,
  ...props
}: Omit<ComponentProps<typeof AlertDialogPrimitive.Title>, "className"> & {
  className?: string;
}) {
  return (
    <AlertDialogPrimitive.Title
      className={cn("pr-10 text-base font-semibold", className)}
      {...props}
    />
  );
}
export function AlertDialogDescription({
  className,
  ...props
}: Omit<
  ComponentProps<typeof AlertDialogPrimitive.Description>,
  "className"
> & { className?: string }) {
  return (
    <AlertDialogPrimitive.Description
      className={cn("text-muted-foreground text-sm wrap-anywhere", className)}
      {...props}
    />
  );
}
