"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, CircleSlash, Play } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { recordTitle } from "@/components/systems/shared/components/record-sheet";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";
import { ApiError } from "@/lib/api";
import { searchOpenViewLinkTargets } from "../adapters/records-api";
import {
  isAutomationTrialUnavailableError,
  tryModuleAutomation,
  type AutomationTargets,
  type AutomationTrialDateInfo,
  type AutomationTrialDraft,
  type AutomationTrialPlannedAction,
  type AutomationTrialResult,
  type WhenKind,
} from "../adapters/rules-api";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-schemas";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { selectOptions } from "../domain/record-form";
import { FieldInlineAlert } from "./condition-rows";
import { formatOpenViewFieldValue } from "./live-record-cards";

const SEARCHABLE_FIELD_TYPES = new Set([
  "text",
  "long_text",
  "email",
  "url",
  "select",
]);
const SEARCH_DELAY_MS = 250;

export type RuleTryPanelProps = {
  moduleId: string;
  moduleName: string;
  whenKind?: WhenKind;
  allFields: readonly OpenViewDataSourceField[];
  targets?: AutomationTargets;
  primaryFieldId?: string | null;
  region?: WorkspaceRegion;
  buildDraftPayload: () =>
    | { ok: true; automation: AutomationTrialDraft }
    | { ok: false; error: string };
  disabled?: boolean;
};

export type RuleTryPanelBodyProps = {
  moduleName: string;
  whenKind?: WhenKind;
  records: readonly OpenViewRecord[];
  recordsLoading: boolean;
  recordsError: boolean;
  onRetryRecords?: () => void;
  searchText: string;
  onSearchChange: (next: string) => void;
  selectedRecordId: string;
  onSelectRecord: (recordId: string) => void;
  allFields: readonly OpenViewDataSourceField[];
  targets?: AutomationTargets;
  primaryFieldId?: string | null;
  region?: WorkspaceRegion;
  running: boolean;
  result: AutomationTrialResult | null;
  whoConditionIndices?: ReadonlySet<number>;
  error: unknown;
  disabled?: boolean;
  onTry: () => void;
};

/** Select and User values are stored as IDs: the name to show instead. */
function storedIdName(
  value: unknown,
  options: readonly { id?: unknown; label?: unknown }[],
  people: AutomationTargets["people"],
): string | undefined {
  const label = options.find((option) => option.id === value)?.label;
  if (typeof label === "string") return label;
  return people.find((person) => person.id === value)?.name;
}

function formatTrialValue(
  value: unknown,
  field: OpenViewDataSourceField | undefined,
  region: WorkspaceRegion | undefined,
  people: AutomationTargets["people"] = [],
): string {
  if (value === null || value === undefined || value === "") return "empty";
  if (field) {
    const named = storedIdName(value, selectOptions(field), people);
    if (named) return named;
    return formatOpenViewFieldValue(
      value,
      openViewEffectiveFieldType(field),
      region,
      String(value),
    );
  }
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : JSON.stringify(value);
}

function PlannedActionItem({
  action,
  allFields,
  targets,
  region,
}: {
  action: AutomationTrialPlannedAction;
  allFields: readonly OpenViewDataSourceField[];
  targets?: AutomationTargets;
  region?: WorkspaceRegion;
}) {
  switch (action.kind) {
    case "set_field": {
      const field = allFields.find((f) => f.id === action.fieldId);
      const fieldName = field?.name ?? "Field";
      if (action.outcome === "skipped") {
        return (
          <li className="flex items-start gap-2 text-xs">
            <CircleSlash
              aria-hidden="true"
              className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
            />
            <span className="min-w-0 wrap-anywhere">
              {fieldName} skipped
              {action.reason ? ` (${action.reason})` : ""}.
            </span>
          </li>
        );
      }
      if (action.outcome === "unchanged") {
        return (
          <li className="flex items-start gap-2 text-xs">
            <CircleSlash
              aria-hidden="true"
              className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
            />
            <span className="min-w-0 wrap-anywhere">
              {fieldName} unchanged (
              {formatTrialValue(action.to, field, region, targets?.people)}).
            </span>
          </li>
        );
      }
      return (
        <li className="flex items-start gap-2 text-xs">
          <CircleCheck
            aria-hidden="true"
            className="text-flow-text mt-0.5 size-3.5 shrink-0"
          />
          <span className="min-w-0 wrap-anywhere">
            Would set <span className="font-semibold">{fieldName}</span>{" "}
            <span className="text-muted-foreground">
              {formatTrialValue(action.from, field, region, targets?.people)}{" "}
              →{" "}
            </span>
            <span className="font-semibold">
              {formatTrialValue(action.to, field, region, targets?.people)}
            </span>
          </span>
        </li>
      );
    }

    case "create_record": {
      const targetMod = targets?.modules.find(
        (mod) => mod.id === action.moduleId,
      );
      const linkField = targetMod?.linksToThis.find(
        (link) => link.id === action.linkFieldId,
      );
      const entries = Object.entries(action.values);
      return (
        <li className="flex items-start gap-2 text-xs">
          <CircleCheck
            aria-hidden="true"
            className="text-flow-text mt-0.5 size-3.5 shrink-0"
          />
          <div className="min-w-0 wrap-anywhere">
            <p>
              Would create a{" "}
              <span className="font-semibold">
                {targetMod?.name ?? "linked"}
              </span>{" "}
              record
              {linkField ? ` linked via ${linkField.name}` : ""}
            </p>
            {entries.length > 0 ? (
              <ul className="text-muted-foreground mt-0.5 flex flex-col gap-0.5">
                {entries.map(([fid, val]) => {
                  const tf = targetMod?.fields.find((f) => f.id === fid);
                  return (
                    <li key={fid}>
                      {tf?.name ?? fid}:{" "}
                      <span className="text-foreground font-medium">
                        {storedIdName(
                          val,
                          tf?.options ?? [],
                          targets?.people ?? [],
                        ) ??
                          (typeof val === "string" || typeof val === "number"
                            ? String(val)
                            : JSON.stringify(val))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        </li>
      );
    }

    case "notify": {
      const noun = action.recipientCount === 1 ? "person" : "people";
      const names = action.recipients.map((r) => r.name).join(", ");
      return (
        <li className="flex items-start gap-2 text-xs">
          <CircleCheck
            aria-hidden="true"
            className="text-flow-text mt-0.5 size-3.5 shrink-0"
          />
          <div className="min-w-0 wrap-anywhere">
            <p>
              Would notify{" "}
              <span className="font-semibold">
                {action.recipientCount} {noun}
              </span>
              {names ? ` (${names})` : ""}
            </p>
            <p className="text-muted-foreground mt-0.5">{action.message}</p>
          </div>
        </li>
      );
    }

    case "post":
      return (
        <li className="flex items-start gap-2 text-xs">
          <CircleCheck
            aria-hidden="true"
            className="text-flow-text mt-0.5 size-3.5 shrink-0"
          />
          <div className="min-w-0 wrap-anywhere">
            <p>
              Would post in{" "}
              <span className="font-semibold">#{action.channelName}</span>
            </p>
            <p className="text-muted-foreground mt-0.5">{action.message}</p>
          </div>
        </li>
      );

    case "board_card":
      return (
        <li className="flex items-start gap-2 text-xs">
          <CircleCheck
            aria-hidden="true"
            className="text-flow-text mt-0.5 size-3.5 shrink-0"
          />
          <div className="min-w-0 wrap-anywhere">
            <p>
              Would add a Board card
              {action.stageName ? ` in ${action.stageName}` : ""}:{" "}
              <span className="font-semibold">{action.title}</span>
            </p>
            {action.description ? (
              <p className="text-muted-foreground mt-0.5">
                {action.description}
              </p>
            ) : null}
          </div>
        </li>
      );
  }
}

/** A record with an empty title field is told apart by its id, never shown as a bare dash. */
function pickerLabel(
  record: OpenViewRecord,
  fields: readonly OpenViewDataSourceField[],
  primaryFieldId: string | null,
): string {
  const title = recordTitle(record, fields, primaryFieldId);
  return title === "—" ? `Record ${record.id.slice(0, 8)}` : title;
}

function formatTrialError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Trial could not run. Try again.";
}

function dateStatusDisplay(status: AutomationTrialDateInfo["status"]): {
  label: string;
  variant: "outline" | "warning" | "secondary";
} | null {
  switch (status) {
    case "waiting":
      return { label: "Waiting", variant: "outline" };
    case "due":
      return { label: "Due: runs at the next daily check", variant: "warning" };
    case "ran":
      return { label: "Already ran for this date", variant: "secondary" };
    default:
      return null;
  }
}

function formatScheduleRunTime(
  iso: string,
  timeZone: string,
  region?: WorkspaceRegion,
): string {
  return formatWorkspaceDateTime(
    iso,
    {
      timezone: timeZone,
      locale: region?.locale ?? "en-US",
      dateFormat: region?.dateFormat,
      timeFormat: region?.timeFormat,
    },
    { dateStyle: "medium", timeStyle: "short" },
  );
}

/** Presentational "Try on one record" section inside the rule editor. */
export function RuleTryPanelBody({
  moduleName,
  whenKind,
  records,
  recordsLoading,
  recordsError,
  onRetryRecords,
  searchText,
  onSearchChange,
  selectedRecordId,
  onSelectRecord,
  allFields,
  targets,
  primaryFieldId,
  region,
  running,
  result,
  whoConditionIndices,
  error,
  disabled = false,
  onTry,
}: RuleTryPanelBodyProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const searchId = `${id}-search`;
  const selectId = `${id}-record`;
  const unavailable404 = isAutomationTrialUnavailableError(error);
  const isSchedule = whenKind === "schedule";
  const orgTimeZone = targets?.timeZone ?? region?.timezone ?? "UTC";

  return (
    <section
      aria-labelledby={headingId}
      className="bg-background/40 flex min-w-0 flex-col gap-3 rounded-[var(--radius)] border p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-xs font-semibold">
          {isSchedule ? "Try this schedule" : "Try on one record"}
        </h3>
        <Badge variant="outline">Test only · nothing written</Badge>
      </div>

      {!isSchedule ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={searchId} className="text-muted-foreground text-xs">
              Search {moduleName}
            </label>
            <Input
              id={searchId}
              type="search"
              value={searchText}
              disabled={disabled || running}
              placeholder={`Search ${moduleName} records`}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="text-muted-foreground text-xs">
              Record to try
            </label>
            {recordsError ? (
              <div className="text-danger-text flex flex-wrap items-center gap-2 text-xs">
                <span>Records could not load.</span>
                {onRetryRecords ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 xl:min-h-7"
                    onClick={onRetryRecords}
                  >
                    Try again
                  </Button>
                ) : null}
              </div>
            ) : recordsLoading ? (
              <p className="text-muted-foreground flex min-h-11 items-center text-xs xl:min-h-9">
                Loading records…
              </p>
            ) : (
              <NativeSelect
                id={selectId}
                className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                value={selectedRecordId}
                disabled={disabled || running || records.length === 0}
                onChange={(event) => onSelectRecord(event.target.value)}
              >
                <NativeSelectOption value="">
                  {records.length === 0
                    ? "No matching records"
                    : "Choose a record"}
                </NativeSelectOption>
                {records.map((record) => (
                  <NativeSelectOption key={record.id} value={record.id}>
                    {pickerLabel(record, allFields, primaryFieldId ?? null)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-end">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 max-sm:w-full xl:min-h-9"
          disabled={disabled || (!isSchedule && !selectedRecordId)}
          pending={running}
          pendingLabel="Trying…"
          onClick={onTry}
        >
          <Play aria-hidden="true" />
          {isSchedule ? "Try this schedule" : "Try on this record"}
        </Button>
      </div>

      {unavailable404 ? (
        <p role="status" className="text-muted-foreground text-xs">
          Not available yet
        </p>
      ) : error ? (
        <FieldInlineAlert message={formatTrialError(error)} />
      ) : null}

      {result ? (
        <div className="border-border flex flex-col gap-2.5 border-t pt-3">
          {result.date
            ? (() => {
                const dateFieldName =
                  allFields.find((f) => f.id === result.date!.fieldId)?.name ??
                  "Date";
                if (result.date.value === null) {
                  return (
                    <p className="text-muted-foreground text-xs">
                      {dateFieldName} is empty — this rule will not run for this
                      record.
                    </p>
                  );
                }
                const statusMeta = dateStatusDisplay(result.date.status);
                return (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium wrap-anywhere">
                      {dateFieldName} {result.date.value} → runs on{" "}
                      {result.date.target ?? "no day in the calendar"}
                    </span>
                    {statusMeta ? (
                      <Badge variant={statusMeta.variant}>
                        {statusMeta.label}
                      </Badge>
                    ) : null}
                  </div>
                );
              })()
            : null}

          {isSchedule && result.nextRuns ? (
            <div className="flex flex-col gap-1 text-xs">
              <p className="font-medium">Next runs ({orgTimeZone})</p>
              {result.nextRuns.length > 0 ? (
                <ul className="text-muted-foreground flex flex-col gap-0.5 tabular-nums">
                  {result.nextRuns.map((iso) => (
                    <li key={iso}>
                      {formatScheduleRunTime(iso, orgTimeZone, region)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No upcoming runs.</p>
              )}
            </div>
          ) : null}

          {result.conditions.length > 0 ? (
            <div className="flex flex-col gap-1 text-xs">
              <p className="font-medium">
                {result.conditionsMet
                  ? "Conditions met"
                  : "Conditions not met — no actions would run"}
              </p>
              <ul className="text-muted-foreground flex flex-col gap-0.5">
                {result.conditions.map((cond) => (
                  <li key={cond.index}>
                    Condition {cond.index + 1}: {cond.met ? "met" : "not met"}
                    {cond.leftValue !== null && cond.leftValue !== undefined
                      ? ` (${String(cond.leftValue)})`
                      : ""}
                    {whoConditionIndices?.has(cond.index) ? (
                      <>
                        {" · "}
                        <span className="text-foreground">Tried as you</span>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {result.conditionsMet && result.actions.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {result.actions.map((action) => (
                <PlannedActionItem
                  key={`${action.kind}-${action.index}`}
                  action={action}
                  allFields={allFields}
                  targets={targets}
                  region={region}
                />
              ))}
            </ul>
          ) : null}

          {result.refusals.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {result.refusals.map((refusal) => (
                <li
                  key={`${refusal.index}-${refusal.code}`}
                  className="text-warn-text flex items-start gap-2 text-xs"
                >
                  <CircleAlert
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  <span>
                    Action {refusal.index + 1} refused: {refusal.message}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}

          <p className="text-muted-foreground text-xs">{result.guardsNote}</p>
        </div>
      ) : null}
    </section>
  );
}

/** Stateful "Try on one record" panel wired to the module record search and trial endpoint. */
export function RuleTryPanel({
  moduleId,
  moduleName,
  whenKind,
  allFields,
  targets,
  primaryFieldId,
  region,
  buildDraftPayload,
  disabled = false,
}: RuleTryPanelProps) {
  const isSchedule = whenKind === "schedule";
  const [typedSearch, setTypedSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedRecordId, setSelectedRecordId] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AutomationTrialResult | null>(null);
  const [resultWhoIndices, setResultWhoIndices] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  // The record (or schedule) a result belongs to: a result is never shown for another target.
  const [resultScope, setResultScope] = useState("");
  const [error, setError] = useState<unknown>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(typedSearch.trim()),
      SEARCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [typedSearch]);

  const titleField =
    allFields.find((f) => f.id === primaryFieldId) ?? allFields[0];

  const recordsQuery = useQuery({
    queryKey: [
      "openview",
      "rule-trial-records",
      moduleId,
      debouncedSearch,
    ] as const,
    enabled: Boolean(moduleId) && !isSchedule,
    queryFn: () =>
      searchOpenViewLinkTargets({
        moduleId,
        limit: 25,
        definition: {
          version: 1,
          logic: "and",
          columns: titleField
            ? [{ fieldId: titleField.id, expectedType: titleField.type }]
            : [],
          filters: [],
          sort: [],
          deleted: "exclude",
          search: debouncedSearch || null,
          searchFields: allFields
            .filter((field) => SEARCHABLE_FIELD_TYPES.has(field.type))
            .map((field) => ({ fieldId: field.id, expectedType: field.type })),
        },
      }),
  });

  const records = recordsQuery.data?.items ?? [];
  const effectiveSelectedId =
    selectedRecordId && records.some((r) => r.id === selectedRecordId)
      ? selectedRecordId
      : (records[0]?.id ?? "");
  const currentScope = isSchedule ? "schedule" : effectiveSelectedId;

  const handleTry = async () => {
    if (running || disabled || (!isSchedule && !effectiveSelectedId)) return;
    const draftResult = buildDraftPayload();
    if (!draftResult.ok) {
      setError(draftResult.error);
      setResult(null);
      return;
    }

    const whoIndices = new Set(
      (draftResult.automation.conditions ?? []).flatMap((cond, idx) =>
        "who" in cond ? [idx] : [],
      ),
    );
    const seq = ++requestSeq.current;
    setRunning(true);
    setError(null);
    try {
      const trial = await tryModuleAutomation({
        moduleId,
        recordId: isSchedule ? null : effectiveSelectedId,
        automation: draftResult.automation,
      });
      if (requestSeq.current !== seq) return;
      setResult(trial);
      setResultWhoIndices(whoIndices);
      setResultScope(currentScope);
    } catch (caught) {
      if (requestSeq.current !== seq) return;
      setResult(null);
      setError(caught);
    } finally {
      if (requestSeq.current === seq) {
        setRunning(false);
      }
    }
  };

  return (
    <RuleTryPanelBody
      moduleName={moduleName}
      whenKind={whenKind}
      records={records}
      recordsLoading={recordsQuery.isPending}
      recordsError={recordsQuery.isError && !recordsQuery.data}
      onRetryRecords={() => void recordsQuery.refetch()}
      searchText={typedSearch}
      onSearchChange={setTypedSearch}
      selectedRecordId={effectiveSelectedId}
      onSelectRecord={(nextId) => {
        setSelectedRecordId(nextId);
        setError(null);
      }}
      allFields={allFields}
      targets={targets}
      primaryFieldId={primaryFieldId}
      region={region}
      running={running}
      result={resultScope === currentScope ? result : null}
      whoConditionIndices={
        resultScope === currentScope ? resultWhoIndices : undefined
      }
      error={error}
      disabled={disabled}
      onTry={() => void handleTry()}
    />
  );
}
