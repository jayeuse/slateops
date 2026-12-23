"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** One preset card shown before an automation editor opens its blocks. */
export type StartCard<Id extends string = string> = {
  id: Id;
  title: string;
  hint: string;
};

const CARD_CLASS =
  "bg-popover hover:bg-tint-hover focus-visible:outline-ring rounded-container flex min-h-16 flex-col items-start gap-1 border p-3 text-left shadow-xs focus-visible:outline-2";

/** Choose-first cards shared by the check, workflow, and calculation builders. */
export function StartCards<Id extends string>({
  question,
  cards,
  blankHint,
  onSelect,
  loading = null,
}: {
  question: string;
  cards: readonly StartCard<Id>[];
  blankHint: string;
  onSelect: (id: Id | "blank") => void;
  /** Replaces the card grid while choices are still loading. */
  loading?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">{question}</p>
      {loading ?? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              className={CARD_CLASS}
              onClick={() => onSelect(card.id)}
            >
              <span className="text-sm font-semibold">{card.title}</span>
              <span className="text-muted-foreground text-xs">{card.hint}</span>
            </button>
          ))}
          <button
            type="button"
            className={cn(CARD_CLASS, "border-dashed")}
            onClick={() => onSelect("blank")}
          >
            <span className="text-sm font-semibold">Start blank</span>
            <span className="text-muted-foreground text-xs">{blankHint}</span>
          </button>
        </div>
      )}
    </div>
  );
}
