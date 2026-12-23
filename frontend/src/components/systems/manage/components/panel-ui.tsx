"use client";
import type { ReactNode } from "react";
import type { ManageSection, ManageSettings } from "../state/model";
// The card, card heading, and scrolling pane that System health, Email, and
// Live usage share (D23): from 1280px each pane scrolls alone and its last
// card takes the free height, so no pane shows bare ground under a card.
export const cardClassName =
  "bg-card border border-card-edge shadow-card rounded-container min-w-0";

export const paneClassName =
  "relative flex min-w-0 flex-col gap-4 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:[&>:last-child]:flex-1";

export function CardHeader({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <div className="border-border flex min-h-14 items-center border-b px-4 py-2">
      <h2 id={id} data-slot="section-title" className="font-semibold">
        {children}
      </h2>
    </div>
  );
}

export type SettingsPanelForm = {
  current: ManageSettings;
  errors: Partial<Record<keyof ManageSettings, string>>;
  changeSetting: (
    section: ManageSection,
    key: keyof ManageSettings,
    value: string,
  ) => void;
  saveSection: (section: ManageSection) => Promise<void>;
  clearDraft: (section: ManageSection) => void;
};
