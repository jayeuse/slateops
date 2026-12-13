"use client";

import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/**
 * Right-side editor panel sizing matching the OpenView record details sheet
 * (`sm:w-[min(92vw,40rem)]` on desktop/tablet, full screen below 640px).
 */
export const AUTOMATION_SHEET_CONTENT_CLASS =
  "openview-ui slim-ui flex w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:w-[min(92vw,40rem)]";

/** Shared fixed dimensions for Automations delete confirmation dialogs. */
export const AUTOMATION_DELETE_DIALOG_CLASS =
  "slim-ui flex min-h-48 w-[28rem] max-w-[calc(100vw-2rem)] flex-col";

/**
 * Coordinates enter and exit slide transitions for conditionally-mounted
 * `AutomationSheet` editors: starts closed so the first frame mounts with
 * `data-starting-style`, opens after mount, and waits for Base UI's exit
 * transition to complete before calling `onClosed` to unmount the editor.
 */
export function useAutomationSheetPresence(onClosed: () => void) {
  const [phase, setPhase] = useState<"entering" | "open" | "closing">(
    "entering",
  );
  const closingRef = useRef(false);
  const closedNotifiedRef = useRef(false);
  const onClosedRef = useRef(onClosed);

  useEffect(() => {
    onClosedRef.current = onClosed;
  });

  useEffect(() => {
    if (!closingRef.current) {
      setPhase((current) => (current === "entering" ? "open" : current));
    }
  }, []);

  const notifyClosed = () => {
    if (closedNotifiedRef.current) return;
    closedNotifiedRef.current = true;
    onClosedRef.current();
  };

  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (phase === "entering") {
      setPhase("closing");
      notifyClosed();
      return;
    }
    setPhase("closing");
  };

  const onOpenChangeComplete = (nextOpen: boolean) => {
    if (!nextOpen && closingRef.current) {
      notifyClosed();
    }
  };

  return {
    open: phase === "open",
    closing: phase === "closing",
    requestClose,
    onOpenChangeComplete,
  };
}

/** Shared right-side sheet container for OpenView Automations editors. */
export function AutomationSheet({
  open = true,
  wide = false,
  dismissible = true,
  onOpenChange,
  onOpenChangeComplete,
  initialFocus,
  finalFocus,
  children,
}: {
  open?: boolean;
  /** Room for a builder beside its sample record from 1280px up. */
  wide?: boolean;
  dismissible?: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  initialFocus?:
    boolean | RefObject<HTMLElement | null> | (() => HTMLElement | null | void);
  finalFocus?:
    boolean | RefObject<HTMLElement | null> | (() => HTMLElement | null | void);
  children: ReactNode;
}) {
  return (
    <Sheet
      open={open}
      dismissible={dismissible}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <SheetContent
        className={cn(
          AUTOMATION_SHEET_CONTENT_CLASS,
          wide && "xl:w-[min(94vw,68rem)]",
          !open && "pointer-events-none",
        )}
        initialFocus={initialFocus}
        finalFocus={finalFocus}
      >
        {children}
      </SheetContent>
    </Sheet>
  );
}

/**
 * Shared frame inside `AutomationSheet`: fixed header with title, sentence /
 * description slot, and Close button; scrolling body; pinned bottom actions.
 */
export function AutomationSheetFrame({
  titleText,
  description,
  closeDisabled = false,
  saving = false,
  primaryLabel = "Save",
  primaryDisabled = false,
  hideFooter = false,
  pendingLabel = "Saving…",
  onCancel,
  onSubmit,
  footer,
  titleAsPlainHeading = false,
  children,
}: {
  titleText: string;
  description: ReactNode;
  closeDisabled?: boolean;
  saving?: boolean;
  primaryLabel?: string;
  /** Save stays off until the builder holds a complete, sensible setup. */
  primaryDisabled?: boolean;
  /** No Cancel/Save bar, for a choose-first screen that has nothing to save. */
  hideFooter?: boolean;
  pendingLabel?: string;
  onCancel: () => void;
  onSubmit?: () => void;
  footer?: ReactNode;
  titleAsPlainHeading?: boolean;
  children: ReactNode;
}) {
  const bodyContent = (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5 max-sm:px-4 max-sm:py-3">
        {children}
      </div>
      {hideFooter ? null : (
        <footer className="bg-card flex shrink-0 items-center justify-end gap-2 border-t px-5 py-3 max-sm:px-4">
          {footer ?? (
            <>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 xl:min-h-9"
                disabled={saving}
                onClick={onCancel}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                className="min-h-11 max-sm:flex-1 xl:min-h-9"
                disabled={primaryDisabled}
                pending={saving}
                pendingLabel={pendingLabel}
              >
                {primaryLabel}
              </Button>
            </>
          )}
        </footer>
      )}
    </>
  );

  return (
    <>
      <header className="flex shrink-0 items-start justify-between gap-3 border-b p-5 pr-3 max-sm:px-4 max-sm:py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {titleAsPlainHeading ? (
            <h2 className="text-base leading-tight font-semibold wrap-anywhere">
              {titleText}
            </h2>
          ) : (
            <SheetTitle className="leading-tight wrap-anywhere">
              {titleText}
            </SheetTitle>
          )}
          {description}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 xl:size-8"
          aria-label="Close"
          disabled={closeDisabled}
          onClick={onCancel}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </header>
      {footer ? (
        <div className="flex min-h-0 flex-1 flex-col">{bodyContent}</div>
      ) : (
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit?.();
          }}
        >
          {bodyContent}
        </form>
      )}
    </>
  );
}
