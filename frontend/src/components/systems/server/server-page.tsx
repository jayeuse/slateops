import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The frame of one server view: its title, and a body that scrolls alone from
 * 1280px, because the shell itself never scrolls there. A view with its own
 * scrolling panes passes `fill`.
 */
export function ServerPage({
  title,
  actions,
  fill = false,
  children,
}: {
  title: string;
  actions?: ReactNode;
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="manage-ui slim-ui flex min-w-0 flex-1 flex-col gap-4 xl:h-full xl:min-h-0">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          {title}
        </h1>
        {actions}
      </header>
      <div
        data-slot="server-page-body"
        className={cn(
          "flex min-w-0 flex-col gap-4",
          fill ? "flex-1 xl:min-h-0" : "manage-scroll",
        )}
      >
        {children}
      </div>
    </div>
  );
}
