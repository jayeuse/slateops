"use client";

import { useId, useRef, useState } from "react";
import type { Route } from "next";
import { Check, Plus } from "lucide-react";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { ErrorReference } from "@/components/ui/error-reference";
import { FieldErrorText } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { WorkspaceRegion } from "@/lib/date-time";
import { useErrorText } from "@/lib/use-error-text";
import { cn } from "@/lib/utils";
import { kanbanErrorMessage } from "../adapters/board-kanban-api";
import { RecordFinder } from "./board-kanban-composer";
import { CARD_SYNC_NO_STAGES_REASON } from "../domain/card-menu";

/**
 * New item on the Gantt (BR73): a title or a found record, optional dates,
 * and "Sync to other" for Kanban. Works with no stages; Kanban sync then
 * says what to do first.
 */
export function BoardGanttCreateDialog({
  open,
  stagesCount,
  kanbanHref,
  region,
  onClose,
  onAddObjective,
  onAddRecord,
}: {
  open: boolean;
  stagesCount: number;
  kanbanHref: Route;
  region: WorkspaceRegion;
  onClose: () => void;
  onAddObjective: (input: {
    title: string;
    startOn: string | null;
    dueOn: string | null;
    inKanban: boolean;
    inCalendar: boolean;
  }) => Promise<void>;
  onAddRecord: (input: {
    recordId: string;
    startOn: string | null;
    dueOn: string | null;
    inKanban: boolean;
    inCalendar: boolean;
  }) => Promise<void>;
}) {
  const id = useId();
  const [mode, setMode] = useState<"title" | "find">("title");
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [due, setDue] = useState("");
  const [syncKanban, setSyncKanban] = useState(false);
  const [syncCalendar, setSyncCalendar] = useState(false);
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? null;
  const pendingRef = useRef(false);

  function reset() {
    setMode("title");
    setTitle("");
    setStart("");
    setDue("");
    setSyncKanban(false);
    setSyncCalendar(false);
    setError(null);
  }
  function close() {
    if (pendingRef.current) return;
    reset();
    onClose();
  }
  async function run(action: () => Promise<void>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      await action();
      reset();
      onClose();
      return true;
    } catch (failure) {
      setError(kanbanErrorMessage(failure), failure);
      return false;
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  const startOn = start || null;
  const dueOn = due || null;
  const datesInvalid = startOn !== null && dueOn !== null && startOn > dueOn;
  const calendarNeedsDate = syncCalendar && startOn === null && dueOn === null;
  const dateNote = `${id}-dates-note`;
  const kanbanBlocked = stagesCount === 0;

  const syncField = (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="text-muted-foreground text-xs">Sync to other</legend>
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-x-4">
        <label
          htmlFor={`${id}-kanban`}
          className={cn(
            "flex min-h-11 w-fit items-center gap-3 text-sm xl:min-h-8",
            kanbanBlocked ? "cursor-not-allowed opacity-50" : "cursor-pointer",
          )}
        >
          <input
            id={`${id}-kanban`}
            type="checkbox"
            className="peer sr-only"
            checked={syncKanban && !kanbanBlocked}
            disabled={kanbanBlocked || pending}
            onChange={(event) => setSyncKanban(event.currentTarget.checked)}
          />
          <span
            aria-hidden="true"
            className={cn(
              "peer-focus-visible:outline-ring grid size-4 shrink-0 place-items-center rounded-sm border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2",
              syncKanban && !kanbanBlocked
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input",
            )}
          >
            <Check
              className={cn(
                "size-3.5",
                (!syncKanban || kanbanBlocked) && "invisible",
              )}
            />
          </span>
          Kanban
        </label>
        <label
          htmlFor={`${id}-calendar`}
          className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm xl:min-h-8"
        >
          <input
            id={`${id}-calendar`}
            type="checkbox"
            className="peer sr-only"
            checked={syncCalendar}
            disabled={pending}
            onChange={(event) => setSyncCalendar(event.currentTarget.checked)}
          />
          <span
            aria-hidden="true"
            className={cn(
              "peer-focus-visible:outline-ring grid size-4 shrink-0 place-items-center rounded-sm border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2",
              syncCalendar
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input",
            )}
          >
            <Check className={cn("size-3.5", !syncCalendar && "invisible")} />
          </span>
          Calendar
        </label>
      </div>
      {kanbanBlocked ? (
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <p>{CARD_SYNC_NO_STAGES_REASON}</p>
          <GuardedWorkspaceLink
            href={kanbanHref}
            className="text-action-text focus-visible:outline-ring inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 xl:min-h-8"
          >
            Open Kanban
          </GuardedWorkspaceLink>
        </div>
      ) : null}
    </fieldset>
  );

  const errorLine = error ? (
    <div>
      <p role="alert" className="text-danger-text text-xs">
        {error}
      </p>
      <ErrorReference id={errorFailure?.reference} />
    </div>
  ) : null;

  return (
    <Dialog
      open={open}
      dismissible={!pending}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        className={cn(dialogFrameContentClass, "max-w-lg")}
        initialFocus={() =>
          mode === "title"
            ? document.getElementById(`${id}-title`)
            : document.querySelector<HTMLElement>(
                '[role="dialog"] input[type="search"]',
              )
        }
      >
        <DialogFrameHeader
          title={<DialogTitle>New item</DialogTitle>}
          closeLabel="Close new item"
          closeDisabled={pending}
          onClose={close}
        />
        {mode === "find" ? (
          <RecordFinder
            stageName="Gantt"
            region={region}
            pending={pending}
            error={errorLine}
            sync={syncField}
            calendarRequired={syncCalendar}
            submitLabel="Add item"
            onBack={() => {
              setError(null);
              setMode("title");
            }}
            onAdd={(input) =>
              run(() =>
                onAddRecord({
                  ...input,
                  inKanban: syncKanban && !kanbanBlocked,
                  inCalendar: syncCalendar,
                }),
              ).then(() => undefined)
            }
          />
        ) : (
          <form
            className="flex min-w-0 flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const next = title.trim();
              if (!next || pending || datesInvalid || calendarNeedsDate) return;
              void run(() =>
                onAddObjective({
                  title: next,
                  startOn,
                  dueOn,
                  inKanban: syncKanban && !kanbanBlocked,
                  inCalendar: syncCalendar,
                }),
              );
            }}
          >
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
              <label
                htmlFor={`${id}-title`}
                className="text-muted-foreground text-sm"
              >
                Title
              </label>
              <Input
                id={`${id}-title`}
                value={title}
                maxLength={200}
                disabled={pending}
                onChange={(event) => setTitle(event.currentTarget.value)}
              />
            </div>
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
              <label
                htmlFor={`${id}-start`}
                className="text-muted-foreground text-sm"
              >
                Start
              </label>
              <Input
                id={`${id}-start`}
                type="date"
                value={start}
                disabled={pending}
                aria-describedby={datesInvalid ? dateNote : undefined}
                aria-invalid={datesInvalid || undefined}
                onChange={(event) => setStart(event.currentTarget.value)}
              />
            </div>
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
              <label
                htmlFor={`${id}-due`}
                className="text-muted-foreground text-sm"
              >
                Due
              </label>
              <Input
                id={`${id}-due`}
                type="date"
                value={due}
                disabled={pending}
                aria-describedby={datesInvalid ? dateNote : undefined}
                aria-invalid={datesInvalid || undefined}
                onChange={(event) => setDue(event.currentTarget.value)}
              />
            </div>
            {syncField}
            {datesInvalid ? (
              <FieldErrorText id={dateNote}>
                The start must not be after the due date.
              </FieldErrorText>
            ) : calendarNeedsDate ? (
              <p id={dateNote} className="text-muted-foreground text-sm">
                Add a start or due date before syncing to Calendar.
              </p>
            ) : null}
            {errorLine}
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={pending}
              onClick={() => {
                setError(null);
                setMode("find");
              }}
            >
              Find a record
            </Button>
            <DialogFrameFooter>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending}
                  onClick={close}
                >
                  Cancel
                </Button>
                <DisabledReason
                  stable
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
                  reasonId={
                    datesInvalid || calendarNeedsDate ? dateNote : undefined
                  }
                >
                  <Button
                    type="submit"
                    disabled={datesInvalid || calendarNeedsDate}
                    pending={pending}
                    pendingLabel={
                      <>
                        <Plus aria-hidden="true" />
                        Adding…
                      </>
                    }
                  >
                    <Plus aria-hidden="true" />
                    Add item
                  </Button>
                </DisabledReason>
              </div>
            </DialogFrameFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
