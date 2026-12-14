import type { ReactNode } from "react";
import { msg } from "../copy";

/** Product mark: 32px ink square with SO, the normative small-size mark. */
export function ProductMark(): ReactNode {
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground text-background text-xs font-bold"
    >
      SO
    </span>
  );
}

export interface RailStep {
  name: string;
  state: "done" | "active" | "upcoming";
}

/**
 * Setup step rail: brand mark + version on top, numbered steps in reading
 * order. The strip is navigation-free: completed steps show a check, the
 * running step is bold and underlined.
 */
export function StepRail({ steps, version }: { steps: RailStep[]; version: string }): ReactNode {
  return (
    <aside aria-label="Setup steps" className="flex w-44 shrink-0 flex-col gap-4 bg-sidebar p-4">
      <div className="flex items-center gap-2">
        <ProductMark />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">Slate Operations</span>
          <span className="text-xs text-muted-foreground">{version}</span>
        </div>
      </div>
      <ol className="flex flex-col gap-1">
        {steps.map((step, index) => (
          <li
            key={step.name}
            aria-current={step.state === "active" ? "step" : undefined}
            className={`flex items-center gap-2 rounded-md px-2 py-2 text-sm ${
              step.state === "active" ? "bg-tint-selected font-semibold text-action-text underline" : ""
            } ${step.state === "upcoming" ? "text-muted-foreground" : ""}`}
          >
            <span aria-hidden className="flex size-4 items-center justify-center text-xs font-semibold">
              {step.state === "done" ? msg("strip_done_mark") : String(index + 1)}
            </span>
            <span>{step.name}</span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
