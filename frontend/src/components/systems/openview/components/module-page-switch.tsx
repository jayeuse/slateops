"use client";

import { useId } from "react";
import Link from "next/link";
import type { Route } from "next";

import { cn } from "@/lib/utils";
import { MovingPill } from "@/components/ui/moving-pill";
import { PillLabel } from "@/components/ui/pill-label";
import {
  linkTabsListClass as list,
  linkTabsTriggerClass as trigger,
} from "@/components/ui/link-tabs";

/**
 * The module page's views, Records, Reports (DC1), module sheets
 * (docs/specs/sheets.md P2), and manager-only Automations
 * (docs/specs/automations-calculated-fields-ui.md section 1). They are links:
 * each view has its own address. On a phone they sit under the title (DC12).
 */
export function ModulePageSwitch({
  moduleName,
  view,
  recordsHref,
  reportsHref,
  sheetsHref,
  automationsHref,
}: {
  moduleName: string;
  view: "records" | "reports" | "sheets" | "automations";
  recordsHref: string;
  reportsHref: string;
  sheetsHref: string;
  automationsHref?: string;
}) {
  const pillId = useId();
  const tab = (label: string, href: string, current: boolean) => (
    <Link
      href={href as Route}
      scroll={false}
      aria-current={current ? "page" : undefined}
      data-slot="tabs-trigger"
      data-active={current ? "" : undefined}
      className={trigger}
    >
      {current ? <MovingPill id={pillId} slot="tabs-indicator" /> : null}
      <PillLabel>{label}</PillLabel>
    </Link>
  );
  return (
    <nav
      aria-label={`${moduleName} page`}
      data-slot="tabs-list"
      className={cn(
        list,
        "shrink-0",
        automationsHref ? "max-sm:grid max-sm:grid-cols-2" : "max-sm:flex-wrap",
      )}
    >
      {tab("Records", recordsHref, view === "records")}
      {tab("Reports", reportsHref, view === "reports")}
      {tab("Sheets", sheetsHref, view === "sheets")}
      {automationsHref
        ? tab("Automations", automationsHref, view === "automations")
        : null}
    </nav>
  );
}
