import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  formatWorkspaceDateTime,
  type WorkspaceRegion,
} from "@/lib/date-time-display";
import type {
  ConfigurationHistory,
  ConfigurationSnapshot,
  MessageRevision,
} from "../contract/types";
import type { Message } from "../domain/view-model";

export function MessageHistoryFields({
  history,
  currentMessage,
  region,
}: {
  history: MessageRevision[];
  region: WorkspaceRegion | undefined;
  currentMessage?: Message;
}) {
  return (
    <div className="flex flex-col">
      {!history.length && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No saved edits for this message.</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
      {history.map((message, index) => (
        <article
          key={message.id}
          className="border-border flex min-h-11 flex-col gap-1 border-b py-2 xl:min-h-10"
        >
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-sm font-semibold">Version {index + 1}</h3>
            <span className="text-muted-foreground text-xs">
              {formatWorkspaceDateTime(message.created_at, region)}
            </span>
          </div>
          <p className="text-sm break-words whitespace-pre-wrap">
            {message.body}
          </p>
        </article>
      ))}
      {currentMessage && (
        <article className="border-border flex min-h-11 flex-col gap-1 border-b py-2 xl:min-h-10">
          <h3 className="text-sm font-semibold">Current message</h3>
          <p className="text-sm break-words whitespace-pre-wrap">
            {currentMessage.text}
          </p>
        </article>
      )}
    </div>
  );
}
export function ConfigurationHistoryFields({
  history,
  names,
  selectedId,
  region,
  disabled = false,
  onSelect,
}: {
  history: ConfigurationHistory[];
  names: Record<string, string>;
  selectedId: string;
  region: WorkspaceRegion | undefined;
  disabled?: boolean;
  onSelect: (entry: ConfigurationHistory) => void;
}) {
  return (
    <>
      <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
        Saved changes
      </h3>
      {!history.length && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No configuration changes yet.</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
      {history.map((entry) => (
        <article key={entry.id} className="border-border border-b">
          <button
            type="button"
            aria-pressed={selectedId === entry.id}
            disabled={disabled}
            onClick={() => onSelect(entry)}
            className="hover:bg-muted aria-[pressed=true]:bg-accent aria-[pressed=true]:text-accent-foreground focus-visible:ring-ring flex min-h-11 w-full flex-col gap-x-3 gap-y-1 px-3 py-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 xl:min-h-10 xl:flex-row xl:items-center"
          >
            <span className="shrink-0 font-medium">
              Changed {entry.scope.kind} settings
            </span>
            <span className="flex min-w-0 items-center gap-3 xl:flex-1">
              <span className="text-muted-foreground min-w-0 truncate text-xs">
                {names[entry.actor_id] ?? "Unavailable person"}
              </span>
              <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                {formatWorkspaceDateTime(entry.created_at, region)}
              </span>
            </span>
          </button>
        </article>
      ))}
    </>
  );
}
export function RetentionPreviewFields({
  days,
  setDays,
  onPreview,
  disabled,
  inherited,
  previewReason,
}: {
  days: number;
  setDays: (days: number) => void;
  /** Why Preview impact cannot run yet, when the user can fix it. */
  previewReason?: string;
  onPreview: () => void;
  disabled: boolean;
  inherited?: boolean;
}) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="tools-retention-days">
          Retention days (0 keeps everything)
        </FieldLabel>
        <Input
          id="tools-retention-days"
          type="number"
          min={0}
          className="max-w-[120px]"
          value={days}
          disabled={inherited}
          onChange={(event) => setDays(Number(event.target.value))}
        />
        <FieldDescription>0 keeps everything.</FieldDescription>
      </Field>
      <div className="flex flex-wrap gap-2">
        <DisabledReason reason={previewReason}>
          <Button variant="outline" disabled={disabled} onClick={onPreview}>
            Preview impact
          </Button>
        </DisabledReason>
      </div>
    </>
  );
}
export function ConfigurationChanges({
  before,
  after,
  names,
}: {
  before: ConfigurationSnapshot;
  after: ConfigurationSnapshot;
  names: Record<string, string>;
}) {
  const rows: { key: string; before: unknown; after: unknown }[] = [];
  for (const key of new Set([
    ...Object.keys(before.settings),
    ...Object.keys(after.settings),
  ]) as Set<keyof ConfigurationSnapshot["settings"]>) {
    if (
      JSON.stringify(before.settings[key]) !==
      JSON.stringify(after.settings[key])
    )
      rows.push({
        key,
        before: before.settings[key],
        after: after.settings[key],
      });
  }
  for (const key of [
    "capabilities",
    "setting_locks",
    "capability_locks",
    "dm_rule",
  ] as const)
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
      rows.push({ key, before: before[key], after: after[key] });
  function readable(value: unknown): string {
    if (value === undefined) return "Inherited";
    if (typeof value === "string") return names[value] ?? value;
    if (typeof value === "boolean") return value ? "Enabled" : "Disabled";
    if (Array.isArray(value))
      return value.length ? value.map(readable).join(", ") : "None";
    if (value && typeof value === "object")
      return Object.entries(value)
        .map(([key, item]) => `${key.replaceAll("_", " ")}: ${readable(item)}`)
        .join("; ");
    return String(value);
  }
  return rows.length ? (
    <dl className="flex flex-col">
      {rows.map((row) => (
        <div
          key={row.key}
          className="border-border grid grid-cols-1 gap-1 border-b py-2 text-sm sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4"
        >
          <dt className="text-muted-foreground font-medium">
            {row.key.replaceAll("_", " ")}
          </dt>
          <dd className="break-words">
            {readable(row.before)} → {readable(row.after)}
          </dd>
        </div>
      ))}
    </dl>
  ) : (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No changed overrides or locks.</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}
