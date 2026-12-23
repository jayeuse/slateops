"use client";

import { useId, useRef, useState, type RefObject } from "react";

import { FieldErrorText } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import type { ScheduleCadence, ScheduleMonthDay } from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { isGuardConditionField } from "../domain/guard-words";
import {
  defaultScheduleDraft,
  ISO_WEEKDAYS,
  type AutomationRuleDraft,
  type ScheduleDraft,
} from "../domain/rule-words";
import {} from "./condition-rows";

const MONTH_DAYS: readonly ScheduleMonthDay[] = [
  ...Array.from({ length: 28 }, (_, index) => index + 1),
  "last",
];

type OffsetDirection = "before" | "after" | "on";

function offsetDirection(offsetDays: number): OffsetDirection {
  if (offsetDays < 0) return "before";
  if (offsetDays > 0) return "after";
  return "on";
}

function toggleMonthDay(
  current: readonly ScheduleMonthDay[],
  day: ScheduleMonthDay,
): ScheduleMonthDay[] {
  const exists = current.includes(day);
  const next = exists
    ? current.filter((item) => item !== day)
    : [...current, day];
  return next.sort((a, b) => {
    if (a === "last") return 1;
    if (b === "last") return -1;
    return a - b;
  });
}

export type RuleWhenTimeProps = {
  draft: AutomationRuleDraft;
  onDraftChange: (next: AutomationRuleDraft) => void;
  allFields: readonly OpenViewDataSourceField[];
  timeZone: string;
  disabled?: boolean;
  whenFieldError?: string | null;
  whenOffsetError?: string | null;
  whenScheduleError?: string | null;
  whenFieldRef?: RefObject<HTMLSelectElement | null>;
  whenOffsetRef?: RefObject<HTMLInputElement | null>;
  whenScheduleRef?: RefObject<HTMLInputElement | null>;
};

/**
 * When-clause controls for `date-reached` and `schedule` automation rules
 * (`docs/specs/automations-time.md` section 9.2).
 */
export function RuleWhenTime({
  draft,
  onDraftChange,
  allFields,
  timeZone,
  disabled = false,
  whenFieldError,
  whenOffsetError,
  whenScheduleError,
  whenFieldRef,
  whenOffsetRef,
  whenScheduleRef,
}: RuleWhenTimeProps) {
  const id = useId();
  const dateFieldId = `${id}-date-field`;
  const dateFieldErrorId = `${id}-date-field-error`;
  const daysId = `${id}-offset-days`;
  const timingId = `${id}-offset-timing`;
  const offsetErrorId = `${id}-offset-error`;
  const weekdayId = `${id}-weekday`;
  const timeId = `${id}-time`;
  const scheduleErrorId = `${id}-schedule-error`;

  const lastNonZeroDays = useRef(
    draft.whenOffsetDays !== 0 ? Math.abs(draft.whenOffsetDays) : 1,
  );
  const [editingEmptyDays, setEditingEmptyDays] = useState(false);

  if (draft.whenKind === "date-reached") {
    const dateFields = allFields.filter(
      (field) =>
        isGuardConditionField(field) &&
        (field.type === "date" || field.type === "datetime"),
    );
    const storedField = draft.whenFieldId
      ? allFields.find((field) => field.id === draft.whenFieldId)
      : undefined;
    const storedMissingFromDates =
      Boolean(draft.whenFieldId) &&
      !dateFields.some((field) => field.id === draft.whenFieldId);

    const direction = offsetDirection(draft.whenOffsetDays);
    const daysDisplay = editingEmptyDays
      ? ""
      : String(Math.abs(draft.whenOffsetDays));

    const updateDirection = (nextDir: OffsetDirection) => {
      setEditingEmptyDays(false);
      // "On the date" stores 0, so keep the count for a switch back.
      if (draft.whenOffsetDays !== 0) {
        lastNonZeroDays.current = Math.abs(draft.whenOffsetDays);
      }
      if (nextDir === "on") {
        onDraftChange({ ...draft, whenOffsetDays: 0 });
        return;
      }
      const magnitude = Math.min(365, Math.max(1, lastNonZeroDays.current));
      onDraftChange({
        ...draft,
        whenOffsetDays: nextDir === "before" ? -magnitude : magnitude,
      });
    };

    return (
      <div className="bg-popover rounded-container flex flex-col gap-3 border p-3 shadow-xs">
        <div className="flex flex-col gap-1">
          <label
            htmlFor={dateFieldId}
            className="text-muted-foreground text-xs"
          >
            Date field
          </label>
          <NativeSelect
            ref={whenFieldRef}
            id={dateFieldId}
            className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
            value={draft.whenFieldId}
            disabled={disabled}
            aria-invalid={whenFieldError ? true : undefined}
            aria-describedby={whenFieldError ? dateFieldErrorId : undefined}
            onChange={(event) =>
              onDraftChange({ ...draft, whenFieldId: event.target.value })
            }
          >
            <NativeSelectOption value="">
              {dateFields.length === 0
                ? "No date fields on this module"
                : "Select a date field"}
            </NativeSelectOption>
            {storedMissingFromDates ? (
              <NativeSelectOption value={draft.whenFieldId} disabled>
                {storedField
                  ? `${storedField.name} (not a date field)`
                  : "Removed field"}
              </NativeSelectOption>
            ) : null}
            {dateFields.map((field) => (
              <NativeSelectOption key={field.id} value={field.id}>
                {field.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {whenFieldError ? (
            <FieldErrorText id={dateFieldErrorId}>
              {whenFieldError}
            </FieldErrorText>
          ) : null}
        </div>

        <div
          className={
            direction === "on"
              ? "flex flex-col gap-1"
              : "grid grid-cols-1 gap-2 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-end"
          }
        >
          {direction !== "on" ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={daysId} className="text-muted-foreground text-xs">
                Days
              </label>
              <Input
                ref={whenOffsetRef}
                id={daysId}
                type="number"
                min={1}
                max={365}
                step={1}
                inputMode="numeric"
                className="min-h-11 xl:min-h-9"
                value={daysDisplay}
                disabled={disabled}
                aria-invalid={whenOffsetError ? true : undefined}
                aria-describedby={whenOffsetError ? offsetErrorId : undefined}
                onChange={(event) => {
                  const raw = event.target.value;
                  if (raw.trim() === "") {
                    setEditingEmptyDays(true);
                    return;
                  }
                  const parsed = Number(raw);
                  if (!Number.isFinite(parsed)) return;
                  const whole = Math.min(365, Math.max(0, Math.trunc(parsed)));
                  setEditingEmptyDays(false);
                  if (whole === 0) {
                    onDraftChange({ ...draft, whenOffsetDays: 0 });
                    return;
                  }
                  onDraftChange({
                    ...draft,
                    whenOffsetDays: direction === "before" ? -whole : whole,
                  });
                }}
                onBlur={() => {
                  if (editingEmptyDays) {
                    setEditingEmptyDays(false);
                  }
                }}
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor={timingId} className="text-muted-foreground text-xs">
              Timing
            </label>
            <NativeSelect
              id={timingId}
              className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
              value={direction}
              disabled={disabled}
              onChange={(event) =>
                updateDirection(event.target.value as OffsetDirection)
              }
            >
              <NativeSelectOption value="before">
                days before
              </NativeSelectOption>
              <NativeSelectOption value="on">On the date</NativeSelectOption>
              <NativeSelectOption value="after">days after</NativeSelectOption>
            </NativeSelect>
          </div>
        </div>

        {whenOffsetError ? (
          <FieldErrorText id={offsetErrorId}>{whenOffsetError}</FieldErrorText>
        ) : null}

        <p className="text-muted-foreground text-xs">
          Runs once per record, at the first daily check on or after that day.
        </p>
      </div>
    );
  }

  if (draft.whenKind === "schedule") {
    const schedule = draft.schedule ?? defaultScheduleDraft();
    const updateSchedule = (patch: Partial<ScheduleDraft>) => {
      onDraftChange({
        ...draft,
        schedule: { ...schedule, ...patch },
      });
    };

    return (
      <div className="bg-popover rounded-container flex flex-col gap-3 border p-3 shadow-xs">
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">Repeat</span>
          <ToggleGroup
            aria-label="Repeat"
            variant="segmented"
            multiple={false}
            disabled={disabled}
            value={[schedule.cadence]}
            onValueChange={(selection) => {
              const next = selection[0] as ScheduleCadence | undefined;
              if (!next) return;
              updateSchedule({ cadence: next });
            }}
          >
            <ToggleGroupItem
              value="daily"
              className="text-xs whitespace-nowrap"
            >
              Every day
            </ToggleGroupItem>
            <ToggleGroupItem
              value="weekly"
              className="text-xs whitespace-nowrap"
            >
              Every week
            </ToggleGroupItem>
            <ToggleGroupItem
              value="monthly"
              className="text-xs whitespace-nowrap"
            >
              Every month
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        {schedule.cadence === "weekly" ? (
          <div className="flex flex-col gap-1">
            <label
              htmlFor={weekdayId}
              className="text-muted-foreground text-xs"
            >
              Day of week
            </label>
            <NativeSelect
              id={weekdayId}
              className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
              value={String(schedule.weekday)}
              disabled={disabled}
              aria-invalid={whenScheduleError ? true : undefined}
              aria-describedby={whenScheduleError ? scheduleErrorId : undefined}
              onChange={(event) =>
                updateSchedule({ weekday: Number(event.target.value) })
              }
            >
              {ISO_WEEKDAYS.map((label, index) => (
                <NativeSelectOption key={label} value={String(index + 1)}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        ) : null}

        {schedule.cadence === "monthly" ? (
          <div className="flex flex-col gap-2">
            <span className="text-muted-foreground text-xs">Days of month</span>
            <div
              role="group"
              aria-label="Days of month"
              className="flex flex-wrap gap-2"
            >
              {MONTH_DAYS.map((day) => {
                const selected = schedule.monthDays.includes(day);
                return (
                  <button
                    key={String(day)}
                    type="button"
                    aria-pressed={selected}
                    disabled={disabled}
                    className={cn(
                      "focus-visible:outline-ring min-h-11 min-w-11 rounded-[var(--radius)] border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50 xl:min-h-8 xl:min-w-8",
                      selected
                        ? "border-primary bg-action-tint text-action-text font-semibold"
                        : "border-input bg-popover text-foreground hover:bg-tint-hover shadow-xs",
                    )}
                    onClick={() =>
                      updateSchedule({
                        monthDays: toggleMonthDay(schedule.monthDays, day),
                      })
                    }
                  >
                    {day === "last" ? "Last day" : String(day)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <label htmlFor={timeId} className="text-muted-foreground text-xs">
            Time
          </label>
          <Input
            ref={whenScheduleRef}
            id={timeId}
            type="time"
            className="min-h-11 sm:max-w-44 xl:min-h-9"
            value={schedule.time}
            disabled={disabled}
            aria-invalid={whenScheduleError ? true : undefined}
            aria-describedby={whenScheduleError ? scheduleErrorId : undefined}
            onChange={(event) => updateSchedule({ time: event.target.value })}
          />
        </div>

        {whenScheduleError ? (
          <FieldErrorText id={scheduleErrorId}>
            {whenScheduleError}
          </FieldErrorText>
        ) : null}

        <p className="text-muted-foreground text-xs">
          Times are in {timeZone}.
        </p>
      </div>
    );
  }

  return null;
}
