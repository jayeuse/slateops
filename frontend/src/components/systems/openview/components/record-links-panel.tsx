"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import { ApiError } from "@/lib/api";
import {
  apiErrorMessage,
  apiErrorReference,
  errorTextFor,
  type ApiErrorText,
} from "@/lib/api-errors";
import { useErrorText } from "@/lib/use-error-text";
import {
  recordSaveErrorMessage,
  referenceableSaveError,
} from "../adapters/guards-api";
import type {
  OpenViewDataSource,
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";
import {
  assignOpenViewRecordLink,
  getOpenViewRecord,
  linkOpenViewRecords,
  listOpenViewLinks,
  listOpenViewRecordLinks,
  listOpenViewRelationshipFields,
  searchOpenViewLinkTargets,
  unlinkOpenViewRecords,
  type OpenViewRelationship,
  type OpenViewRelationshipField,
} from "../adapters/records-api";
import {
  extendsRead,
  readStamp,
  isAuthorizationDenied,
  recordPageDenial,
  fieldsFirstPageOptions,
} from "../adapters/openview-queries";
import {
  openViewRecordFieldValue,
  openViewRecordTitle,
} from "../domain/record-display";
import {
  LINK_BATCH_LIMIT,
  linkCellText,
  linkDoneMessage,
  linkExtraFields,
  linkQueue,
  linkStopMessage,
} from "../domain/link-table";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { ErrorReference } from "@/components/ui/error-reference";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import {
  useOpenViewDepartmentNames,
  useOpenViewSource,
} from "../hooks/use-openview-catalog";
import { LinksPanelSkeleton } from "./openview-skeletons";

const SEARCHABLE = new Set(["text", "long_text", "email", "url", "select"]);

const linkKeys = {
  fields: (moduleId: string) =>
    ["openview", "record-controls", "link-fields", moduleId] as const,
  links: (recordId: string) =>
    ["openview", "record-controls", "links", recordId] as const,
  // Keep uncertain writes through tab unmounts in this account's QueryClient.
  writeCheck: (recordId: string) =>
    ["openview", "record-controls", "link-write-check", recordId] as const,
  record: (recordId: string) =>
    ["openview", "record-controls", "record", recordId] as const,
};

type RelationshipWriteCheck = {
  id: string;
  state: "writing" | "unknown" | "retry";
  operation: "link" | "unlink";
  fieldId: string;
  sourceRecordId: string;
  targetRecordId: string;
  relationshipId: string | null;
  search: string;
};

type RelationshipLinkState = {
  writeCheck: RelationshipWriteCheck | null;
  setWriteCheck: (next: RelationshipWriteCheck | null) => void;
  getWriteCheck: () => RelationshipWriteCheck | null;
  readLinks: (check: RelationshipWriteCheck) => Promise<OpenViewRelationship[]>;
  storeLinks: (
    next: OpenViewRelationship[],
    check: RelationshipWriteCheck,
  ) => void;
  invalidateLinks: () => void;
  /** Read the links again now, so a picker that stays open drops linked rows. */
  refreshLinks: () => Promise<void>;
};

type RecordLinksPanelProps = {
  record: OpenViewRecord;
  dataSources: readonly OpenViewDataSource[];
  canWrite: boolean;
  onChanged: (message: string) => void;
};

function isBusyRelationship(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 503 &&
    (error.code === "relationship_busy" ||
      error.details === "Relationship operation is temporarily unavailable")
  );
}

function hasUnresolvedWrite(check: RelationshipWriteCheck | null): boolean {
  return check?.state === "writing" || check?.state === "unknown";
}

function containsRelationship(
  links: readonly OpenViewRelationship[],
  expected: Pick<
    RelationshipWriteCheck,
    "fieldId" | "sourceRecordId" | "targetRecordId"
  >,
): boolean {
  return links.some(
    (link) =>
      link.fieldId === expected.fieldId &&
      link.sourceRecordId === expected.sourceRecordId &&
      link.targetRecordId === expected.targetRecordId,
  );
}

/**
 * The department of a linked data source, named only when it differs from the
 * department of the record being viewed, so a person knows where it lives.
 */
function useOtherDepartmentName(
  dataSources: readonly OpenViewDataSource[],
  homeModuleId: string,
  linkedModuleId: string | undefined,
): string | null {
  const homeSource = useOpenViewSource(dataSources, homeModuleId);
  const linkedSource = useOpenViewSource(dataSources, linkedModuleId);
  const home = homeSource?.departmentId;
  const linked = linkedSource?.departmentId;
  const names = useOpenViewDepartmentNames(
    linked && home !== linked ? [linked] : [],
  );
  return home && linked && home !== linked ? (names.get(linked) ?? null) : null;
}

function LinkedRecordName({
  id,
  recordId,
  homeModuleId,
  dataSources,
}: {
  id?: string;
  recordId: string;
  /** The module of the record whose links are shown. */
  homeModuleId: string;
  dataSources: readonly OpenViewDataSource[];
}) {
  const linked = useQuery({
    queryKey: linkKeys.record(recordId),
    queryFn: () => getOpenViewRecord(recordId),
    retry: false,
  });
  const source = useOpenViewSource(dataSources, linked.data?.moduleId);
  const department = useOtherDepartmentName(
    dataSources,
    homeModuleId,
    linked.data?.moduleId,
  );
  if (linked.isPending)
    return (
      <span id={id} className="text-muted-foreground">
        Loading…
      </span>
    );
  if (!linked.data)
    return (
      <span id={id} className="text-muted-foreground">
        Record unavailable
      </span>
    );
  return (
    <span id={id} className="min-w-0">
      <span className="block wrap-anywhere">
        {openViewRecordTitle(linked.data, source?.titleFieldId)}
      </span>
      {source ? (
        <span className="text-muted-foreground block text-xs">
          {department ? `${source.name} · ${department}` : source.name}
        </span>
      ) : null}
    </span>
  );
}

/** The extra target-field cells of a linked record; it reads the record cache. */
function LinkedRecordCells({
  recordId,
  columns,
}: {
  recordId: string;
  columns: readonly OpenViewDataSourceField[];
}) {
  const linked = useQuery({
    queryKey: linkKeys.record(recordId),
    queryFn: () => getOpenViewRecord(recordId),
    retry: false,
  });
  return columns.map((column) => (
    <TableCell
      key={column.id}
      className="text-muted-foreground hidden min-w-0 wrap-anywhere sm:table-cell"
    >
      {linked.data
        ? linkCellText(openViewRecordFieldValue(linked.data, column))
        : "—"}
    </TableCell>
  ));
}

function LinkPicker({
  field,
  record,
  linkedIds,
  dataSources,
  linkState,
  onLinked,
  onCancel,
}: {
  field: OpenViewRelationshipField & { targetModuleId: string };
  record: OpenViewRecord;
  linkedIds: ReadonlySet<string>;
  dataSources: readonly OpenViewDataSource[];
  linkState: RelationshipLinkState;
  onLinked: (message: string) => void;
  onCancel: () => void;
}) {
  const initialCheck =
    linkState.writeCheck?.operation === "link" &&
    linkState.writeCheck.fieldId === field.id
      ? linkState.writeCheck
      : null;
  const [search, setSearch] = useState(initialCheck?.search ?? "");
  const [submitted, setSubmitted] = useState<string | null>(
    initialCheck?.search ?? null,
  );
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorText | null>(null);
  // Several records can be picked at once; the order is the order of saving.
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [running, setRunning] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const pickedTitles = useRef(new Map<string, string>());
  const mounted = useRef(true);
  const searchId = `link-search-${field.id}`;
  useEffect(() => {
    mounted.current = true;
    document.getElementById(searchId)?.focus();
    return () => {
      mounted.current = false;
    };
  }, [searchId]);
  const targetFields = useQuery(fieldsFirstPageOptions(field.targetModuleId));
  const target = useOpenViewSource(dataSources, field.targetModuleId);
  const targetDepartment = useOtherDepartmentName(
    dataSources,
    record.moduleId,
    field.targetModuleId,
  );
  const fields = targetFields.data?.items ?? [];
  const titleField =
    fields.find((item) => item.id === target?.titleFieldId) ??
    fields.find((item) => SEARCHABLE.has(item.type)) ??
    fields[0];
  const extraFields = linkExtraFields(fields, titleField?.id);
  const client = useQueryClient();
  const [resultOffset, setResultOffset] = useState(0);
  const results = useQuery({
    queryKey: [
      "openview",
      "record-controls",
      "link-search",
      field.targetModuleId,
      submitted,
      resultOffset,
      titleField?.id,
      fields.map((item) => item.id),
    ],
    enabled: submitted !== null && targetFields.isSuccess,
    retry: false,
    queryFn: () =>
      searchOpenViewLinkTargets({
        moduleId: field.targetModuleId,
        offset: resultOffset,
        definition: {
          version: 1,
          logic: "and",
          columns: [titleField, ...extraFields].flatMap((item) =>
            item ? [{ fieldId: item.id, expectedType: item.type }] : [],
          ),
          filters: [],
          sort: [],
          deleted: "exclude",
          search: submitted || null,
          searchFields: fields
            .filter((item) => SEARCHABLE.has(item.type))
            .map((item) => ({ fieldId: item.id, expectedType: item.type })),
        },
      }),
  });
  const [resultPages, setResultPages] = useState<{
    search: string;
    items: OpenViewRecord[];
  } | null>(null);
  const candidates = useMemo(
    () => [
      ...(resultPages?.search === submitted ? resultPages.items : []),
      ...(results.data?.items ?? []),
    ],
    [resultPages, submitted, results.data],
  );
  // Only the current candidate collection needs occupancy checks. Exact target
  // filters cannot miss an edge beyond an unrelated field-link page.
  const taken = useQuery({
    queryKey: [
      "openview",
      "record-controls",
      "candidate-occupancy",
      field.id,
      (results.data?.items ?? []).map((item) => item.id),
    ],
    enabled: !field.multipleSources && results.isSuccess,
    queryFn: async ({ signal }) => {
      const occupied: string[] = [];
      // Bound concurrency to one: these are at most the user-requested search
      // pages, never a crawl of the field's complete relationship collection.
      for (const candidate of results.data?.items ?? []) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        const page = await client.fetchQuery({
          queryKey: [
            "openview",
            "record-controls",
            "target-occupancy",
            field.id,
            candidate.id,
          ],
          queryFn: () =>
            listOpenViewLinks({
              fieldId: field.id,
              targetRecordId: candidate.id,
              limit: 1,
              offset: 0,
              signal,
            }),
          staleTime: 0,
        });
        if (page.pagination.count > 0) occupied.push(candidate.id);
      }
      return occupied;
    },
  });
  const takenIds = new Set(taken.data ?? []);

  /** What an authoritative read says about a link whose save was uncertain. */
  const reconcileLink = async (
    check: RelationshipWriteCheck,
  ): Promise<"saved" | "missing" | "unknown" | "stale"> => {
    try {
      const refreshed = await linkState.readLinks(check);
      if (linkState.getWriteCheck()?.id !== check.id) return "stale";
      linkState.storeLinks(refreshed, check);
      if (containsRelationship(refreshed, check)) {
        linkState.setWriteCheck(null);
        if (mounted.current) setError(null);
        return "saved";
      }
      linkState.setWriteCheck({ ...check, state: "retry" });
      return "missing";
    } catch {
      // Keep the unknown result guarded until an authoritative read succeeds.
      return "unknown";
    }
  };

  const checkAgain = async () => {
    const check = linkState.getWriteCheck();
    if (
      !check ||
      check.operation !== "link" ||
      check.fieldId !== field.id ||
      check.state !== "unknown" ||
      pendingId !== null
    )
      return;
    const nextCheck = { ...check, id: crypto.randomUUID() };
    linkState.setWriteCheck(nextCheck);
    setPendingId(nextCheck.targetRecordId);
    setError(null);
    try {
      const outcome = await reconcileLink(nextCheck);
      if (outcome === "saved" && mounted.current)
        onLinked(`Linked in ${field.name}.`);
    } finally {
      setPendingId(null);
    }
  };

  /**
   * Save one link. "unconfirmed" means the save may or may not have happened;
   * the write check then holds the retry or check-again state.
   */
  const linkOne = async (
    targetRecordId: string,
  ): Promise<
    | { status: "saved" }
    | { status: "failed"; message: string; reference: string | undefined }
    | { status: "unconfirmed" }
    | { status: "skipped" }
  > => {
    const unresolved = linkState.getWriteCheck();
    if (pendingId !== null || hasUnresolvedWrite(unresolved))
      return { status: "skipped" };
    const check: RelationshipWriteCheck = {
      id: crypto.randomUUID(),
      state: "writing",
      operation: "link",
      fieldId: field.id,
      sourceRecordId: record.id,
      targetRecordId,
      relationshipId: null,
      search,
    };
    linkState.setWriteCheck(check);
    setPendingId(targetRecordId);
    setError(null);
    try {
      if (field.multipleTargets)
        await linkOpenViewRecords({
          fieldId: field.id,
          sourceRecordId: record.id,
          targetRecordId,
        });
      else
        await assignOpenViewRecordLink({
          fieldId: field.id,
          sourceRecordId: record.id,
          targetRecordId,
        });
      linkState.setWriteCheck(null);
      linkState.invalidateLinks();
      return { status: "saved" };
    } catch (caught) {
      if (isBusyRelationship(caught)) {
        const uncertain = { ...check, state: "unknown" as const };
        linkState.setWriteCheck(uncertain);
        const outcome = await reconcileLink(uncertain);
        if (outcome === "saved") {
          linkState.invalidateLinks();
          return { status: "saved" };
        }
        return { status: "unconfirmed" };
      }
      linkState.setWriteCheck(null);
      const alreadyLinked =
        caught instanceof ApiError &&
        typeof caught.details === "string" &&
        /already has a relationship source/i.test(caught.details);
      const message = alreadyLinked
        ? "That record is already linked from another record in this field. Remove that link first."
        : recordSaveErrorMessage(caught, "The link could not be saved.");
      return {
        status: "failed",
        message,
        reference: alreadyLinked
          ? undefined
          : apiErrorReference(referenceableSaveError(caught)),
      };
    } finally {
      setPendingId(null);
    }
  };

  const choose = async (targetRecordId: string) => {
    const outcome = await linkOne(targetRecordId);
    if (!mounted.current) return;
    if (outcome.status === "saved") onLinked(`Linked in ${field.name}.`);
    else if (outcome.status === "failed")
      setError({ message: outcome.message, reference: outcome.reference });
  };

  const togglePicked = (row: OpenViewRecord, on: boolean) => {
    const title = openViewRecordTitle(row, titleField?.id);
    pickedTitles.current.set(row.id, title);
    setNote("");
    setPicked((current) =>
      on
        ? current.includes(row.id) || current.length >= LINK_BATCH_LIMIT
          ? current
          : [...current, row.id]
        : current.filter((id) => id !== row.id),
    );
  };

  /** Save the picked records one at a time; stop at the first that fails. */
  const linkPicked = async () => {
    const queue = linkQueue(picked, linkedIds);
    if (queue.length === 0 || running) return;
    setNote("");
    setError(null);
    let saved = 0;
    setRunning({ done: 0, total: queue.length });
    try {
      for (const id of queue) {
        const outcome = await linkOne(id);
        if (!mounted.current) return;
        if (outcome.status === "saved") {
          saved += 1;
          setRunning({ done: saved, total: queue.length });
          setPicked((current) => current.filter((item) => item !== id));
          continue;
        }
        if (saved > 0) await linkState.refreshLinks();
        const title = pickedTitles.current.get(id) ?? "That record";
        if (outcome.status === "failed")
          setError({
            message: linkStopMessage({
              saved,
              total: queue.length,
              title,
              reason: outcome.message,
            }),
            reference: outcome.reference,
          });
        else
          setNote(
            linkStopMessage({
              saved,
              total: queue.length,
              title,
              reason: null,
            }),
          );
        return;
      }
      onLinked(linkDoneMessage(saved, field.name));
    } finally {
      if (mounted.current) setRunning(null);
    }
  };

  const currentCheck = linkState.writeCheck;
  const unresolvedCheck = hasUnresolvedWrite(currentCheck);
  const retryTargetId =
    currentCheck?.state === "retry" &&
    currentCheck.operation === "link" &&
    currentCheck.fieldId === field.id
      ? currentCheck.targetRecordId
      : null;
  const resolutionNotice =
    currentCheck?.state === "unknown" &&
    currentCheck.operation === "link" &&
    currentCheck.fieldId === field.id
      ? pendingId === null
        ? "We couldn’t confirm whether the link was saved. Check again before retrying."
        : ""
      : retryTargetId
        ? "The link was not saved. Try again."
        : "";
  const visibleError: ApiErrorText | null =
    error ?? (resolutionNotice ? errorTextFor(resolutionNotice) : null);

  const rows = candidates.filter(
    (row) =>
      row.id !== record.id && !linkedIds.has(row.id) && !takenIds.has(row.id),
  );
  const multi = field.multipleTargets;
  const busy = pendingId !== null || unresolvedCheck || running !== null;
  const allPicked =
    rows.length > 0 && rows.every((row) => picked.includes(row.id));
  const toggleAll = (on: boolean) => {
    setNote("");
    for (const row of rows)
      pickedTitles.current.set(
        row.id,
        openViewRecordTitle(row, titleField?.id),
      );
    setPicked((current) =>
      on
        ? [
            ...current,
            ...rows.map((row) => row.id).filter((id) => !current.includes(id)),
          ].slice(0, LINK_BATCH_LIMIT)
        : current.filter((id) => !rows.some((row) => row.id === id)),
    );
  };
  return (
    <div className="bg-muted shadow-well rounded-concentric flex min-w-0 flex-col gap-3 border p-3 [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)]">
      <form
        className="flex min-w-0 flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (submitted === search.trim() && resultOffset === 0) {
            void results.refetch();
            if (!field.multipleSources) void taken.refetch();
          }
          setSubmitted(search.trim());
          setResultOffset(0);
          setResultPages(null);
        }}
      >
        <Field className="min-w-0 basis-full sm:flex-1 sm:basis-auto">
          <FieldLabel htmlFor={`link-search-${field.id}`}>
            Find a record in {target?.name ?? "the linked data source"}
            {targetDepartment ? (
              <span className="text-muted-foreground font-normal">
                {` · ${targetDepartment}`}
              </span>
            ) : null}
          </FieldLabel>
          <Input
            id={searchId}
            className="min-h-11"
            value={search}
            maxLength={240}
            disabled={unresolvedCheck}
            onChange={(event) => {
              const next = event.target.value;
              setSearch(next);
              const check = linkState.getWriteCheck();
              if (
                check?.state === "retry" &&
                check.operation === "link" &&
                check.fieldId === field.id &&
                check.search !== next
              )
                linkState.setWriteCheck(null);
            }}
          />
        </Field>
        <DisabledReason
          stable
          reason={
            !targetFields.isSuccess
              ? "Wait for the fields to load."
              : unresolvedCheck
                ? "Wait for the link check to finish."
                : null
          }
        >
          <Button
            type="submit"
            variant="outline"
            className="min-h-11"
            disabled={!targetFields.isSuccess || unresolvedCheck}
          >
            Search records
          </Button>
        </DisabledReason>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11"
          onClick={onCancel}
          disabled={unresolvedCheck || running !== null}
        >
          Cancel
        </Button>
      </form>
      {targetFields.isError ? (
        <p role="alert" className="text-destructive text-sm">
          The linked data source is not available to you.
        </p>
      ) : null}
      {visibleError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {visibleError.message}
            <ErrorReference id={visibleError.reference} />
          </p>
          {currentCheck?.state === "unknown" &&
          currentCheck.operation === "link" &&
          currentCheck.fieldId === field.id &&
          pendingId === null ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={pendingId !== null}
              onClick={() => void checkAgain()}
            >
              Check again
            </Button>
          ) : null}
        </div>
      ) : null}
      {note ? (
        <p role="status" className="text-muted-foreground text-sm">
          {note}
        </p>
      ) : null}
      {currentCheck?.operation === "link" &&
      currentCheck.fieldId === field.id &&
      currentCheck.state === "writing" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Saving this link…
        </p>
      ) : null}
      {currentCheck?.operation === "link" &&
      currentCheck.fieldId === field.id &&
      currentCheck.state === "unknown" &&
      pendingId !== null ? (
        <p role="status" className="text-muted-foreground text-sm">
          Checking whether the link was saved…
        </p>
      ) : null}
      {submitted === null ? null : results.isPending ||
        (!field.multipleSources && taken.isPending) ? (
        <p role="status" className="text-muted-foreground text-sm">
          Searching…
        </p>
      ) : results.isError || (!field.multipleSources && taken.isError) ? (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(
            results.error ?? taken.error,
            "Records could not be searched. Try the search again.",
          )}
          <ErrorReference
            id={apiErrorReference(results.error ?? taken.error)}
          />
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {field.multipleSources
            ? "No records to link. Try another search."
            : "No records to link. Records already linked from another record are not listed. Try another search."}
        </p>
      ) : (
        <Table aria-label={`Records to link in ${field.name}`}>
          <TableHeader>
            <TableRow>
              {multi ? (
                <TableHead className="w-11 p-0">
                  <label className="flex min-h-11 min-w-11 items-center justify-center">
                    <Checkbox
                      aria-label="Select all records on this page"
                      checked={allPicked}
                      disabled={busy}
                      onCheckedChange={(on) => toggleAll(on)}
                    />
                  </label>
                </TableHead>
              ) : null}
              <TableHead>{titleField?.name ?? "Record"}</TableHead>
              {extraFields.map((extra) => (
                <TableHead key={extra.id} className="hidden sm:table-cell">
                  {extra.name}
                </TableHead>
              ))}
              <TableHead className="w-24">
                <span className="sr-only">Action</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const title = openViewRecordTitle(row, titleField?.id);
              const isPicked = picked.includes(row.id);
              return (
                <TableRow
                  key={row.id}
                  data-state={isPicked ? "selected" : undefined}
                >
                  {multi ? (
                    <TableCell className="w-11 p-0">
                      <label className="flex min-h-11 min-w-11 items-center justify-center">
                        <Checkbox
                          aria-label={`Select ${title}`}
                          checked={isPicked}
                          disabled={
                            busy ||
                            (!isPicked && picked.length >= LINK_BATCH_LIMIT)
                          }
                          onCheckedChange={(on) => togglePicked(row, on)}
                        />
                      </label>
                    </TableCell>
                  ) : null}
                  <TableCell className="min-w-0 text-sm wrap-anywhere whitespace-normal">
                    {title}
                  </TableCell>
                  {extraFields.map((extra) => (
                    <TableCell
                      key={extra.id}
                      className="text-muted-foreground hidden text-sm wrap-anywhere whitespace-normal sm:table-cell"
                    >
                      {linkCellText(openViewRecordFieldValue(row, extra))}
                    </TableCell>
                  ))}
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 shrink-0"
                      aria-label={
                        pendingId === row.id &&
                        currentCheck?.state === "unknown"
                          ? `Checking whether ${title} was saved`
                          : `${retryTargetId === row.id ? "Try again to link" : "Link"} ${title}`
                      }
                      disabled={busy}
                      onClick={() => void choose(row.id)}
                    >
                      {pendingId === row.id && currentCheck?.state === "unknown"
                        ? "Checking…"
                        : pendingId === row.id
                          ? "Linking…"
                          : retryTargetId === row.id
                            ? "Try again"
                            : "Link"}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {results.data?.pagination.hasMore ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start"
          disabled={
            results.isFetching ||
            unresolvedCheck ||
            (!field.multipleSources && !taken.isSuccess)
          }
          onClick={() => {
            if (!results.data || submitted === null) return;
            setResultPages({
              search: submitted,
              items: candidates.filter((item) => !takenIds.has(item.id)),
            });
            setResultOffset(
              results.data.pagination.offset + results.data.pagination.count,
            );
          }}
        >
          Load more records to link
        </Button>
      ) : null}
      {multi && picked.length > 0 ? (
        <div
          role="group"
          aria-label="Selected records"
          className="bg-popover rounded-concentric sticky bottom-0 flex flex-wrap items-center gap-2 border p-2 shadow-md [--r-border:1px] [--r-inset:12px] [--r-parent:var(--radius-min)]"
        >
          <span className="text-sm" aria-live="polite">
            {picked.length} selected
          </span>
          {picked.length >= LINK_BATCH_LIMIT ? (
            <span className="text-muted-foreground text-xs">
              {`You can link up to ${LINK_BATCH_LIMIT} records at a time.`}
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            disabled={busy}
            onClick={() => {
              setPicked([]);
              setNote("");
            }}
          >
            Clear
          </Button>
          <Button
            type="button"
            className="ml-auto min-h-11"
            disabled={busy}
            onClick={() => void linkPicked()}
          >
            {running
              ? `Linking ${Math.min(running.done + 1, running.total)} of ${running.total}…`
              : picked.length === 1
                ? "Link 1 record"
                : `Link ${picked.length} records`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function FieldLinks({
  field,
  record,
  links,
  dataSources,
  canChange,
  linkState,
  onChanged,
}: {
  field: OpenViewRelationshipField;
  record: OpenViewRecord;
  links: readonly OpenViewRelationship[];
  dataSources: readonly OpenViewDataSource[];
  canChange: boolean;
  linkState: RelationshipLinkState;
  onChanged: (message: string) => void;
}) {
  const fieldCheck =
    linkState.writeCheck?.fieldId === field.id ? linkState.writeCheck : null;
  const [picking, setPicking] = useState(fieldCheck?.operation === "link");
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAddOnClose = useRef(false);
  const namePrefix = useId();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (picking || !focusAddOnClose.current) return;
    focusAddOnClose.current = false;
    // Restore focus before the dialog recovers from the removed Cancel button.
    addRef.current?.focus();
  }, [picking]);
  const closePicker = () => {
    const check = linkState.getWriteCheck();
    if (hasUnresolvedWrite(check)) return;
    if (
      check?.state === "retry" &&
      check.operation === "link" &&
      check.fieldId === field.id
    )
      linkState.setWriteCheck(null);
    focusAddOnClose.current = true;
    setPicking(false);
  };
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorText | null>(null);
  // Linking needs read access to the target; a data source the person cannot
  // read is absent from their catalog, so no Add link is offered for it.
  const targetSource = useOpenViewSource(dataSources, field.targetModuleId);
  const targetModuleId = targetSource?.id ?? null;
  const full = !field.multipleTargets && links.length > 0;
  // The extra columns come from the record read each row already makes.
  const targetFields = useQuery({
    ...fieldsFirstPageOptions(targetModuleId ?? ""),
    enabled: targetModuleId !== null && links.length > 0,
  });
  const extraFields = linkExtraFields(
    targetFields.data?.items ?? [],
    targetSource?.titleFieldId,
  );

  const reconcileUnlink = async (check: RelationshipWriteCheck) => {
    try {
      const refreshed = await linkState.readLinks(check);
      if (linkState.getWriteCheck()?.id !== check.id) return;
      linkState.storeLinks(refreshed, check);
      const stillPresent = refreshed.some(
        (link) => link.id === check.relationshipId,
      );
      if (!stillPresent) {
        linkState.setWriteCheck(null);
        if (mounted.current) {
          setError(null);
          onChanged(`Link removed from ${field.name}.`);
        }
        return;
      }
      linkState.setWriteCheck({ ...check, state: "retry" });
    } catch {
      // Keep the unknown result guarded until an authoritative read succeeds.
    }
  };

  const checkUnlinkAgain = async () => {
    const check = linkState.getWriteCheck();
    if (
      !check ||
      check.operation !== "unlink" ||
      check.fieldId !== field.id ||
      check.state !== "unknown" ||
      check.relationshipId === null ||
      pendingId !== null
    )
      return;
    const nextCheck = { ...check, id: crypto.randomUUID() };
    linkState.setWriteCheck(nextCheck);
    setPendingId(nextCheck.relationshipId);
    setError(null);
    try {
      await reconcileUnlink(nextCheck);
    } finally {
      setPendingId(null);
    }
  };

  const unlink = async (link: OpenViewRelationship) => {
    const unresolved = linkState.getWriteCheck();
    if (pendingId !== null || hasUnresolvedWrite(unresolved)) return;
    const check: RelationshipWriteCheck = {
      id: crypto.randomUUID(),
      state: "writing",
      operation: "unlink",
      fieldId: field.id,
      sourceRecordId: link.sourceRecordId,
      targetRecordId: link.targetRecordId,
      relationshipId: link.id,
      search: "",
    };
    linkState.setWriteCheck(check);
    setPendingId(link.id);
    setError(null);
    try {
      await unlinkOpenViewRecords(link.id);
      linkState.setWriteCheck(null);
      linkState.invalidateLinks();
      if (mounted.current) onChanged(`Link removed from ${field.name}.`);
    } catch (caught) {
      if (isBusyRelationship(caught)) {
        const uncertain = { ...check, state: "unknown" as const };
        linkState.setWriteCheck(uncertain);
        await reconcileUnlink(uncertain);
      } else {
        linkState.setWriteCheck(null);
        if (mounted.current)
          setError(
            errorTextFor(
              recordSaveErrorMessage(caught, "The link could not be removed."),
              referenceableSaveError(caught),
            ),
          );
      }
    } finally {
      setPendingId(null);
    }
  };

  const allWritesBlocked = hasUnresolvedWrite(linkState.writeCheck);
  const resolutionNotice =
    fieldCheck?.state === "unknown" && fieldCheck.operation === "unlink"
      ? pendingId === null
        ? "We couldn’t confirm whether the link was removed. Check again before retrying."
        : ""
      : fieldCheck?.state === "retry" && fieldCheck.operation === "unlink"
        ? "The link is still present. Try again."
        : "";
  const visibleError: ApiErrorText | null =
    error ?? (resolutionNotice ? errorTextFor(resolutionNotice) : null);

  return (
    <section className="flex min-w-0 flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{field.name}</h3>
        {canChange && targetModuleId && !picking ? (
          <Button
            ref={addRef}
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setPicking(true)}
            disabled={allWritesBlocked}
          >
            {full ? "Replace link" : "Add link"}
          </Button>
        ) : null}
      </div>
      {links.length === 0 ? (
        <p className="text-muted-foreground text-sm">No linked records.</p>
      ) : (
        <Table aria-label={`Linked records in ${field.name}`}>
          <TableHeader>
            <TableRow>
              <TableHead>Record</TableHead>
              {extraFields.map((extra) => (
                <TableHead key={extra.id} className="hidden sm:table-cell">
                  {extra.name}
                </TableHead>
              ))}
              {canChange ? (
                <TableHead className="w-28">
                  <span className="sr-only">Action</span>
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {links.map((link) => (
              <TableRow key={link.id}>
                <TableCell className="min-w-0 text-sm whitespace-normal">
                  <LinkedRecordName
                    id={`${namePrefix}-${link.id}`}
                    recordId={link.targetRecordId}
                    homeModuleId={record.moduleId}
                    dataSources={dataSources}
                  />
                </TableCell>
                <LinkedRecordCells
                  recordId={link.targetRecordId}
                  columns={extraFields}
                />
                {canChange ? (
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-11 shrink-0"
                      aria-describedby={`${namePrefix}-${link.id}`}
                      disabled={pendingId !== null || allWritesBlocked}
                      onClick={() => void unlink(link)}
                    >
                      {pendingId === link.id && fieldCheck?.state === "unknown"
                        ? "Checking…"
                        : pendingId === link.id
                          ? "Removing…"
                          : fieldCheck?.state === "retry" &&
                              fieldCheck.operation === "unlink" &&
                              fieldCheck.relationshipId === link.id
                            ? "Try again"
                            : "Remove link"}
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {visibleError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {visibleError.message}
            <ErrorReference id={visibleError.reference} />
          </p>
          {fieldCheck?.state === "unknown" &&
          fieldCheck.operation === "unlink" &&
          pendingId === null ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={pendingId !== null}
              onClick={() => void checkUnlinkAgain()}
            >
              Check again
            </Button>
          ) : null}
        </div>
      ) : null}
      {fieldCheck?.operation === "unlink" && fieldCheck.state === "writing" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Removing this link…
        </p>
      ) : null}
      {fieldCheck?.operation === "unlink" &&
      fieldCheck.state === "unknown" &&
      pendingId !== null ? (
        <p role="status" className="text-muted-foreground text-sm">
          Checking whether the link was removed…
        </p>
      ) : null}
      {picking && targetModuleId ? (
        <LinkPicker
          field={{ ...field, targetModuleId }}
          record={record}
          linkedIds={new Set(links.map((link) => link.targetRecordId))}
          dataSources={dataSources}
          linkState={linkState}
          onCancel={closePicker}
          onLinked={(message) => {
            closePicker();
            onChanged(message);
          }}
        />
      ) : null}
    </section>
  );
}

/** The Linked records tab: links this record makes, and links to it. */
export function RecordLinksPanel({
  record,
  dataSources,
  canWrite,
  onChanged,
}: RecordLinksPanelProps) {
  const client = useQueryClient();
  const fields = useQuery({
    queryKey: linkKeys.fields(record.moduleId),
    queryFn: () => listOpenViewRelationshipFields(record.moduleId),
    retry: false,
  });
  const links = useQuery({
    queryKey: linkKeys.links(record.id),
    queryFn: () => listOpenViewRecordLinks(record.id),
    retry: false,
  });
  const [moreFields, setMoreFields] = useState<{
    readAt: number;
    items: OpenViewRelationshipField[];
    hasMore: boolean;
    nextOffset: number;
  } | null>(null);
  const [moreLinks, setMoreLinks] = useState<{
    readAt: number;
    items: OpenViewRelationship[];
    hasMore: boolean;
    nextCursor: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useErrorText();
  const fieldExtension =
    moreFields && extendsRead(moreFields.readAt, fields) ? moreFields : null;
  const linkExtension =
    moreLinks && extendsRead(moreLinks.readAt, links) ? moreLinks : null;
  const fieldItems = [
    ...(fields.data?.items ?? []),
    ...(fieldExtension?.items ?? []),
  ];
  const linkItems = [
    ...(links.data?.items ?? []),
    ...(linkExtension?.items ?? []),
  ];
  const fieldsHasMore =
    fieldExtension?.hasMore ?? fields.data?.pagination.hasMore ?? false;
  const linksHasMore =
    linkExtension?.hasMore ?? links.data?.pagination.hasMore ?? false;
  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    setMoreError("");
    const fieldReadAt = readStamp(fields);
    const linkReadAt = readStamp(links);
    try {
      const [fieldPage, linkPage] = await Promise.all([
        fieldsHasMore
          ? listOpenViewRelationshipFields(record.moduleId, {
              limit: 100,
              offset:
                fieldExtension?.nextOffset ??
                fields.data?.pagination.count ??
                0,
            })
          : null,
        linksHasMore
          ? listOpenViewRecordLinks(record.id, {
              limit: 100,
              cursor:
                (linkExtension
                  ? linkExtension.nextCursor
                  : links.data?.pagination.nextCursor) ?? undefined,
            })
          : null,
      ]);
      if (fieldPage)
        setMoreFields({
          readAt: fieldReadAt,
          items: [...(fieldExtension?.items ?? []), ...fieldPage.items],
          hasMore: fieldPage.pagination.hasMore,
          nextOffset: fieldPage.pagination.offset + fieldPage.pagination.count,
        });
      if (linkPage)
        setMoreLinks({
          readAt: linkReadAt,
          items: [...(linkExtension?.items ?? []), ...linkPage.items],
          hasMore: linkPage.pagination.hasMore,
          nextCursor: linkPage.pagination.nextCursor,
        });
    } catch (caught) {
      if (isAuthorizationDenied(caught)) {
        recordPageDenial(
          client,
          [linkKeys.fields(record.moduleId), linkKeys.links(record.id)],
          caught,
        );
        return;
      }
      setMoreError(
        apiErrorMessage(
          caught,
          "More linked records could not be loaded. Try again.",
        ),
        caught,
      );
    } finally {
      setLoadingMore(false);
    }
  };
  const writeCheckKey = linkKeys.writeCheck(record.id);
  const writeCheckQuery = useQuery<RelationshipWriteCheck | null>({
    queryKey: writeCheckKey,
    queryFn: async () => null,
    enabled: false,
    initialData: null,
    gcTime: Infinity,
  });
  useEffect(() => {
    const queryKey = linkKeys.writeCheck(record.id);
    return () => {
      if (client.getQueryData<RelationshipWriteCheck | null>(queryKey) === null)
        client.removeQueries({ queryKey, exact: true });
    };
  }, [client, record.id]);
  const linkState: RelationshipLinkState = {
    writeCheck: writeCheckQuery.data,
    setWriteCheck: (next) => client.setQueryData(writeCheckKey, next),
    getWriteCheck: () =>
      client.getQueryData<RelationshipWriteCheck | null>(writeCheckKey) ?? null,
    readLinks: async (check) =>
      (
        await listOpenViewLinks({
          fieldId: check.fieldId,
          sourceRecordId: check.sourceRecordId,
          targetRecordId: check.targetRecordId,
          limit: 1,
          offset: 0,
        })
      ).items,
    storeLinks: (next, check) => {
      client.setQueryData(
        linkKeys.links(record.id),
        (
          previous:
            Awaited<ReturnType<typeof listOpenViewRecordLinks>> | undefined,
        ) =>
          previous
            ? {
                ...previous,
                items: [
                  ...previous.items.filter(
                    (item) => !containsRelationship([item], check),
                  ),
                  ...next,
                ],
              }
            : previous,
      );
      setMoreLinks(null);
    },
    invalidateLinks: () => {
      void client.invalidateQueries({
        queryKey: linkKeys.links(record.id),
        refetchType: "none",
      });
    },
    refreshLinks: () =>
      client.invalidateQueries({ queryKey: linkKeys.links(record.id) }),
  };
  const changed = (message: string) => {
    void client.invalidateQueries({ queryKey: linkKeys.links(record.id) });
    onChanged(message);
  };

  if (fields.isPending || links.isPending)
    return (
      <LoadingRegion
        loading
        label="Loading linked records…"
        className="min-w-0"
        skeleton={
          <LinksPanelSkeleton
            fieldNames={
              fields.data ? fieldItems.map((field) => field.name) : undefined
            }
            showLinkedFrom={Boolean(fields.data) && fieldItems.length === 0}
            showActions={canWrite && !record.isDeleted}
          />
        }
      />
    );
  if (fields.isError || links.isError)
    return (
      <ReadError
        className="my-4"
        message="Linked records could not be loaded."
        reference={apiErrorReference(fields.error ?? links.error)}
        onRetry={() => {
          void fields.refetch();
          void links.refetch();
        }}
      />
    );

  const outgoing = linkItems.filter(
    (link) => link.sourceRecordId === record.id,
  );
  const incoming = linkItems.filter(
    (link) => link.targetRecordId === record.id,
  );
  const canChange = canWrite && !record.isDeleted;
  return (
    <div className="flex min-w-0 flex-col">
      {record.isDeleted ? (
        <Alert role="note" className="mb-2">
          Links of a deleted record are hidden. Restore the record to see and
          change them.
        </Alert>
      ) : null}
      {fieldItems.length === 0 && incoming.length === 0 ? (
        <p className="text-muted-foreground py-4 text-sm">
          This data source has no link fields, and no records link to this
          record.
        </p>
      ) : null}
      <div className="divide-y">
        {fieldItems.map((field) => (
          <FieldLinks
            key={field.id}
            field={field}
            record={record}
            links={outgoing.filter((link) => link.fieldId === field.id)}
            dataSources={dataSources}
            canChange={canChange}
            linkState={linkState}
            onChanged={changed}
          />
        ))}
      </div>
      {incoming.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-2 border-t py-3">
          <h3 className="text-sm font-medium">Linked from</h3>
          <Table aria-label="Records linked from">
            <TableHeader>
              <TableRow>
                <TableHead>Record</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {incoming.map((link) => (
                <TableRow key={link.id}>
                  <TableCell className="min-w-0 text-sm whitespace-normal">
                    <LinkedRecordName
                      recordId={link.sourceRecordId}
                      homeModuleId={record.moduleId}
                      dataSources={dataSources}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      {moreError ? (
        <p role="alert" className="text-destructive text-sm">
          {moreError.message}
          <ErrorReference id={moreError.reference} />
        </p>
      ) : null}
      {fieldsHasMore || linksHasMore ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? "Loading linked records…" : "Load more linked records"}
        </Button>
      ) : null}
    </div>
  );
}
