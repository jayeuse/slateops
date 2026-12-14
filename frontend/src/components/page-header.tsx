import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

export function PageHeader({
  title,
  description,
  actions,
  leading,
  badges,
  className,
  titleLoading = false,
}: {
  /** Ignored while `titleLoading`. */
  title: string;
  /** The title is data still on its way: a bar holds the heading's line. */
  titleLoading?: boolean;
  description?: ReactNode;
  actions?: ReactNode;
  /** A mark before the title, such as a department's color. */
  leading?: ReactNode;
  /** Chips after the title, on its line (a level, a state). */
  badges?: ReactNode;
  className?: string;
}) {
  const heading = titleLoading ? (
    // The invisible character gives the bar the heading's real line height.
    <h1
      data-slot="page-title"
      aria-hidden="true"
      className="relative text-2xl leading-tight sm:text-[1.875rem]"
    >
      <span className="invisible">&nbsp;</span>
      <span className="absolute inset-x-0 inset-y-1 block">
        <Skeleton className="h-full w-64 max-w-full" />
      </span>
    </h1>
  ) : (
    <h1
      data-slot="page-title"
      className={cn(
        "text-2xl leading-tight font-bold tracking-[-0.025em] sm:text-[1.875rem]",
        // Beside a mark or chips the title shares its line: on phones it
        // wraps rather than cut a long name (Boards BR31); from 640px the
        // line has room and truncates.
        (leading || badges) && "min-w-0 wrap-anywhere sm:truncate",
      )}
    >
      {title}
    </h1>
  );
  return (
    <div
      className={cn(
        "mb-7 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      <div className={cn((leading || badges) && "min-w-0")}>
        {leading || badges ? (
          // On phones a long title wraps, so the row aligns to its start and
          // the mark and chips sit on the title's first line (30px).
          <div className="flex min-w-0 items-center gap-2 max-sm:items-start">
            {leading ? (
              <span className="flex shrink-0 items-center max-sm:h-[1.875rem]">
                {leading}
              </span>
            ) : null}
            {heading}
            {badges ? (
              <span className="flex shrink-0 items-center gap-2 max-sm:h-[1.875rem]">
                {badges}
              </span>
            ) : null}
          </div>
        ) : (
          heading
        )}
        {description && (
          <p className="text-muted-foreground mt-2 max-w-2xl text-sm leading-6">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>
      )}
    </div>
  );
}
