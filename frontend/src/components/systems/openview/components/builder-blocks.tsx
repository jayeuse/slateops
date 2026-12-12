"use client";

import type { ReactNode } from "react";
import { Filter, Play, Zap, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** The three blocks every builder is made of, with one icon and colour each. */
export type BuilderBlockKind = "when" | "if" | "then";

const KIND: Record<
  BuilderBlockKind,
  { label: string; Icon: LucideIcon; tone: string; chip: string }
> = {
  when: {
    label: "When",
    Icon: Zap,
    tone: "border-[color:var(--action-rule,var(--border))]",
    chip: "bg-action-tint text-action-text",
  },
  if: {
    label: "If",
    Icon: Filter,
    tone: "border-[color:var(--warn-rule)]",
    chip: "bg-warn-tint text-warn-text",
  },
  then: {
    label: "Then",
    Icon: Play,
    tone: "border-[color:var(--flow-rule,var(--border))]",
    chip: "bg-flow-tint text-flow-text",
  },
};

/**
 * One block of the When → If → Then flow. `state` says what the block looks
 * like: "empty" is a dashed hint that says what to do, "dimmed" waits for the
 * block before it.
 */
export function BuilderBlock({
  kind,
  state,
  title,
  children,
}: {
  kind: BuilderBlockKind;
  state: "empty" | "active" | "done" | "dimmed";
  title?: string;
  children: ReactNode;
}) {
  const { label, Icon, tone, chip } = KIND[kind];
  return (
    <section
      aria-label={title ?? label}
      data-block={kind}
      data-state={state}
      className={cn(
        "bg-card flex flex-col gap-2 rounded-[var(--radius)] border p-3",
        state === "empty" && "border-dashed",
        state === "dimmed" && "opacity-60",
        state !== "empty" && tone,
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold",
            chip,
          )}
        >
          <Icon aria-hidden="true" className="size-3" />
          {label}
        </span>
      </div>
      {children}
    </section>
  );
}
