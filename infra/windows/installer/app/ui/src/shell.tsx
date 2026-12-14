import { type ReactNode } from "react";
import { Button } from "./components/button";
import { StepRail, type RailStep } from "./components/step-rail";
import { label as stripAccessKey } from "./copy";

export interface FooterAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  disabledReason?: string;
  pending?: boolean;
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
}: ShellProps): ReactNode {
  return (
    <div className="flex min-h-0 flex-1">
      <StepRail steps={steps} version={version} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <main className="min-h-0 flex-1 overflow-y-auto p-5" aria-label={title}>
          <div className="mx-auto flex max-w-160 flex-col gap-4">
            <header className="flex flex-col gap-2">
              <h1>{title}</h1>
              {subtitle !== undefined ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
            </header>
            {children}
          </div>
        </main>
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border bg-card px-5 py-4">
          <div className="flex gap-2">
            {back !== undefined ? (
              <Button variant="ghost" onClick={back.onClick} disabled={back.disabled}>
                {stripAccessKey(back.label)}
              </Button>
            ) : null}
            {onCancel !== undefined ? (
              <Button variant="ghost" onClick={onCancel}>
                {cancelLabel !== undefined ? stripAccessKey(cancelLabel) : "Cancel"}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {primary.disabled === true && primary.disabledReason !== undefined ? (
              <span className="text-sm text-muted-foreground">{primary.disabledReason}</span>
            ) : null}
            <Button
              variant="primary"
              onClick={primary.onClick}
              disabled={primary.disabled}
              pending={primary.pending}
              pendingLabel={stripAccessKey(primary.label)}
              title={primary.disabled === true ? primary.disabledReason : undefined}
            >
              {stripAccessKey(primary.label)}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
