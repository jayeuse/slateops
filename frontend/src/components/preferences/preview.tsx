"use client";

import { Badge } from "@/components/ui/badge";
import { ReadError } from "@/components/ui/read-error";
import {
  formatWorkspaceDate,
  formatWorkspaceDateTime,
} from "@/lib/date-time-display";
import type { SettingsRegion } from "@/components/settings/hooks/use-settings-region";

/**
 * The Preferences Preview pane: shows today, now and an amount in the saved
 * formats, plus a small sample record reflecting the active look and text size.
 */
export function PreferencesPreview({ region }: { region: SettingsRegion }) {
  const now = new Date();
  const display = region.display;
  return (
    <aside
      aria-label="Preview"
      data-slot="card"
      className="bg-card shadow-card border-border rounded-container min-w-0 border text-sm xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain"
    >
      <div className="flex min-h-11 items-center px-4">
        <h2 data-slot="section-title" className="text-base font-semibold">
          Preview
        </h2>
      </div>
      <div className="px-4 pb-4">
        <section aria-labelledby="preview-formats">
          <h3 id="preview-formats" className="sr-only">
            Your formats
          </h3>
          {display ? (
            <dl className="divide-border divide-y text-sm">
              <FormatRow label="Today">
                {formatWorkspaceDate(now.toISOString(), display, {
                  weekday: "short",
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })}
              </FormatRow>
              <FormatRow label="Now">
                {formatWorkspaceDateTime(now.toISOString(), display, {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </FormatRow>
              {region.currency ? (
                <FormatRow label="Amount">
                  {new Intl.NumberFormat(display.locale, {
                    style: "currency",
                    currency: region.currency,
                  }).format(12500)}
                </FormatRow>
              ) : null}
            </dl>
          ) : (
            <span className="text-muted-foreground flex min-h-8 items-center text-sm">
              {region.state === "loading" ? "Loading formats…" : "Unavailable"}
            </span>
          )}
          {region.state === "failed" ? (
            <div className="mt-2">
              <ReadError
                message={
                  display
                    ? "Organization date settings could not be refreshed. Formats use the last loaded settings."
                    : "Organization date settings could not be loaded. Try again to format previews."
                }
                reference={region.reference}
                onRetry={region.retry}
              />
            </div>
          ) : null}
        </section>
        <section aria-label="Appearance preview" className="mt-3">
          <h3 className="text-foreground flex min-h-10 items-center text-sm font-semibold">
            Sample record
          </h3>
          <div className="bg-popover border-border rounded-concentric grid gap-2 border p-3 shadow-xs [--r-inset:16px] [--r-parent:var(--radius-container)]">
            <div className="flex flex-wrap items-center gap-2">
              <b className="font-semibold">Equipment request</b>
              <Badge variant="secondary">Open</Badge>
            </div>
            <p className="text-muted-foreground text-sm tabular-nums">
              REQ-1042, due{" "}
              {display
                ? formatWorkspaceDate("2026-10-30", display)
                : "Oct 30, 2026"}
            </p>
            {/* A sample of the primary button, not a control. */}
            <span
              aria-hidden="true"
              className="bg-primary text-primary-foreground inline-flex h-8 w-fit items-center rounded-lg px-3 text-sm font-semibold shadow-xs"
            >
              Approve
            </span>
          </div>
        </section>
      </div>
    </aside>
  );
}

function FormatRow({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-4 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">{children}</dd>
    </div>
  );
}
