import { useState } from "react";
import {
  Field,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import {
  formatWorkspaceDateTime,
  type WorkspaceRegion,
} from "@/lib/date-time-display";
import type { Person } from "../../shared/data/sample-people";
import type { Channel, Message } from "../domain/view-model";
import type { Report, Tombstone, Settings } from "../contract/types";

const rowLabelGrid =
  "grid min-w-0 gap-2 md:grid-cols-[11rem_minmax(0,1fr)] md:items-start md:gap-x-4";
const rowLabelText =
  "text-sm md:text-muted-foreground md:flex md:min-h-11 md:items-center xl:min-h-8";

export function ModerationFields({
  channels,
  people,
  messages,
  reports,
  removed,
  settings,
  moderationChannel,
  setModerationChannel,
  restrictedId,
  setRestrictedId,
  restrictionHours,
  setRestrictionHours,
  updateModeration,
  resolveReport,
  removeReportedMessage,
  restoreMessage,
  pending,
  region,
}: {
  channels: Channel[];
  people: Person[];
  messages: Message[];
  reports: Report[];
  removed: Tombstone[];
  settings?: Settings;
  moderationChannel: string;
  setModerationChannel: (id: string) => void;
  restrictedId: string;
  setRestrictedId: (id: string) => void;
  restrictionHours: number;
  setRestrictionHours: (hours: number) => void;
  updateModeration: (
    action: "restrict" | "clear" | "lock" | "slow",
    seconds?: number,
  ) => void;
  resolveReport: (id: string) => void;
  removeReportedMessage: (report: Report) => void;
  restoreMessage: (message: Tombstone) => void;
  pending: boolean;
  region: WorkspaceRegion | undefined;
}) {
  const [slow, setSlow] = useState<number | null>(null);
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
      <section
        aria-label="Reports and removed messages"
        data-slot="tool-pane"
        className="xl:border-border flex min-w-0 flex-col gap-4 p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
      >
        <section className="flex flex-col">
          <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
            Message reports
          </h3>
          {!reports.length && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No reported messages.</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )}
          {reports.map((report) => (
            <article
              key={report.id}
              className="border-border flex min-h-11 flex-wrap items-start gap-x-3 gap-y-2 border-b py-2 xl:min-h-10"
            >
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-sm leading-5">
                  <span className="font-medium">{report.reason}</span>
                  <span className="text-muted-foreground ml-2 text-xs">
                    {report.status}
                  </span>
                </p>
                <p className="text-muted-foreground text-xs break-words whitespace-pre-wrap">
                  {messages.find((message) => message.id === report.message_id)
                    ?.text ?? "Message unavailable"}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {report.status === "open" && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => resolveReport(report.id)}
                  >
                    Resolve report
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => removeReportedMessage(report)}
                >
                  Remove message recoverably
                </Button>
              </div>
            </article>
          ))}
        </section>
        <section className="flex flex-col">
          <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
            Recoverable messages
          </h3>
          {!removed.length && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No removed messages.</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )}
          {removed.map((message) => (
            <div
              key={message.id}
              data-slot="card"
              className="border-border flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b py-2 xl:min-h-10"
            >
              <div className="min-w-0 flex-1">
                <p data-slot="card-title" className="text-sm font-medium">
                  {people.find((person) => person.id === message.author_id)
                    ?.name ?? "Unavailable person"}
                </p>
                <p className="text-muted-foreground text-xs">
                  Message removed ·{" "}
                  {formatWorkspaceDateTime(message.created_at, region)}
                </p>
              </div>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => restoreMessage(message)}
              >
                Restore message
              </Button>
            </div>
          ))}
        </section>
      </section>
      <section
        aria-label="Posting and channel controls"
        data-slot="tool-pane"
        className="border-border flex min-w-0 flex-col gap-5 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
      >
        <FieldSet disabled={pending} className="flex flex-col gap-3">
          <FieldLegend className="text-sm font-semibold">
            Limit posting
          </FieldLegend>
          <Field className={rowLabelGrid}>
            <FieldLabel
              htmlFor="tools-moderation-channel"
              className={rowLabelText}
            >
              Moderation channel
            </FieldLabel>
            <NativeSelect
              id="tools-moderation-channel"
              className="w-full"
              value={moderationChannel}
              onChange={(event) => setModerationChannel(event.target.value)}
            >
              {channels.map((channel) => (
                <NativeSelectOption key={channel.id} value={channel.id}>
                  #{channel.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field className={rowLabelGrid}>
            <FieldLabel
              htmlFor="tools-restricted-person"
              className={rowLabelText}
            >
              Restrict person
            </FieldLabel>
            <NativeSelect
              id="tools-restricted-person"
              className="w-full"
              value={restrictedId}
              onChange={(event) => setRestrictedId(event.target.value)}
            >
              <NativeSelectOption value="">Select a person</NativeSelectOption>
              {people.map((person) => (
                <NativeSelectOption key={person.id} value={person.id}>
                  {person.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field className={rowLabelGrid}>
            <FieldLabel
              htmlFor="tools-restriction-hours"
              className={rowLabelText}
            >
              Restriction hours
            </FieldLabel>
            <Input
              id="tools-restriction-hours"
              type="number"
              min={1}
              max={8760}
              className="max-w-[120px]"
              value={restrictionHours}
              onChange={(event) =>
                setRestrictionHours(Number(event.target.value))
              }
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => updateModeration("restrict")}
            >
              Restrict posting
            </Button>
            <Button variant="outline" onClick={() => updateModeration("clear")}>
              Clear restrictions
            </Button>
          </div>
        </FieldSet>
        <Separator />
        <FieldSet disabled={pending} className="flex flex-col gap-3">
          <FieldLegend className="text-sm font-semibold">Channel</FieldLegend>
          <Field className={rowLabelGrid}>
            <FieldLabel htmlFor="tools-slow-mode" className={rowLabelText}>
              Slow mode (seconds)
            </FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="tools-slow-mode"
                type="number"
                min={0}
                className="max-w-[120px]"
                value={slow ?? settings?.slow_mode_seconds ?? 0}
                onChange={(event) => setSlow(Number(event.target.value))}
              />
              <Button
                variant="outline"
                disabled={!settings}
                onClick={() =>
                  updateModeration(
                    "slow",
                    slow ?? settings?.slow_mode_seconds ?? 0,
                  )
                }
              >
                Save slow mode
              </Button>
            </div>
          </Field>
          <div className={rowLabelGrid}>
            <span className={rowLabelText}>Posting</span>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!settings}
                onClick={() => updateModeration("lock")}
              >
                {settings?.locked ? "Unlock channel" : "Lock channel"}
              </Button>
            </div>
          </div>
        </FieldSet>
      </section>
    </div>
  );
}
