import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { datetimeOffsets, formatWorkspaceDateTime } from "@/lib/date-time";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import type { ThreadPatch, Settings, Schedule } from "../contract/types";
import type { Thread } from "../domain/view-model";

export type ThreadDraft = ThreadPatch & { followed: boolean };

/** Below xl the details sit under the list, so a chosen row brings them into view. */
export function revealDetailsHeading(heading: HTMLElement | null) {
  if (!heading) return;
  if (window.matchMedia("(min-width: 1280px)").matches) return;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({
    block: "start",
    behavior:
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.dataset.motion === "reduced"
        ? "auto"
        : "smooth",
  });
}
export function ThreadSettingsFields({
  thread,
  meta,
  setMeta,
  setDirty,
  settings,
}: {
  thread: Thread | undefined;
  meta: ThreadDraft;
  setMeta: Dispatch<SetStateAction<ThreadDraft>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  settings?: Settings;
}) {
  if (!thread)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Thread no longer exists.</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="flex flex-col gap-3">
      <Field className="grid min-w-0 gap-2 md:grid-cols-[11rem_minmax(0,1fr)] md:items-start md:gap-x-4">
        <FieldLabel
          htmlFor="tools-thread-name"
          className="md:text-muted-foreground text-sm md:flex md:min-h-11 md:items-center xl:min-h-8"
        >
          Thread name
        </FieldLabel>
        <Input
          id="tools-thread-name"
          value={meta.name ?? ""}
          onChange={(event) => {
            setMeta({ ...meta, name: event.target.value });
            setDirty(true);
          }}
        />
      </Field>
      <div className="flex flex-col">
        {(["locked", "resolved", "archived", "followed"] as const).map(
          (key) => (
            <Field
              key={key}
              className="border-border min-h-11 flex-row items-center gap-2 border-b py-1 xl:min-h-8"
            >
              <Checkbox
                id={`tools-thread-${key}`}
                checked={meta[key] ?? false}
                onCheckedChange={(checked) => {
                  setMeta({ ...meta, [key]: checked });
                  setDirty(true);
                }}
              />
              <FieldLabel
                htmlFor={`tools-thread-${key}`}
                className="flex min-h-11 flex-1 items-center font-normal xl:min-h-8"
              >
                {key === "followed"
                  ? "Follow thread"
                  : key[0].toUpperCase() + key.slice(1)}
              </FieldLabel>
            </Field>
          ),
        )}
      </div>
      {settings && (
        <p className="text-muted-foreground text-xs">
          Channel defaults: auto-archive {settings.auto_archive_days || "off"};
          branches {settings.thread_branches}.
        </p>
      )}
    </div>
  );
}
export function MessageReportFields({
  messageText,
  reason,
  setReason,
  setDirty,
}: {
  messageText?: string;
  reason: string;
  setReason: Dispatch<SetStateAction<string>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground text-xs font-medium">
          Reported message
        </p>
        <blockquote className="border-border border-l-2 py-1 pl-3 text-sm break-words whitespace-pre-wrap">
          {messageText ?? "Message unavailable"}
        </blockquote>
      </div>
      <Field>
        <FieldLabel htmlFor="tools-report-reason">Reason</FieldLabel>
        <Textarea
          id="tools-report-reason"
          className="min-h-24"
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setDirty(true);
          }}
        />
      </Field>
    </div>
  );
}
export function OutboxFields({
  schedules,
  selectedSchedule,
  creatingSchedule,
  onSelectSchedule,
  channelNames,
  text,
  setText,
  sendAt,
  setSendAt,
  timeUnchanged,
  utcOffset,
  setUtcOffset,
  dirty,
  setDirty,
  preview,
  setPreview,
  onSendNow,
  sendingNow = false,
  onCancelSchedule,
}: {
  schedules: Schedule[];
  selectedSchedule?: Schedule;
  creatingSchedule: boolean;
  onSelectSchedule: (schedule: Schedule) => void;
  channelNames: Record<string, string>;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  sendAt: string;
  setSendAt: Dispatch<SetStateAction<string>>;
  timeUnchanged: boolean;
  utcOffset: string;
  setUtcOffset: Dispatch<SetStateAction<string>>;
  dirty: boolean;
  setDirty: Dispatch<SetStateAction<boolean>>;
  preview: boolean;
  setPreview: Dispatch<SetStateAction<boolean>>;
  onSendNow: () => void;
  /** The selected schedule's send-now request is running (TASK-0061). */
  sendingNow?: boolean;
  onCancelSchedule: (id: string) => void;
}) {
  const region = useWorkspaceDisplayRegion();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [revealToken, setRevealToken] = useState(0);
  useEffect(() => {
    if (!revealToken) return;
    revealDetailsHeading(headingRef.current);
  }, [revealToken]);
  const timestamp = (value: string) =>
    region ? formatWorkspaceDateTime(value, region) : value;
  const statusText = (schedule: Schedule) =>
    `${schedule.status}${schedule.failure_code ? ` · ${schedule.failure_code.replaceAll("_", " ")}` : ""}`;
  const offsets =
    timeUnchanged || !region ? [] : datetimeOffsets(sendAt, region.timezone);
  const selectedChannel = selectedSchedule
    ? channelNames[selectedSchedule.request.conversation_id]
    : undefined;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
      <section
        aria-label="Waiting to send"
        data-slot="tool-pane"
        className="xl:border-border flex min-w-0 flex-col p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
      >
        <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
          Waiting to send
        </h3>
        {!schedules.length && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No scheduled messages.</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
        {schedules.map((schedule) => {
          const isSelected = selectedSchedule?.id === schedule.id;
          const roomName = channelNames[schedule.request.conversation_id];
          const sentAt = timestamp(schedule.request.send_at);
          const status = statusText(schedule);
          return (
            <button
              key={schedule.id}
              type="button"
              aria-pressed={isSelected}
              aria-label={[
                `Edit scheduled message: ${schedule.request.body}`,
                ...(roomName ? [`#${roomName}`] : []),
                sentAt,
                status,
              ].join(", ")}
              disabled={dirty || !region}
              onClick={() => {
                onSelectSchedule(schedule);
                setRevealToken((value) => value + 1);
              }}
              className="border-border hover:bg-muted aria-[pressed=true]:bg-accent aria-[pressed=true]:text-accent-foreground focus-visible:ring-ring flex min-h-11 w-full flex-col gap-x-3 gap-y-1 border-b px-3 py-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 xl:min-h-10 xl:flex-row xl:items-center"
            >
              <span className="flex items-center justify-between gap-3 xl:contents">
                <span className="shrink-0 font-medium">{sentAt}</span>
                <span className="text-muted-foreground shrink-0 text-xs xl:order-last">
                  {status}
                </span>
              </span>
              <span className="text-muted-foreground min-w-0 flex-1 truncate xl:order-2">
                {roomName ? `#${roomName} · ` : ""}
                {schedule.request.body}
              </span>
            </button>
          );
        })}
      </section>
      <section
        aria-label="Scheduled message details"
        data-slot="tool-pane"
        className="border-border flex min-w-0 flex-col gap-4 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
      >
        {!selectedSchedule && !creatingSchedule ? (
          <p className="text-muted-foreground text-sm">
            Choose a scheduled message on the left to review, edit, send now, or
            cancel it.
          </p>
        ) : (
          <>
            <h3
              ref={headingRef}
              tabIndex={-1}
              data-slot="section-title"
              className="text-sm font-semibold outline-none"
            >
              {selectedSchedule
                ? selectedChannel
                  ? `#${selectedChannel}`
                  : "Scheduled message"
                : "New scheduled message"}
            </h3>
            {selectedSchedule && (
              <p className="text-muted-foreground text-sm">
                Status: {selectedSchedule.status}
                {selectedSchedule.failure_code
                  ? ` · Reason: ${selectedSchedule.failure_code.replaceAll("_", " ")}`
                  : ""}
              </p>
            )}
            <Field>
              <FieldLabel htmlFor="tools-scheduled-message">
                Scheduled message
              </FieldLabel>
              <Textarea
                id="tools-scheduled-message"
                className="min-h-24"
                value={text}
                disabled={
                  !!selectedSchedule && selectedSchedule.status !== "pending"
                }
                onChange={(event) => {
                  setText(event.target.value);
                  setDirty(true);
                  setPreview(false);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="tools-scheduled-time">
                Scheduled time
              </FieldLabel>
              <Input
                id="tools-scheduled-time"
                type="datetime-local"
                className="max-w-[220px]"
                value={sendAt}
                disabled={
                  !!selectedSchedule && selectedSchedule.status !== "pending"
                }
                onChange={(event) => {
                  setSendAt(event.target.value);
                  setUtcOffset("");
                  setDirty(true);
                  setPreview(false);
                }}
              />
              <FieldDescription>
                {region
                  ? `${region.timezone}, from your regional settings.`
                  : "Loading regional settings…"}
              </FieldDescription>
            </Field>
            {offsets.length > 1 && (
              <Field>
                <FieldLabel htmlFor="tools-scheduled-offset">
                  Scheduled UTC offset
                </FieldLabel>
                <NativeSelect
                  id="tools-scheduled-offset"
                  className="max-w-[220px]"
                  required
                  value={utcOffset}
                  disabled={
                    !!selectedSchedule && selectedSchedule.status !== "pending"
                  }
                  onChange={(event) => {
                    setUtcOffset(event.target.value);
                    setDirty(true);
                    setPreview(false);
                  }}
                >
                  <NativeSelectOption value="">
                    Choose offset
                  </NativeSelectOption>
                  {offsets.map((offset) => (
                    <NativeSelectOption key={offset} value={offset}>
                      {offset}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {/* TASK-0061 rules 2 and 6. */}
              <DisabledReason
                stable
                reason={
                  !selectedSchedule
                    ? "Save the schedule first."
                    : selectedSchedule.status !== "pending"
                      ? "This message is no longer scheduled."
                      : dirty
                        ? "Save your changes first."
                        : !region
                          ? "Wait for your regional settings to load."
                          : null
                }
              >
                <Button
                  variant="outline"
                  disabled={
                    dirty ||
                    !region ||
                    !selectedSchedule ||
                    selectedSchedule.status !== "pending"
                  }
                  onClick={() => setPreview(true)}
                >
                  Send message now
                </Button>
              </DisabledReason>
              <Button
                variant="outline"
                disabled={dirty || !selectedSchedule}
                onClick={() => setPreview(true)}
              >
                Preview scheduled message
              </Button>
              <Button
                variant="outline"
                disabled={
                  dirty ||
                  !selectedSchedule ||
                  selectedSchedule.status !== "pending"
                }
                onClick={() => {
                  if (selectedSchedule) onCancelSchedule(selectedSchedule.id);
                }}
              >
                Cancel scheduled message
              </Button>
            </div>
            {dirty && <Alert>Save your changes before previewing.</Alert>}
            {preview && selectedSchedule && (
              <Card className="bg-popover w-full shadow-xs">
                <CardHeader>
                  <CardTitle>Scheduled message preview</CardTitle>
                  <CardDescription>
                    {timestamp(selectedSchedule.request.send_at)}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <p>{selectedSchedule.request.body}</p>
                  <Separator />
                  {/* TASK-0061 rules 2, 4 and 6. */}
                  <div className="flex flex-wrap gap-2">
                    <DisabledReason
                      stable
                      reason={
                        !sendingNow && selectedSchedule.status !== "pending"
                          ? "This message is no longer scheduled."
                          : null
                      }
                    >
                      <Button
                        pending={sendingNow}
                        pendingLabel="Sending now…"
                        disabled={selectedSchedule.status !== "pending"}
                        onClick={onSendNow}
                      >
                        Send this message now
                      </Button>
                    </DisabledReason>
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </section>
    </div>
  );
}
