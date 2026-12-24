"use client";

import { FieldErrorText } from "@/components/ui/field";
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FileText, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { WorkspaceRegion } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import { fieldsFirstPageOptions } from "../../openview/adapters/openview-queries";
import {
  platformSearchOptions,
  type PlatformSearchItem,
} from "../../platform/adapters/platform-search-api";
import {
  kanbanErrorMessage,
  readKanbanRecordValues,
} from "../adapters/board-kanban-api";
import {
  defaultCardDates,
  recordDateChoices,
  shortDate,
  type RecordDateChoice,
} from "../domain/kanban";
import { useErrorText } from "@/lib/use-error-text";
import { ErrorReference } from "@/components/ui/error-reference";

/** "Sync to other": the current tab's new item joins the checked tabs too. */
export function SyncToOther({
  id,
  gantt,
  onGanttChange,
  calendarId,
  calendar = false,
  onCalendarChange,
}: {
  id: string;
  gantt: boolean;
  onGanttChange: (checked: boolean) => void;
  calendarId?: string;
  calendar?: boolean;
  onCalendarChange?: (checked: boolean) => void;
}) {
  const box = (
    inputId: string,
    label: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ) => (
    <label
      htmlFor={inputId}
      className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm xl:min-h-8"
    >
      <input
        id={inputId}
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span
        aria-hidden="true"
        className={cn(
          "peer-focus-visible:outline-ring grid size-4 shrink-0 place-items-center rounded-sm border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-input",
        )}
      >
        <Check className={cn("size-3.5", !checked && "invisible")} />
      </span>
      {label}
    </label>
  );
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="text-muted-foreground text-xs">Sync to other</legend>
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-x-4">
        {box(id, "Gantt", gantt, onGanttChange)}
        {onCalendarChange && calendarId
          ? box(calendarId, "Calendar", calendar, onCalendarChange)
          : null}
      </div>
    </fieldset>
  );
}

/**
 * Add a card (BR62), the Trello way: a title adds an objective; Find a
 * record searches the modules the person reads and adds a record card,
 * whose start and due come from the record's dates (BR63).
 */
export function KanbanComposer({
  stageName,
  region,
  onAddObjective,
  onAddRecord,
  onClose,
}: {
  stageName: string;
  region: WorkspaceRegion;
  onAddObjective: (
    title: string,
    tabs: {
      inGantt: boolean;
      inCalendar: boolean;
      startOn: string | null;
      dueOn: string | null;
    },
  ) => Promise<void>;
  onAddRecord: (input: {
    recordId: string;
    startOn: string | null;
    dueOn: string | null;
    inGantt: boolean;
    inCalendar: boolean;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"title" | "find">("title");
  const [title, setTitle] = useState("");
  const [syncGantt, setSyncGantt] = useState(false);
  const [syncCalendar, setSyncCalendar] = useState(false);
  const [start, setStart] = useState("");
  const [due, setDue] = useState("");
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? null;
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const syncId = useId();
  const calendarId = useId();
  const startId = useId();
  const dueId = useId();
  const dateNoteId = useId();

  const startOn = syncCalendar ? start || null : null;
  const dueOn = syncCalendar ? due || null : null;
  const datesInvalid =
    syncCalendar && startOn !== null && dueOn !== null && startOn > dueOn;
  const calendarNeedsDate = syncCalendar && startOn === null && dueOn === null;

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(kanbanErrorMessage(failure), failure);
      return false;
    } finally {
      setPending(false);
    }
  }

  async function addTitle() {
    const next = title.trim();
    if (!next || pending || datesInvalid || calendarNeedsDate) return;
    // The composer stays open for the next card, with focus in the title
    // (Add card was clicked, or Enter pressed).
    if (
      await run(() =>
        onAddObjective(next, {
          inGantt: syncGantt,
          inCalendar: syncCalendar,
          startOn,
          dueOn,
        }),
      )
    ) {
      setTitle("");
      setSyncGantt(false);
      setSyncCalendar(false);
      setStart("");
      setDue("");
      titleRef.current?.focus();
    }
  }

  const errorLine = error ? (
    <div>
      <p role="alert" className="text-danger-text text-xs">
        {error}
      </p>
      <ErrorReference id={errorFailure?.reference} />
    </div>
  ) : null;
  const syncField = (
    <SyncToOther
      id={syncId}
      gantt={syncGantt}
      onGanttChange={setSyncGantt}
      calendarId={calendarId}
      calendar={syncCalendar}
      onCalendarChange={setSyncCalendar}
    />
  );
  if (mode === "find")
    return (
      <RecordFinder
        stageName={stageName}
        region={region}
        pending={pending}
        error={errorLine}
        sync={syncField}
        calendarRequired={syncCalendar}
        onBack={() => {
          setError(null);
          setMode("title");
        }}
        onAdd={async (input) => {
          if (
            await run(() =>
              onAddRecord({
                ...input,
                inGantt: syncGantt,
                inCalendar: syncCalendar,
              }),
            )
          ) {
            setSyncGantt(false);
            setSyncCalendar(false);
            setStart("");
            setDue("");
            setMode("title");
          }
        }}
      />
    );
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void addTitle();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <Textarea
        ref={titleRef}
        autoFocus
        aria-label="Card title"
        placeholder="Card title"
        value={title}
        maxLength={200}
        // Read-only, not disabled, while a card is added: disabling the
        // focused title would drop focus to the page, and with it the next
        // title and Escape.
        readOnly={pending}
        className="min-h-14 resize-none"
        onChange={(event) => setTitle(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void addTitle();
          }
        }}
      />
      {syncField}
      {syncCalendar ? (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2">
            <label htmlFor={startId} className="text-muted-foreground text-xs">
              Start
            </label>
            <Input
              id={startId}
              type="date"
              value={start}
              disabled={pending}
              aria-describedby={datesInvalid ? dateNoteId : undefined}
              aria-invalid={datesInvalid || undefined}
              onChange={(event) => setStart(event.currentTarget.value)}
            />
          </div>
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2">
            <label htmlFor={dueId} className="text-muted-foreground text-xs">
              Due
            </label>
            <Input
              id={dueId}
              type="date"
              value={due}
              disabled={pending}
              aria-describedby={datesInvalid ? dateNoteId : undefined}
              aria-invalid={datesInvalid || undefined}
              onChange={(event) => setDue(event.currentTarget.value)}
            />
          </div>
          {datesInvalid ? (
            <FieldErrorText id={dateNoteId}>
              The start must not be after the due date.
            </FieldErrorText>
          ) : calendarNeedsDate ? (
            <p className="text-muted-foreground text-xs">
              Add a start or due date before syncing to Calendar.
            </p>
          ) : null}
        </div>
      ) : null}
      {errorLine}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <DisabledReason
          reason={
            pending
              ? null
              : !title.trim()
                ? "Type a title first."
                : datesInvalid
                  ? "The start must not be after the due date."
                  : calendarNeedsDate
                    ? "Add a start or due date before syncing to Calendar."
                    : null
          }
          reasonId={!pending && datesInvalid ? dateNoteId : undefined}
          stable
        >
          <Button
            type="submit"
            disabled={datesInvalid || calendarNeedsDate}
            pending={pending}
            pendingLabel="Adding…"
          >
            Add card
          </Button>
        </DisabledReason>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close without adding"
          disabled={pending}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={pending}
          onClick={() => setMode("find")}
        >
          <Search aria-hidden="true" />
          Find a record
        </Button>
      </div>
    </form>
  );
}

export function RecordFinder({
  stageName,
  region,
  pending,
  error,
  sync,
  calendarRequired = false,
  onBack,
  onAdd,
  submitLabel = "Add card",
}: {
  stageName: string;
  region: WorkspaceRegion;
  pending: boolean;
  error: React.ReactNode;
  sync?: React.ReactNode;
  calendarRequired?: boolean;
  onBack: () => void;
  onAdd: (input: {
    recordId: string;
    startOn: string | null;
    dueOn: string | null;
  }) => Promise<void>;
  submitLabel?: string;
}) {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<PlatformSearchItem | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const results = useQuery({
    ...platformSearchOptions(search, "record", 0),
    enabled: search.length > 0 && picked === null,
  });
  const found = (results.data?.items ?? []).filter((item) => item.can_open);
  if (picked)
    return (
      <RecordDates
        record={picked}
        stageName={stageName}
        region={region}
        pending={pending}
        error={error}
        sync={sync}
        calendarRequired={calendarRequired}
        submitLabel={submitLabel}
        onBack={() => setPicked(null)}
        onAdd={onAdd}
      />
    );
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <Input
        autoFocus
        type="search"
        aria-label="Find a record"
        placeholder="Find a record"
        maxLength={100}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <div role="status" className="text-muted-foreground text-xs">
        {search && results.isFetching
          ? "Searching…"
          : search && results.isError
            ? "Records could not be searched. Try again."
            : search && found.length === 0 && results.isSuccess
              ? "No records match."
              : ""}
      </div>
      {found.length > 0 ? (
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
          {found.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-label={`${item.title}, ${item.context_label}`}
                className="hover:bg-tint-hover flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-[var(--focus)] xl:min-h-8"
                onClick={() => setPicked(item)}
              >
                <FileText
                  aria-hidden="true"
                  className="text-muted-foreground size-3.5 shrink-0"
                />
                <span className="min-w-0 truncate font-medium">
                  {item.title}
                </span>
                <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                  {item.context_label}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        className="self-start"
        onClick={onBack}
      >
        Type a title instead
      </Button>
    </div>
  );
}

/** The picked record, and its dates as the card's start and due. */
function RecordDates({
  record,
  stageName,
  region,
  pending,
  error,
  sync,
  calendarRequired,
  submitLabel,
  onBack,
  onAdd,
}: {
  record: PlatformSearchItem;
  stageName: string;
  region: WorkspaceRegion;
  pending: boolean;
  error: React.ReactNode;
  sync?: React.ReactNode;
  calendarRequired: boolean;
  submitLabel: string;
  onBack: () => void;
  onAdd: (input: {
    recordId: string;
    startOn: string | null;
    dueOn: string | null;
  }) => Promise<void>;
}) {
  const id = useId();
  const moduleId = record.module_id ?? "";
  const fields = useQuery(fieldsFirstPageOptions(moduleId));
  const values = useQuery({
    queryKey: ["boards", "kanban", "record-dates", record.id],
    queryFn: () => readKanbanRecordValues(record.id),
  });
  const choices: RecordDateChoice[] =
    fields.data && values.data
      ? recordDateChoices(fields.data.items, values.data, region.timezone)
      : [];
  const defaults = defaultCardDates(choices);
  const [start, setStart] = useState<string | null | undefined>(undefined);
  const [due, setDue] = useState<string | null | undefined>(undefined);
  const [manualStart, setManualStart] = useState("");
  const [manualDue, setManualDue] = useState("");
  const startId = start === undefined ? defaults.start : start;
  const dueId = due === undefined ? defaults.due : due;
  const dateOf = (fieldId: string | null) =>
    choices.find((choice) => choice.fieldId === fieldId)?.date ?? null;
  const loading = fields.isPending || values.isPending;
  // The visible date note is the reason Add card waits (TASK-0061 rule 6).
  const invalidId = `${id}-dates-note`;
  const pickedStart = dateOf(startId);
  const pickedDue = dateOf(dueId);
  const showManualDates =
    calendarRequired && !loading && pickedStart === null && pickedDue === null;
  const startOn = pickedStart ?? (showManualDates ? manualStart || null : null);
  const dueOn = pickedDue ?? (showManualDates ? manualDue || null : null);
  const invalid = startOn !== null && dueOn !== null && startOn > dueOn;
  const calendarNeedsDate =
    calendarRequired && !loading && startOn === null && dueOn === null;
  const select = (
    label: "Start" | "Due",
    value: string | null,
    onChange: (next: string | null) => void,
  ) => (
    <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2">
      <label
        htmlFor={`${id}-${label}`}
        className="text-muted-foreground text-xs"
      >
        {label}
      </label>
      <NativeSelect
        id={`${id}-${label}`}
        value={value ?? ""}
        disabled={pending}
        aria-describedby={invalid ? invalidId : undefined}
        aria-invalid={invalid || undefined}
        onChange={(event) => onChange(event.currentTarget.value || null)}
      >
        <NativeSelectOption value="">None</NativeSelectOption>
        {choices.map((choice) => (
          <NativeSelectOption key={choice.fieldId} value={choice.fieldId}>
            {choice.name} · {shortDate(choice.date, region)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || loading || invalid || calendarNeedsDate) return;
        void onAdd({ recordId: record.id, startOn, dueOn });
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <p className="flex min-w-0 items-center gap-2 text-sm">
        <FileText
          aria-hidden="true"
          className="text-muted-foreground size-3.5 shrink-0"
        />
        <span className="min-w-0 truncate font-medium">{record.title}</span>
        <span className="text-muted-foreground shrink-0 text-xs">
          {record.context_label}
        </span>
      </p>
      {loading ? (
        <p role="status" className="text-muted-foreground text-xs">
          Reading the record’s dates…
        </p>
      ) : choices.length > 0 ? (
        <>
          {select("Start", startId, setStart)}
          {select("Due", dueId, setDue)}
        </>
      ) : null}
      {sync}
      {showManualDates ? (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2">
            <label
              htmlFor={`${id}-manual-start`}
              className="text-muted-foreground text-xs"
            >
              Card start
            </label>
            <Input
              id={`${id}-manual-start`}
              type="date"
              value={manualStart}
              disabled={pending}
              aria-describedby={invalid ? invalidId : undefined}
              aria-invalid={invalid || undefined}
              onChange={(event) => setManualStart(event.currentTarget.value)}
            />
          </div>
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2">
            <label
              htmlFor={`${id}-manual-due`}
              className="text-muted-foreground text-xs"
            >
              Card due
            </label>
            <Input
              id={`${id}-manual-due`}
              type="date"
              value={manualDue}
              disabled={pending}
              aria-describedby={invalid ? invalidId : undefined}
              aria-invalid={invalid || undefined}
              onChange={(event) => setManualDue(event.currentTarget.value)}
            />
          </div>
        </div>
      ) : null}
      {invalid ? (
        <FieldErrorText id={invalidId}>
          The start must not be after the due date.
        </FieldErrorText>
      ) : calendarNeedsDate ? (
        <p id={invalidId} className="text-muted-foreground text-xs">
          Add a start or due date before syncing to Calendar.
        </p>
      ) : (
        <p id={invalidId} className="text-muted-foreground text-xs">
          Moving this card changes only the board, never the record.
        </p>
      )}
      {error}
      <div className="flex flex-wrap items-center gap-2">
        <DisabledReason
          stable
          reason={
            pending
              ? null
              : loading
                ? "Wait for the record’s dates to load."
                : invalid
                  ? "The start must not be after the due date."
                  : calendarNeedsDate
                    ? "Add a start or due date before syncing to Calendar."
                    : null
          }
          reasonId={
            !pending && !loading && (invalid || calendarNeedsDate)
              ? invalidId
              : undefined
          }
        >
          <Button
            type="submit"
            disabled={loading || invalid || calendarNeedsDate}
            pending={pending}
            pendingLabel={
              <>
                <Plus aria-hidden="true" />
                Adding…
              </>
            }
          >
            <Plus aria-hidden="true" />
            {submitLabel}
          </Button>
        </DisabledReason>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={onBack}
        >
          Back
        </Button>
        <span className="sr-only">Adds to {stageName}</span>
      </div>
    </form>
  );
}
