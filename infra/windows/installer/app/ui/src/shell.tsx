import { Children, useId, type ReactNode } from "react";
import { Button } from "./components/button";
import { StepRail, type RailStep } from "./components/step-rail";
import { label as stripAccessKey } from "./copy";

export interface FooterAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  disabledReason?: string;
  pending?: boolean;
  variant?: "primary" | "danger";
}

interface ShellProps {
  steps: RailStep[];
  title: string;
  subtitle?: string;
  children: ReactNode;
  back?: FooterAction;
  cancelLabel?: string;
  onCancel?: () => void;
  /** The one filled primary button of the screen. */
  primary: FooterAction;
  version: string;
  /** Busy screens show zero filled buttons and a disabled work-labelled primary. */
  busy?: boolean;
}

/**
 * Setup/update/uninstall shell: left step rail, right main card, pinned
 * bottom footer with Back / Cancel / one primary action. Every padding,
 * gap and height is a multiple of 4.
 */
export function Shell({
  steps,
  title,
  subtitle,
  children,
  back,
  cancelLabel,
  onCancel,
  primary,
  version,
  busy = false,
}: ShellProps): ReactNode {
  const reasonId = useId();
  // From 1280 px the screen fills the window: several cards flow into two
  // columns, a single card gets a wider column. Narrower windows keep one column.
  const multi = Children.toArray(children).length > 1;
  const showReason = primary.disabled === true && primary.disabledReason !== undefined;
  return (
    <div className="flex min-h-0 flex-1" data-busy={busy ? "true" : undefined}>
      <StepRail steps={steps} version={version} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <main className="min-h-0 flex-1 overflow-y-auto p-5 xl:px-10 xl:py-8" aria-label={title}>
          <div className={`mx-auto flex max-w-160 flex-col gap-4 ${multi ? "xl:max-w-7xl" : "xl:max-w-5xl"}`}>
            <header className="flex flex-col gap-2">
              <h1>{title}</h1>
              {subtitle !== undefined ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
            </header>
            <div
              className={
                multi
                  ? "flex flex-col gap-4 xl:block xl:columns-2 xl:gap-4 xl:[&>*]:mb-4 xl:[&>*]:break-inside-avoid"
                  : "contents"
              }
            >
              {children}
            </div>
          </div>
        </main>
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border bg-card px-5 py-4">
          <div className="flex shrink-0 gap-2">
            {back !== undefined ? (
              <Button variant="ghost" className="shrink-0" onClick={back.onClick} disabled={back.disabled}>
                {stripAccessKey(back.label)}
              </Button>
            ) : null}
            {onCancel !== undefined ? (
              <Button variant="ghost" className="shrink-0" onClick={onCancel}>
                {cancelLabel !== undefined ? stripAccessKey(cancelLabel) : "Cancel"}
              </Button>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center justify-end gap-2">
            {showReason ? (
              <span id={reasonId} className="text-sm text-muted-foreground">
                {primary.disabledReason}
              </span>
            ) : null}
            {busy ? (
              <Button
                variant="primary"
                onClick={primary.onClick}
                pendingLabel={stripAccessKey(primary.label)}
                title={primary.disabledReason}
                aria-describedby={showReason ? reasonId : undefined}
                aria-disabled="true"
                className="pointer-events-none shrink-0 opacity-50"
              >
                {stripAccessKey(primary.label)}
              </Button>
            ) : (
              <Button
                variant={primary.variant ?? "primary"}
                className="shrink-0"
                onClick={primary.onClick}
                disabled={primary.disabled}
                pending={primary.pending}
                pendingLabel={stripAccessKey(primary.label)}
                title={primary.disabled === true ? primary.disabledReason : undefined}
                aria-describedby={showReason ? reasonId : undefined}
              >
                {stripAccessKey(primary.label)}
              </Button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
