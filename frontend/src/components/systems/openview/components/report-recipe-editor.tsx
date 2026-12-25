"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiErrorMessage, apiErrorReference } from "@/lib/api-errors";
import { ReadError } from "@/components/ui/read-error";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { Alert } from "@/components/ui/alert";
import { ErrorReference } from "@/components/ui/error-reference";
import {
  ConfirmDialog,
  DiscardChangesDialog,
} from "@/components/ui/confirm-dialog";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldErrorText,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  assignableUsersOptions,
  isAuthorizationDenied,
  moduleFieldKeys,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import { useOpenViewAccessDenied } from "../adapters/openview-access";
import {
  createOpenViewReport,
  getOpenViewReport,
  getOpenViewReportConflict,
  updateOpenViewReport,
  type OpenViewReport,
  type OpenViewReportRecipe,
} from "../adapters/reports-api";
import {
  listOpenViewDataSourceFields,
  type OpenViewDataSourceField,
} from "../adapters/views-api";
import {
  emptyReportDraft,
  reportDraftFrom,
  reportDraftFromView,
  reportDraftSignature,
  reportRecipeFromDraft,
  ReportDraftError,
  type ReportDraft,
  type ReportFilterDraft,
  type ReportViewSource,
} from "./report-draft";
import {
  CheckRowsSkeleton,
  SelectShellSkeleton,
} from "./openview-sheet-skeletons";
import { useErrorText } from "@/lib/use-error-text";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import { readsExact } from "../domain/server-view-draft";
import { openViewEffectiveFieldType } from "../domain/record-display";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { ApiError } from "@/lib/api";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";

type FilterOperator = ReportFilterDraft["operator"];
const VALUELESS = new Set<FilterOperator>([
  "empty",
  "not_empty",
  "blank",
  "not_blank",
]);
const OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: "eq", label: "Is" },
  { value: "neq", label: "Is not" },
  { value: "lt", label: "Less than" },
  { value: "lte", label: "At most" },
  { value: "gt", label: "Greater than" },
  { value: "gte", label: "At least" },
  { value: "contains", label: "Contains" },
  { value: "prefix", label: "Starts with" },
  { value: "suffix", label: "Ends with" },
  { value: "in", label: "Is one of" },
  // DR-9.3: one "no value" pair, backed by blank and not_blank; a saved
  // empty or not_empty reads "(exact)" where its result differs.
  { value: "empty", label: "Is empty" },
  { value: "not_empty", label: "Is not empty" },
  { value: "blank", label: "Is empty" },
  { value: "not_blank", label: "Is not empty" },
];

function fieldReference(
  field: OpenViewDataSourceField,
): OpenViewReportRecipe["fields"][number] {
  // The server compares the effective type, never "calculated" (D6).
  return {
    fieldId: field.id,
    expectedType: openViewEffectiveFieldType(field),
  };
}

function selectOptionsForField(
  field: OpenViewDataSourceField | undefined,
): Array<{ id: string; label: string }> {
  if (!field || field.type !== "select" || !Array.isArray(field.config.options))
    return [];
  return field.config.options.flatMap((option) => {
    if (typeof option !== "object" || option === null) return [];
    const candidate = option as Record<string, unknown>;
    return typeof candidate.id === "string" &&
      typeof candidate.label === "string"
      ? [{ id: candidate.id, label: candidate.label }]
      : [];
  });
}

function membershipIds(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function operatorsFor(
  type: OpenViewDataSourceField["type"],
  current: FilterOperator,
): FilterOperator[] {
  // A saved empty or not_empty stays listed, so it keeps its operator.
  const kept: FilterOperator[] =
    current === "empty" || current === "not_empty" ? [current] : [];
  const base: FilterOperator[] = ["eq", "neq", "blank", "not_blank", ...kept];
  if (["text", "long_text", "email", "url"].includes(type))
    return [...base, "contains", "prefix", "suffix"];
  if (type === "select") return [...base, "contains", "in"];
  if (["number", "decimal", "int", "date", "datetime"].includes(type))
    return [...base, "lt", "lte", "gt", "gte"];
  return base;
}

/**
 * The report condition menu (DR-9.3): one "no value" pair; a stored empty or
 * not_empty stays, labelled "(exact)" where its result differs.
 */
export function reportOperatorOptions(
  type: OpenViewDataSourceField["type"],
  current: FilterOperator,
): { value: FilterOperator; label: string }[] {
  const allowed = operatorsFor(type, current);
  return OPERATORS.filter((option) => allowed.includes(option.value)).map(
    (option) => ({
      value: option.value,
      label: readsExact(option.value, type)
        ? `${option.label} (exact)`
        : option.label,
    }),
  );
}

/**
 * What the report dialog opens on: a new draft, the view on the page (a
 * `ReportViewSource` snapshot, DC7), or a saved report.
 */
export type ReportDialogTarget =
  | { kind: "new"; draft: ReportDraft }
  | { kind: "view"; snapshot: string }
  | { kind: "edit"; report: OpenViewReport };

function draftFor(
  moduleId: string,
  target: ReportDialogTarget,
  identityId: string,
): ReportDraft {
  if (target.kind === "edit") return reportDraftFrom(target.report);
  if (target.kind === "view")
    return reportDraftFromView(
      moduleId,
      JSON.parse(target.snapshot) as ReportViewSource,
      identityId,
    );
  return target.draft;
}

export type ReportRecipeEditorProps = {
  moduleId: string;
  moduleName: string;
  target: ReportDialogTarget;
  onClose: () => void;
  /** A confirmed save; `created` is true for a new report. */
  onSaved: (report: OpenViewReport, created: boolean) => void;
};

/**
 * New report and Edit (DC6) on the shared dialog frame. The module is the
 * page's module, so there is no module picker. Basics, Columns, then Filters
 * and order; Cancel and Create (or Save) stay pinned in the footer.
 */
export function ReportRecipeEditor({
  moduleId,
  moduleName,
  target,
  onClose,
  onSaved,
}: ReportRecipeEditorProps) {
  const queryClient = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const accessDenied = useOpenViewAccessDenied();
  const identityId = useVerifiedWorkspaceUserId();
  const [formNode, setFormNode] = useState<HTMLFormElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node: HTMLElement | null = formNode?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [formNode]);
  const [baselineReport, setBaselineReport] = useState<OpenViewReport | null>(
    target.kind === "edit" ? target.report : null,
  );
  const [baselineDraft, setBaselineDraft] = useState<ReportDraft>(() =>
    target.kind === "edit"
      ? reportDraftFrom(target.report)
      : emptyReportDraft(moduleId),
  );
  const [draft, setDraft] = useState<ReportDraft>(() =>
    draftFor(moduleId, target, identityId),
  );
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [stale, setStale] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const dirty =
    reportDraftSignature(draft) !== reportDraftSignature(baselineDraft);
  const canEdit = !pending;

  // The module's fields: the first page, then pages loaded near the end.
  const fieldsKey = useMemo(
    () =>
      [
        "openview",
        "fields",
        moduleId,
        "report-first-page",
        { limit: PANEL_PAGE_SIZE, offset: 0 },
      ] as const,
    [moduleId],
  );
  const fieldsQuery = useQuery({
    queryKey: fieldsKey,
    queryFn: ({ signal }) =>
      listOpenViewDataSourceFields(moduleId, {
        limit: PANEL_PAGE_SIZE,
        offset: 0,
        signal,
      }),
    enabled: Boolean(moduleId) && !suspended,
  });
  const fieldsDenied = accessDenied || isAuthorizationDenied(fieldsQuery.error);
  const fieldsBase = fieldsDenied ? undefined : fieldsQuery.data;
  const fieldsFirstPage =
    useMemo<InfinitePage<OpenViewDataSourceField> | null>(() => {
      if (!fieldsBase) return null;
      const p = fieldsBase.pagination;
      return {
        items: fieldsBase.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    }, [fieldsBase]);
  const loadFieldsPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewDataSourceField>> => {
      const page = await listOpenViewDataSourceFields(moduleId, {
        limit: PANEL_PAGE_SIZE,
        offset,
        signal,
      });
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [moduleId],
  );
  const refreshFieldsFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: fieldsKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await fieldsQuery.refetch();
    if (result.isError) throw result.error;
  }, [fieldsKey, fieldsQuery, queryClient]);
  const handleFieldsAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(
        queryClient,
        [fieldsKey, ...moduleFieldKeys(moduleId)],
        error,
      );
    },
    [fieldsKey, moduleId, queryClient],
  );
  const focusField = useCallback((id: string) => {
    document.getElementById(`report-field-${id}`)?.focus();
  }, []);
  const handleFieldsFocus = useCallback(
    (id: string) => focusField(id),
    [focusField],
  );
  const fieldsList = useInfiniteList<OpenViewDataSourceField>({
    resetKey: JSON.stringify({ moduleId, limit: PANEL_PAGE_SIZE }),
    firstPage: fieldsFirstPage,
    firstPageError: fieldsQuery.error,
    readAt: fieldsBase ? readStamp(fieldsQuery) : 0,
    getId: (field) => field.id,
    loadPage: loadFieldsPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More fields could not be loaded.",
    onRefresh: refreshFieldsFirstPage,
    onAccessLost: handleFieldsAccessLost,
    scrollElement,
    enabled: !suspended && Boolean(moduleId),
    onFocusItem: handleFieldsFocus,
  });
  const notifyFieldsUpdateRef = useRef(fieldsList.notifyUpdate);
  useLayoutEffect(() => {
    notifyFieldsUpdateRef.current = fieldsList.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" &&
            (event.entity === "fields" ||
              event.entity === "modules" ||
              event.entity === "departments"))
        )
          void notifyFieldsUpdateRef.current({
            ownable: event.type === "invalidate",
          });
      },
      () => {
        if (!subscribing)
          void notifyFieldsUpdateRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const ids = fieldsList.items.map((field) => field.id);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    if (newId) focusField(newId);
  }, [fieldsList.items, focusField]);
  useEffect(() => {
    if (fieldsList.stalled || fieldsList.error) endFocusRef.current = false;
  }, [fieldsList.error, fieldsList.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      fieldsList.endContainerRef.current?.contains(document.activeElement),
    );
  const moduleFields: OpenViewDataSourceField[] = fieldsDenied
    ? []
    : fieldsList.items;
  const fieldsHasMore = fieldsList.hasMore;
  const fieldsLoading = fieldsQuery.isFetching || fieldsList.loadingMore;
  const firstFieldsFailure =
    Boolean(fieldsList.accessLost) ||
    (fieldsQuery.isError && !fieldsQuery.isFetching);
  const fieldsError = firstFieldsFailure
    ? "Fields could not be loaded. Try again."
    : "";
  const fieldsReference = apiErrorReference(
    fieldsList.accessLost ?? fieldsQuery.error,
  );
  function onRetryFields(): void {
    void fieldsQuery.refetch();
  }

  const hasValuedUserFilter = draft.filters.some(
    (filter) =>
      filter.expectedType === "user" && !VALUELESS.has(filter.operator),
  );
  const assignableUsers = useQuery(
    assignableUsersOptions(moduleId, userSearch, hasValuedUserFilter),
  );
  const eligiblePeople =
    assignableUsers.isSuccess && !assignableUsers.isFetching
      ? assignableUsers.data.items
      : [];

  function updateFilter(key: string, change: Partial<ReportFilterDraft>): void {
    setDraft((current) => ({
      ...current,
      filters: current.filters.map((filter) =>
        filter.key === key
          ? {
              ...filter,
              ...change,
              ...("fieldId" in change || "operator" in change
                ? { originalValue: undefined, originalText: undefined }
                : {}),
            }
          : filter,
      ),
    }));
  }

  // Chosen columns in report order, then the module's other fields.
  const orderedFields = [
    ...draft.fields.flatMap((entry) => {
      const field = moduleFields.find((item) => item.id === entry.fieldId);
      return field ? [field] : [];
    }),
    ...moduleFields.filter(
      (field) => !draft.fields.some((entry) => entry.fieldId === field.id),
    ),
  ];
  const [moveNotice, setMoveNotice] = useState("");

  function moveColumn(
    field: OpenViewDataSourceField,
    position: number,
    step: -1 | 1,
  ): void {
    const target = position + step;
    if (target < 0 || target >= draft.fields.length) return;
    setDraft((current) => {
      const entries = [...current.fields];
      [entries[position], entries[target]] = [
        entries[target]!,
        entries[position]!,
      ];
      return { ...current, fields: entries };
    });
    setMoveNotice(`${field.name} moved to column ${target + 1}`);
    // Focus stays on the moved column's arrow, or its other arrow at an end.
    const atEnd = target === 0 || target === draft.fields.length - 1;
    const direction = step < 0 ? "up" : "down";
    const other = step < 0 ? "down" : "up";
    requestAnimationFrame(() =>
      document
        .getElementById(`report-move-${atEnd ? other : direction}-${field.id}`)
        ?.focus(),
    );
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (!draft.name.trim()) throw new ReportDraftError("Enter a report name");
      const recipe = reportRecipeFromDraft(draft);
      const input = {
        moduleId,
        name: draft.name.trim(),
        subtitle: draft.subtitle.trim() || null,
        recipe,
      };
      const saved = baselineReport
        ? await updateOpenViewReport({
            id: baselineReport.id,
            revision: baselineReport.revision,
            ...input,
          })
        : await createOpenViewReport(input);
      onSaved(saved, !baselineReport);
    } catch (reason) {
      const conflict = getOpenViewReportConflict(reason);
      setStale(Boolean(conflict));
      setError(
        conflict?.message ??
          (reason instanceof ReportDraftError
            ? reason.message
            : apiErrorMessage(
                reason,
                "The report could not be saved. Your changes are still here.",
              )),
        reason,
      );
    } finally {
      setPending(false);
    }
  }

  // Reloading over changes asks first (Keep editing, Reload report).
  const [confirmReload, setConfirmReload] = useState(false);
  async function reloadLatest(): Promise<void> {
    if (!baselineReport || pending) return;
    setPending(true);
    try {
      const latest = await getOpenViewReport(baselineReport.id);
      const next = reportDraftFrom(latest);
      setBaselineReport(latest);
      setBaselineDraft(next);
      setDraft(next);
      setStale(false);
      setError("");
    } catch (reason) {
      setError(
        apiErrorMessage(
          reason,
          "The latest report could not be loaded. Try again.",
        ),
        reason,
      );
    } finally {
      setPending(false);
    }
  }

  // Leaving with changes asks first (Keep editing, Discard).
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  function close(): void {
    if (pending) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  const title = baselineReport ? "Edit report" : "New report";
  // A save that cannot run says why (the Four Moments Rule).
  const saveBlocked = pending
    ? null
    : fieldsError || fieldsList.error
      ? "Fields could not be loaded."
      : fieldsLoading
        ? "Wait for the fields to load."
        : baselineReport && !dirty
          ? "No changes to save."
          : null;
  return (
    <>
      <Dialog
        open
        dismissible={!dirty && !pending}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent className={cn(dialogFrameContentClass, "max-w-3xl")}>
          <DialogFrameHeader
            title={<DialogTitle>{title}</DialogTitle>}
            description={
              <DialogDescription>
                {baselineReport
                  ? `${baselineReport.name} · ${moduleName}`
                  : moduleName}
              </DialogDescription>
            }
            closeLabel={`Close ${title.toLowerCase()}`}
            closeDisabled={pending}
            onClose={close}
          />
          <form
            ref={setFormNode}
            noValidate
            onSubmit={(event) => void save(event)}
            className="flex min-h-0 flex-col gap-6"
          >
            {error ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={errorFailure?.reference}
              >
                {error}
                {stale ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="ml-3"
                    onClick={() => {
                      if (dirty) setConfirmReload(true);
                      else void reloadLatest();
                    }}
                  >
                    Reload latest
                  </Button>
                ) : null}
              </Alert>
            ) : null}
            <FieldSet>
              <FieldLegend>Basics</FieldLegend>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="report-name">Name</FieldLabel>
                  <Input
                    id="report-name"
                    maxLength={80}
                    value={draft.name}
                    disabled={!canEdit}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        name: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="report-subtitle">Subtitle</FieldLabel>
                  <Input
                    id="report-subtitle"
                    maxLength={160}
                    value={draft.subtitle}
                    disabled={!canEdit}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        subtitle: event.target.value,
                      }))
                    }
                  />
                </Field>
              </FieldGroup>
            </FieldSet>
            <div className="contents">
              <FieldSet>
                <FieldLegend>Columns</FieldLegend>
                {fieldsError ? (
                  <ReadError
                    message={fieldsError}
                    reference={fieldsReference}
                    onRetry={onRetryFields}
                  />
                ) : null}
                {fieldsLoading && moduleFields.length === 0 ? (
                  <>
                    <span role="status" className="sr-only">
                      Loading fields…
                    </span>
                    <CheckRowsSkeleton
                      rows={4}
                      rowClassName="flex min-h-11 flex-row items-center gap-3 xl:min-h-9"
                    />
                  </>
                ) : null}
                {!fieldsLoading &&
                draft.moduleId &&
                moduleFields.length === 0 &&
                !fieldsError ? (
                  <p className="text-muted-foreground text-sm">
                    No available fields for this source.
                  </p>
                ) : null}
                {fieldsList.hasUpdates ? (
                  <InfiniteListUpdates
                    onRefresh={() => void fieldsList.refresh()}
                  />
                ) : null}
                {/* Chosen columns first, in report order, then the rest:
                  the rows show the order the arrows change (DC6). */}
                <div className="flex flex-col">
                  {orderedFields.map((field) => {
                    const position = draft.fields.findIndex(
                      (entry) => entry.fieldId === field.id,
                    );
                    return (
                      <Field
                        key={field.id}
                        className="min-h-11 flex-row items-center gap-3 xl:min-h-9"
                      >
                        <Checkbox
                          id={`report-field-${field.id}`}
                          checked={position >= 0}
                          disabled={!canEdit}
                          onCheckedChange={(checked) =>
                            setDraft((current) => ({
                              ...current,
                              fields: checked
                                ? [...current.fields, fieldReference(field)]
                                : current.fields.filter(
                                    (entry) => entry.fieldId !== field.id,
                                  ),
                            }))
                          }
                        />
                        <FieldLabel htmlFor={`report-field-${field.id}`}>
                          {field.name}
                        </FieldLabel>
                        {position >= 0 ? (
                          <span className="ml-auto flex gap-1">
                            <Button
                              id={`report-move-up-${field.id}`}
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Move ${field.name} up`}
                              disabled={!canEdit || position === 0}
                              onClick={() => moveColumn(field, position, -1)}
                            >
                              <ArrowUp />
                            </Button>
                            <Button
                              id={`report-move-down-${field.id}`}
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Move ${field.name} down`}
                              disabled={
                                !canEdit || position === draft.fields.length - 1
                              }
                              onClick={() => moveColumn(field, position, 1)}
                            >
                              <ArrowDown />
                            </Button>
                          </span>
                        ) : null}
                      </Field>
                    );
                  })}
                </div>
                <p role="status" className="sr-only">
                  {moveNotice}
                </p>
                {draft.fields.some(
                  (entry) =>
                    !moduleFields.some((field) => field.id === entry.fieldId),
                ) ? (
                  <p className="text-muted-foreground text-sm">
                    Some selected columns are not on this field page. Load more
                    fields to inspect them.
                  </p>
                ) : null}
                {fieldsHasMore ||
                fieldsList.loadingMore ||
                Boolean(fieldsList.error) ||
                fieldsList.loadedPages > 1 ||
                fieldsList.stalled ? (
                  <InfiniteListEnd
                    hasMore={fieldsList.hasMore}
                    loadingMore={fieldsList.loadingMore}
                    error={fieldsList.error}
                    loadedPages={fieldsList.loadedPages}
                    itemCount={moduleFields.length}
                    stalled={fieldsList.stalled}
                    hasUpdates={fieldsList.hasUpdates}
                    sentinelRef={fieldsList.sentinelRef}
                    loadMoreButtonRef={fieldsList.loadMoreButtonRef}
                    containerRef={fieldsList.endContainerRef}
                    statusRef={fieldsList.statusRef}
                    endRef={fieldsList.endRef}
                    retryTargetRef={fieldsList.retryTargetRef}
                    onLoadMore={() => {
                      endFocusRef.current = endFocus();
                      void fieldsList.loadMore();
                    }}
                    onRetry={() => {
                      endFocusRef.current = endFocus();
                      void fieldsList.retry();
                    }}
                    onRefresh={() => void fieldsList.refresh()}
                  />
                ) : null}
              </FieldSet>
            </div>
            <section
              aria-labelledby="report-filters-heading"
              className="flex flex-col gap-5"
            >
              <h3
                id="report-filters-heading"
                data-slot="section-title"
                className="text-sm font-semibold"
              >
                Filters and order
              </h3>
              <div className="flex flex-col gap-5">
                <FieldSet>
                  <FieldLegend>Filters</FieldLegend>
                  {hasValuedUserFilter ? (
                    <div className="grid max-w-xl gap-2">
                      <Field>
                        <FieldLabel htmlFor="report-eligible-user-search">
                          Search eligible people
                        </FieldLabel>
                        <Input
                          id="report-eligible-user-search"
                          type="search"
                          maxLength={100}
                          value={userSearch}
                          disabled={!canEdit}
                          onChange={(event) =>
                            setUserSearch(event.target.value)
                          }
                        />
                        <FieldDescription>
                          Only people who can read this data source can be
                          selected.
                        </FieldDescription>
                      </Field>
                      {assignableUsers.isFetching ? (
                        <>
                          <span role="status" className="sr-only">
                            Loading eligible people…
                          </span>
                          <SelectShellSkeleton />
                        </>
                      ) : null}
                      {assignableUsers.isError ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <p role="alert" className="text-destructive text-sm">
                            Eligible people could not be loaded.
                            <ErrorReference
                              id={apiErrorReference(assignableUsers.error)}
                            />
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!canEdit}
                            onClick={() => void assignableUsers.refetch()}
                            aria-label="Try again: people"
                          >
                            Try again
                          </Button>
                        </div>
                      ) : null}
                      {!assignableUsers.isFetching &&
                      !assignableUsers.isError &&
                      assignableUsers.data?.pagination.hasMore ? (
                        <p className="text-muted-foreground text-sm">
                          Showing the first 100 eligible people. Search to
                          narrow the list.
                        </p>
                      ) : null}
                      {!assignableUsers.isFetching &&
                      !assignableUsers.isError &&
                      assignableUsers.data?.items.length === 0 ? (
                        <p className="text-muted-foreground text-sm">
                          No eligible people match this search.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {draft.filters.length > 1 ? (
                    <Field>
                      <FieldLabel htmlFor="report-filter-logic">
                        Match
                      </FieldLabel>
                      <Select
                        id="report-filter-logic"
                        value={draft.logic}
                        disabled={!canEdit}
                        onValueChange={(logic) =>
                          setDraft((current) => ({
                            ...current,
                            logic: logic === "or" ? "or" : "and",
                          }))
                        }
                      >
                        <option value="and">All conditions</option>
                        <option value="or">Any condition</option>
                      </Select>
                    </Field>
                  ) : null}
                  <FieldGroup>
                    {draft.filters.map((filter) => {
                      const field = moduleFields.find(
                        (entry) => entry.id === filter.fieldId,
                      );
                      const effectiveType = field
                        ? openViewEffectiveFieldType(field)
                        : filter.expectedType;
                      const selectOptions = selectOptionsForField(field);
                      const selectedChoiceIds = membershipIds(filter.value);
                      const selectedChoiceIdSet = new Set(selectedChoiceIds);
                      const unavailableChoiceCount = selectedChoiceIds.filter(
                        (selectedId) =>
                          !selectOptions.some(
                            (option) => option.id === selectedId,
                          ),
                      ).length;
                      const eligiblePersonSelected = eligiblePeople.some(
                        (person) => person.id === filter.value,
                      );
                      if (
                        filter.operator === "relative_date" ||
                        filter.operator === "between"
                      ) {
                        return (
                          <div
                            key={filter.key}
                            className="bg-popover rounded-container border-border flex flex-wrap items-center justify-between gap-3 border p-3 shadow-xs"
                          >
                            <p className="text-sm">
                              {field?.name ?? "Selected field"}: {filter.value}
                            </p>
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={!canEdit}
                              onClick={() =>
                                setDraft((current) => ({
                                  ...current,
                                  filters: current.filters.filter(
                                    (item) => item.key !== filter.key,
                                  ),
                                }))
                              }
                            >
                              <Trash2 data-icon="inline-start" /> Remove filter
                            </Button>
                          </div>
                        );
                      }
                      return (
                        <div
                          key={filter.key}
                          className="bg-popover rounded-container border-border grid gap-3 border p-3 shadow-xs sm:grid-cols-2"
                        >
                          <Field>
                            <FieldLabel
                              htmlFor={`report-filter-field-${filter.key}`}
                            >
                              Field
                            </FieldLabel>
                            <Select
                              id={`report-filter-field-${filter.key}`}
                              value={filter.fieldId}
                              disabled={!canEdit}
                              onValueChange={(fieldId) => {
                                const field = moduleFields.find(
                                  (entry) => entry.id === fieldId,
                                );
                                if (field)
                                  updateFilter(filter.key, {
                                    fieldId,
                                    // The server compares the effective
                                    // type, never "calculated" (D6).
                                    expectedType:
                                      openViewEffectiveFieldType(field),
                                    operator: "eq",
                                    value: "",
                                  });
                              }}
                            >
                              {!moduleFields.some(
                                (field) => field.id === filter.fieldId,
                              ) ? (
                                <option value={filter.fieldId}>
                                  Selected field
                                </option>
                              ) : null}
                              {moduleFields.map((field) => (
                                <option key={field.id} value={field.id}>
                                  {field.name}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          <Field>
                            <FieldLabel
                              htmlFor={`report-filter-operator-${filter.key}`}
                            >
                              Condition
                            </FieldLabel>
                            <Select
                              id={`report-filter-operator-${filter.key}`}
                              value={filter.operator}
                              disabled={!canEdit}
                              onValueChange={(operator) =>
                                updateFilter(filter.key, {
                                  operator: operator as FilterOperator,
                                  value: "",
                                })
                              }
                            >
                              {reportOperatorOptions(
                                filter.expectedType,
                                filter.operator,
                              ).map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          {!VALUELESS.has(filter.operator) ? (
                            <Field className="sm:col-span-2">
                              <FieldLabel
                                htmlFor={`report-filter-value-${filter.key}`}
                              >
                                Value
                              </FieldLabel>
                              {filter.expectedType === "boolean" ? (
                                <Select
                                  id={`report-filter-value-${filter.key}`}
                                  value={filter.value}
                                  disabled={!canEdit}
                                  onValueChange={(value) =>
                                    updateFilter(filter.key, { value })
                                  }
                                >
                                  <option value="">Choose</option>
                                  <option value="true">True</option>
                                  <option value="false">False</option>
                                </Select>
                              ) : filter.expectedType === "select" &&
                                filter.operator === "in" ? (
                                <fieldset className="bg-muted shadow-well rounded-concentric min-w-0 border p-3 [--r-inset:12px] [--r-parent:var(--radius-container)]">
                                  <legend className="px-1 text-sm font-medium">
                                    Value
                                  </legend>
                                  <p className="text-muted-foreground mb-2 text-sm">
                                    Choose one or more options. You can select
                                    up to 100.
                                  </p>
                                  <div className="max-h-48 space-y-2 overflow-y-auto">
                                    {selectOptions.map((option) => {
                                      const optionId = `report-filter-value-${filter.key}-${option.id}`;
                                      const optionLabelId = `${optionId}-label`;
                                      const checked = selectedChoiceIdSet.has(
                                        option.id,
                                      );
                                      return (
                                        <div
                                          key={option.id}
                                          className="flex min-h-8 items-center gap-2"
                                        >
                                          <Checkbox
                                            id={optionId}
                                            aria-labelledby={optionLabelId}
                                            checked={checked}
                                            disabled={
                                              !canEdit ||
                                              (!checked &&
                                                selectedChoiceIds.length >= 100)
                                            }
                                            onCheckedChange={(nextChecked) => {
                                              const current = membershipIds(
                                                filter.value,
                                              );
                                              const next =
                                                nextChecked === true
                                                  ? current.includes(option.id)
                                                    ? current
                                                    : [...current, option.id]
                                                  : current.filter(
                                                      (selectedId) =>
                                                        selectedId !==
                                                        option.id,
                                                    );
                                              updateFilter(filter.key, {
                                                value: next.join(", "),
                                              });
                                            }}
                                          />
                                          <label
                                            id={optionLabelId}
                                            htmlFor={optionId}
                                            className="cursor-pointer text-sm"
                                          >
                                            {option.label}
                                          </label>
                                        </div>
                                      );
                                    })}
                                  </div>
                                  {unavailableChoiceCount > 0 ? (
                                    <div className="mt-2 flex flex-wrap items-center gap-2">
                                      <FieldErrorText>
                                        Some selected options are unavailable.
                                      </FieldErrorText>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        disabled={!canEdit}
                                        onClick={() =>
                                          updateFilter(filter.key, {
                                            value: selectedChoiceIds
                                              .filter((selectedId) =>
                                                selectOptions.some(
                                                  (option) =>
                                                    option.id === selectedId,
                                                ),
                                              )
                                              .join(", "),
                                          })
                                        }
                                      >
                                        Remove unavailable options
                                      </Button>
                                    </div>
                                  ) : null}
                                </fieldset>
                              ) : filter.expectedType === "select" ? (
                                <Select
                                  id={`report-filter-value-${filter.key}`}
                                  value={filter.value}
                                  disabled={!canEdit}
                                  onValueChange={(value) =>
                                    updateFilter(filter.key, { value })
                                  }
                                >
                                  <option value="">Choose a value</option>
                                  {filter.value &&
                                  !selectOptions.some(
                                    (option) => option.id === filter.value,
                                  ) ? (
                                    <option value={filter.value} disabled>
                                      Unavailable option
                                    </option>
                                  ) : null}
                                  {selectOptions.map((option) => (
                                    <option key={option.id} value={option.id}>
                                      {option.label}
                                    </option>
                                  ))}
                                </Select>
                              ) : filter.expectedType === "user" ? (
                                <Select
                                  id={`report-filter-value-${filter.key}`}
                                  value={filter.value}
                                  disabled={
                                    !canEdit ||
                                    assignableUsers.isFetching ||
                                    assignableUsers.isError
                                  }
                                  onValueChange={(value) =>
                                    updateFilter(filter.key, { value })
                                  }
                                >
                                  <option value="">
                                    Choose an eligible person
                                  </option>
                                  {filter.value &&
                                  assignableUsers.isSuccess &&
                                  !assignableUsers.isFetching &&
                                  !eligiblePersonSelected ? (
                                    <option value={filter.value} disabled>
                                      Selected person is not in the current
                                      results
                                    </option>
                                  ) : null}
                                  {eligiblePeople.map((person) => (
                                    <option key={person.id} value={person.id}>
                                      {person.displayName?.trim() ||
                                        person.username}
                                    </option>
                                  ))}
                                </Select>
                              ) : (
                                <Input
                                  id={`report-filter-value-${filter.key}`}
                                  type={
                                    effectiveType === "int" ||
                                    effectiveType === "number"
                                      ? "number"
                                      : effectiveType === "date"
                                        ? "date"
                                        : // A date input would hide a stored
                                          // time with seconds or a zone.
                                          "text"
                                  }
                                  step={
                                    effectiveType === "int"
                                      ? "1"
                                      : effectiveType === "number"
                                        ? "any"
                                        : undefined
                                  }
                                  inputMode={
                                    effectiveType === "decimal"
                                      ? "decimal"
                                      : undefined
                                  }
                                  value={filter.value}
                                  disabled={!canEdit}
                                  maxLength={4000}
                                  onChange={(event) =>
                                    updateFilter(filter.key, {
                                      value: event.target.value,
                                    })
                                  }
                                />
                              )}
                            </Field>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            className="self-end justify-self-start"
                            disabled={!canEdit}
                            onClick={() =>
                              setDraft((current) => ({
                                ...current,
                                filters: current.filters.filter(
                                  (item) => item.key !== filter.key,
                                ),
                              }))
                            }
                          >
                            <Trash2 data-icon="inline-start" /> Remove filter
                          </Button>
                        </div>
                      );
                    })}
                  </FieldGroup>
                  <Button
                    type="button"
                    variant="outline"
                    className="self-start"
                    disabled={
                      !canEdit ||
                      !moduleFields.length ||
                      draft.filters.length >= 10
                    }
                    onClick={() => {
                      const field = moduleFields[0]!;
                      setDraft((current) => ({
                        ...current,
                        filters: [
                          ...current.filters,
                          {
                            key: crypto.randomUUID(),
                            fieldId: field.id,
                            // The server compares the effective type, never
                            // "calculated" (D6).
                            expectedType: openViewEffectiveFieldType(field),
                            operator: "eq",
                            value: "",
                          },
                        ],
                      }));
                    }}
                  >
                    <Plus data-icon="inline-start" /> Add filter
                  </Button>
                </FieldSet>
                <FieldSet>
                  <FieldLegend>Sorting</FieldLegend>
                  <FieldGroup>
                    {draft.sorts.map((sort, index) => (
                      <div
                        key={sort.fieldId}
                        className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_auto]"
                      >
                        <Field>
                          <FieldLabel htmlFor={`report-sort-field-${index}`}>
                            Sort field {index + 1}
                          </FieldLabel>
                          <Select
                            id={`report-sort-field-${index}`}
                            value={sort.fieldId}
                            disabled={!canEdit}
                            onValueChange={(fieldId) => {
                              const field = moduleFields.find(
                                (item) => item.id === fieldId,
                              );
                              if (field)
                                setDraft((current) => ({
                                  ...current,
                                  sorts: current.sorts.map((item, position) =>
                                    position === index
                                      ? {
                                          ...fieldReference(field),
                                          direction: item.direction,
                                        }
                                      : item,
                                  ),
                                }));
                            }}
                          >
                            {!moduleFields.some(
                              (field) => field.id === sort.fieldId,
                            ) ? (
                              <option value={sort.fieldId}>
                                Selected field
                              </option>
                            ) : null}
                            {moduleFields
                              .filter(
                                (field) =>
                                  field.id === sort.fieldId ||
                                  !draft.sorts.some(
                                    (item) => item.fieldId === field.id,
                                  ),
                              )
                              .map((field) => (
                                <option key={field.id} value={field.id}>
                                  {field.name}
                                </option>
                              ))}
                          </Select>
                        </Field>
                        <Field>
                          <FieldLabel
                            htmlFor={`report-sort-direction-${index}`}
                          >
                            Direction
                          </FieldLabel>
                          <Select
                            id={`report-sort-direction-${index}`}
                            value={sort.direction}
                            disabled={!canEdit}
                            onValueChange={(direction) =>
                              setDraft((current) => ({
                                ...current,
                                sorts: current.sorts.map((item, position) =>
                                  position === index
                                    ? {
                                        ...item,
                                        direction:
                                          direction === "desc" ? "desc" : "asc",
                                      }
                                    : item,
                                ),
                              }))
                            }
                          >
                            <option value="asc">Ascending</option>
                            <option value="desc">Descending</option>
                          </Select>
                        </Field>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="min-w-11 self-end"
                          aria-label={`Remove sort ${index + 1}`}
                          disabled={!canEdit}
                          onClick={() =>
                            setDraft((current) => ({
                              ...current,
                              sorts: current.sorts.filter(
                                (_, position) => position !== index,
                              ),
                            }))
                          }
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                  </FieldGroup>
                  <Button
                    type="button"
                    variant="outline"
                    className="self-start"
                    disabled={
                      !canEdit ||
                      draft.sorts.length >= 3 ||
                      moduleFields.every((field) =>
                        draft.sorts.some((sort) => sort.fieldId === field.id),
                      )
                    }
                    onClick={() => {
                      const field = moduleFields.find(
                        (entry) =>
                          !draft.sorts.some(
                            (sort) => sort.fieldId === entry.id,
                          ),
                      );
                      if (field)
                        setDraft((current) => ({
                          ...current,
                          sorts: [
                            ...current.sorts,
                            {
                              ...fieldReference(field),
                              direction: "asc",
                            },
                          ],
                        }));
                    }}
                  >
                    <Plus data-icon="inline-start" /> Add sort
                  </Button>
                </FieldSet>
                <Field>
                  <FieldLabel htmlFor="report-group-field">
                    Group rows by
                  </FieldLabel>
                  <Select
                    id="report-group-field"
                    value={draft.groupBy?.fieldId ?? ""}
                    disabled={!canEdit}
                    onValueChange={(fieldId) => {
                      const field = moduleFields.find(
                        (entry) => entry.id === fieldId,
                      );
                      setDraft((current) => ({
                        ...current,
                        groupBy: field ? fieldReference(field) : null,
                      }));
                    }}
                  >
                    <option value="">Do not group</option>
                    {draft.groupBy &&
                    !moduleFields.some(
                      (field) => field.id === draft.groupBy?.fieldId,
                    ) ? (
                      <option value={draft.groupBy.fieldId}>
                        Selected field
                      </option>
                    ) : null}
                    {moduleFields.map((field) => (
                      <option key={field.id} value={field.id}>
                        {field.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field className="min-h-11 flex-row items-center gap-3">
                  <Checkbox
                    id="report-row-count"
                    checked={draft.includeRowCount}
                    disabled={!canEdit}
                    onCheckedChange={(value) =>
                      setDraft((current) => ({
                        ...current,
                        includeRowCount: Boolean(value),
                      }))
                    }
                  />
                  <FieldLabel htmlFor="report-row-count">
                    Include row count
                  </FieldLabel>
                </Field>
              </div>
            </section>
            <DialogFrameFooter>
              <DialogFooter className="mt-0">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending}
                  onClick={close}
                >
                  Cancel
                </Button>
                <DisabledReason reason={saveBlocked} stable>
                  <Button
                    type="submit"
                    pending={pending}
                    pendingLabel="Saving…"
                  >
                    {baselineReport ? "Save report" : "Create report"}
                  </Button>
                </DisabledReason>
              </DialogFooter>
            </DialogFrameFooter>
          </form>
        </DialogContent>
      </Dialog>
      <DiscardChangesDialog
        open={confirmDiscard}
        title="Discard report changes?"
        description="The report stays as it was saved."
        onKeep={() => setConfirmDiscard(false)}
        onDiscard={() => {
          setConfirmDiscard(false);
          onClose();
        }}
      />
      <ConfirmDialog
        open={confirmReload}
        title="Reload report?"
        description={
          <>
            The latest saved version of “{baselineReport?.name}” replaces your
            unsaved changes.
          </>
        }
        confirmLabel="Reload report"
        cancelLabel="Keep editing"
        tone="destructive"
        onConfirm={() => {
          setConfirmReload(false);
          void reloadLatest();
        }}
        onCancel={() => setConfirmReload(false)}
      />
    </>
  );
}
