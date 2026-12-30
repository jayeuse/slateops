"use client";

import { useId, type ReactNode } from "react";
import { useAdmittedWorkspaceScope } from "@/components/systems/shared/runtime/workspace-identity";
import { cn } from "@/lib/utils";

/**
 * The page frame for Account settings and Preferences: in the shell it
 * cancels the vertical padding of #main-content from 1280px and fills the
 * viewport below the header; without an organization it fills the viewport
 * below "Your organizations". The shell gets no pathname branch.
 */
export function SettingsFrame({ children }: { children: ReactNode }) {
  const inShell = useAdmittedWorkspaceScope() !== null;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-4 xl:min-h-0 xl:overflow-hidden",
        inShell
          ? "xl:-mb-7 xl:flex-1 xl:py-3 xl:first:-mt-7"
          : "xl:h-[calc(100dvh-7.25rem)]",
      )}
    >
      {children}
    </div>
  );
}

/** One named group (Appearance, Regional) with its anchor. */
export function SettingsSection({
  id,
  title,
  end,
  children,
}: {
  /** The anchor (`/preferences#look`). */
  id: string;
  title: string;
  /** Beside the title: the shared preference status. */
  end?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className="border-border min-w-0 scroll-mt-2 border-b py-4 last:border-b-0"
    >
      <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {/* Focusable by script: a closed dialog returns focus here when its
            opener cannot take it (focusReturn). */}
        <h2
          id={titleId}
          tabIndex={-1}
          data-slot="section-title"
          className="text-base font-semibold outline-none"
        >
          {title}
        </h2>
        {end}
      </div>
      <div className="grid min-w-0 gap-2">{children}</div>
    </section>
  );
}

/**
 * Where a closed dialog returns focus: its opener while it can take focus,
 * otherwise the heading of the group it belongs to, never the page body.
 */
export function focusReturn(
  opener: HTMLButtonElement | null,
  sectionId: string,
): () => HTMLElement | false {
  return () =>
    opener?.isConnected && !opener.disabled
      ? opener
      : (document.querySelector<HTMLElement>(`#${sectionId} h2`) ?? false);
}

/** A plain value with a quiet action at the right (Email, Password, Two-step). */
export function FactValue({
  children,
  action,
}: {
  children: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 xl:min-h-8">
      <span className="min-w-0 flex-1 break-words">{children}</span>
      {action}
    </div>
  );
}
