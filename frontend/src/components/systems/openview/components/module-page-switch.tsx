"use client";

import Link from "next/link";
import type { Route } from "next";

import { cn } from "@/lib/utils";
import { PillLabel } from "@/components/ui/pill-label";
import {
  linkTabsIndicatorClass as indicator,
  linkTabsListClass as list,
  linkTabsTriggerClass as trigger,
} from "@/components/ui/link-tabs";

/**
 * The module page's views, Records, Reports (DC1), module sheets
 * (docs/specs/sheets.md P2), and manager-only Automations
 * (docs/specs/automations-calculated-fields-ui.md section 1), with their
 * counts. They are links: each view has its own address. On a phone they sit
 * under the title (DC12).
 */
export function ModulePageSwitch({
  moduleName,
  view,
  recordsHref,
  reportsHref,
  sheetsHref,
  automationsHref,
  recordCount,
  reportCount,
  sheetCount,
  automationsCount = null,
}: {
  moduleName: string;
  view: "records" | "reports" | "sheets" | "automations";
  recordsHref: string;
  reportsHref: string;
  sheetsHref: string;
  automationsHref?: string;
  recordCount: number | null;
  reportCount: number | null;
  sheetCount: number | null;
  automationsCount?: number | null;
}) {
  const count = (value: number | null, reserveWhenNull: boolean) =>
    value === null ? (
      reserveWhenNull ? (
        <span aria-hidden="true" className="inline-block w-[2ch] shrink-0" />
      ) : null
    ) : (
      <span
        className={cn(
          "text-muted-foreground font-normal tabular-nums",
          reserveWhenNull && "inline-block min-w-[2ch] text-center",
        )}
      >
        {value}
      </span>
    );
  const tab = (
    label: string,
    href: string,
    value: number | null,
    current: boolean,
    reserveWhenNull = false,
  ) => (
    <Link
      href={href as Route}
      scroll={false}
      aria-current={current ? "page" : undefined}
      data-slot="tabs-trigger"
      data-active={current ? "" : undefined}
      className={trigger}
    >
      {current ? (
        <span
          aria-hidden="true"
          data-slot="tabs-indicator"
          className={indicator}
        />
      ) : null}
      <PillLabel>{label}</PillLabel> {count(value, reserveWhenNull)}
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
      {tab("Records", recordsHref, recordCount, view === "records")}
      {tab("Reports", reportsHref, reportCount, view === "reports")}
      {/* A sheet count of 0 shows no number, as the record's Sheets tab. */}
      {tab("Sheets", sheetsHref, sheetCount || null, view === "sheets")}
      {automationsHref
        ? tab(
            "Automations",
            automationsHref,
            automationsCount,
            view === "automations",
            true,
          )
        : null}
    </nav>
  );
}
