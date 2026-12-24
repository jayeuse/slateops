"use client";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";

/** Only a disclosure preference is persisted; never a draft or authority. */
export function SettingsAdvanced({
  storageKey,
  count,
  children,
  searching = false,
}: {
  storageKey: string;
  count: number;
  children: ReactNode;
  searching?: boolean;
}) {
  const [open, setOpen] = useState(searching);
  useEffect(() => {
    if (searching) {
      setOpen(true);
      return;
    }
    try {
      setOpen(localStorage.getItem(storageKey) === "true");
    } catch {
      /* Storage may be unavailable; disclosure remains usable in memory. */
    }
  }, [storageKey, searching]);
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        try {
          if (!searching) localStorage.setItem(storageKey, String(next));
        } catch {
          /* Saving settings does not depend on a layout preference. */
        }
      }}
      className="bg-popover border-card-edge rounded-container border shadow-xs"
    >
      <CollapsibleTrigger
        render={
          <Button
            variant="ghost"
            className="rounded-concentric flex w-full justify-start px-3 [--r-inset:0px] [--r-parent:var(--radius-container)]"
          />
        }
      >
        <ChevronRight
          aria-hidden="true"
          className={open ? "rotate-90" : undefined}
        />
        <span className="mr-auto">Advanced settings</span>
        {count > 0 && (
          <span className="text-muted-foreground text-xs font-normal">
            {count} changed
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-5 border-t p-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
