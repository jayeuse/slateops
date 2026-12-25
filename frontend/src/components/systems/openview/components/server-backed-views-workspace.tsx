"use client";
import {
  useFeatureReady,
  useHasFeature,
} from "../../shared/adapters/license-api";
import { EditionPreview } from "../../shared/components/edition-preview";
import { useDisplayRegion } from "@/components/use-display-region";

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import { ApiContractError, ApiError } from "@/lib/api";
import {
  apiErrorMessage,
  apiErrorReference,
  isEditionRefusal,
  type ApiErrorText,
} from "@/lib/api-errors";
import {
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  MoreHorizontal,
  Plus,
  X,
} from "lucide-react";
import { ReadError } from "@/components/ui/read-error";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet";
import { PageHeader } from "@/components/page-header";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { cn } from "@/lib/utils";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import {
  queryOpenViewGroupedRecords,
  type OpenViewGroupSelector,
  type OpenViewGroupedRecordsResult,
} from "../adapters/analytics-api";
import {
  archiveOpenViewSavedView,
  createOpenViewSavedView,
  getOpenViewConflict,
  getOpenViewSavedView,
  queryOpenViewRecords,
  restoreOpenViewSavedView,
  updateOpenViewSavedView,
  type OpenViewDataSourceField,
  type OpenViewQueryDefinition,
  type OpenViewRecord,
  type OpenViewSavedView,
} from "../adapters/views-api";
import {
  allFieldsOptions,
  authMeOptions,
  invalidatesRecords,
  moduleFieldKeys,
  openViewKeys,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  departmentModulesOptions,
  moduleGuardsOptions,
  relationshipFieldsAllOptions,
} from "../adapters/automations-queries";
import {
  invalidateAutomationRuleQueries,
  moduleRulesOptions,
  ruleTargetsOptions,
} from "../adapters/rules-queries";
import type { CalculatedField } from "../adapters/calculated-fields-api";
import type { ModuleGuard } from "../adapters/guards-api";
import {
  getModuleAutomation,
  getModuleAutomationRefusal,
  updateModuleAutomation,
  type ModuleAutomation,
} from "../adapters/rules-api";
import { workspaceCalendarQueryOptions } from "../../manage/adapters/workspace-api";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorReference } from "@/components/ui/error-reference";
import type { RecordInPlaceStatus } from "../domain/record-inplace-change";
import {
  DELETE_UNDO_WORDS,
  deleteUndoFailure,
} from "../domain/record-inplace-change";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Button } from "@/components/ui/button";
import { LayoutMenu } from "./layout-menu";
import { MAX_VIEW_FILTERS, RecordFilterBar } from "./record-filter-bar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  GuardedWorkspaceLink,
  useWorkspaceNavigationGuard,
} from "@/components/workspace-navigation-guard";
import {
  createPostLinkTotalDraft,
  type BuilderDraft,
} from "../domain/calculated-builder";
import { serializeOpenViewUrl } from "../domain/model";
import { canManageOpenView, openViewLevel } from "../domain/manage-access";
import {
  appliedDefinition,
  changedSavedViewFields,
  draftForView,
  duplicateViewName,
  emptyDefinition,
  emptyPresentation,
  hasInvalidRangeFilter,
  hasUnsafeIntegerFilter,
  isFilterApplied,
  normalizeFilterValues,
  upsertSavedView,
} from "../domain/server-view-draft";
import type { SavedDraft } from "../domain/server-view-draft";
import {
  recordStaysInGroup,
  recordStaysInList,
} from "../domain/record-list-match";
import {
  decodeTemporaryView,
  encodeTemporaryView,
  parseTemporaryView,
  TEMPORARY_VIEW_PARAM,
} from "../domain/temporary-view";
import { useServerViewsResource } from "../hooks/use-server-views-resource";
import { LiveGroupedResults } from "./live-grouped-results";
import {
  LiveRecordInspector,
  recordTitle,
  recordUpdatedDate,
  type RecordInspectionContext,
  type RecordInspectionPage,
} from "./record-sheet";
import {
  LiveRecordResults,
  useNarrowScreen,
  type ChoiceCellRenderer,
} from "./live-record-results";
import { batchUpdateOpenViewRecords } from "../adapters/record-batch-api";
import type { RecordBatchItem } from "../adapters/record-batch-api";
import {
  deleteOpenViewRecord,
  restoreOpenViewRecord,
} from "../adapters/records-api";
import {
  changeItems,
  changeOptions,
  changesFromList,
  emptySelection,
  filterByCondition,
  replacedByShowOnly,
  runListChange,
  selectedOnPage,
  showOnlyCondition,
  showOnlyOffered,
  toggleAllRows,
  toggleRow,
  undoSent,
  type ListChangeNotice,
  type RowSelection,
  type SentRecord,
} from "../domain/record-batch-change";
import { selectOptions } from "../domain/record-form";
import { RECORD_MENU_BUSY_REASON } from "../domain/record-menu";
import {
  openViewEffectiveFieldType,
  openViewRecordFieldValue,
} from "../domain/record-display";
import { ChoiceCellMenu } from "./choice-cell-menu";
import {
  ListChangeActions,
  ListChangeWords,
  RecordSelectionBar,
} from "./record-selection-bar";
import { useCreatedRecord } from "../hooks/use-created-record";
import { RecordCreateDialog } from "./record-create-dialog";
import { ModulePageSwitch } from "./module-page-switch";
import {
  automationsSummaryText,
  ModuleAutomations,
} from "./module-automations";
import {
  CalculatedFieldEditor,
  type CalculatedFieldEditorField,
} from "./calculated-field-editor";
import { CalculatedLinkEditor } from "./calculated-link-editor";
import {
  CalculatedFieldDeleteDialog,
  type CalculatedFieldDeleteTarget,
} from "./calculated-field-delete-dialog";
import { GuardDeleteDialog, GuardEditor } from "./guard-editor";
import { RuleDeleteDialog } from "./module-rules-section";
import { RuleEditor } from "./rule-editor";
import { RuleRunsPanel } from "./rule-runs-panel";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import {
  afterCreateColumnOutcome,
  appendCalculatedColumnToDefinition,
  resolveDisplayFields,
} from "../domain/calculated-column-steps";
import {
  ModuleSheets,
  RecordSheetsPanel,
  RecordSheetsTabLabel,
} from "./sheet-lists";
import { moduleWorksheetsOptions } from "../adapters/worksheet-queries";
import {
  MakeReportFromViewItem,
  ModuleReports,
  type ReportsRoute,
} from "./module-reports";
import {
  ReportRecipeEditor,
  type ReportDialogTarget,
} from "./report-recipe-editor";
import {
  moduleReportListOptions,
  reportKeys,
} from "../adapters/report-queries";
import type { OpenViewReport } from "../adapters/reports-api";
import type { ReportViewSource } from "./report-draft";
import { ExportDialog } from "./export-dialog";
import { useOpenViewAccessDenied } from "../adapters/openview-access";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import { reportDone, reportError, reportUndoable } from "@/lib/feedback";
import { SavedViewColumnControls } from "./saved-view-column-controls";
import { SavedViewAdvancedControls } from "./saved-view-advanced-controls";
import {
  ModulePageSwitchSkeleton,
  RecordCardsSkeleton,
  RecordTableSkeleton,
  ViewsWorkspaceSkeleton,
} from "./openview-skeletons";
import { Skeleton } from "@/components/ui/skeleton";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type SaveConflict = {
  base: OpenViewSavedView;
  latest: OpenViewSavedView;
  local: SavedDraft;
};
/** Table and Grid (BR77, N7); each can group its records. */
type SavedViewLayout = OpenViewSavedView["presentation"]["layout"];
const GROUP_PAGE_SIZE = FULL_PAGE_SIZE;
const RECORD_PAGE_SIZE = FULL_PAGE_SIZE;
/** The module page's search, where focus returns when nothing else fits. */
const SEARCH_ID = "openview-search";
const RECORDS_QUERY_ROOT = ["views-records"] as const;
const recordsModuleKey = (moduleId: string) =>
  [...RECORDS_QUERY_ROOT, moduleId] as const;
const recordListKey = (moduleId: string, definition: OpenViewQueryDefinition) =>
  [...recordsModuleKey(moduleId), "list", definition] as const;
const recordLookupKey = (moduleId: string, recordId: string) =>
  [...recordsModuleKey(moduleId), "lookup", recordId] as const;
const groupedGroupsKey = (
  moduleId: string,
  definition: OpenViewQueryDefinition,
  groupBy: string,
) => [...recordsModuleKey(moduleId), "groups", groupBy, definition] as const;
const groupedMembersKey = (
  moduleId: string,
  definition: OpenViewQueryDefinition,
  groupBy: string,
  selectedGroup: OpenViewGroupSelector,
) =>
  [
    ...recordsModuleKey(moduleId),
    "members",
    groupBy,
    groupSelectorKey(selectedGroup),
    definition,
  ] as const;
type GroupedGroup = OpenViewGroupedRecordsResult["groups"][number];
type RecordList = ReturnType<typeof useInfiniteList<OpenViewRecord>>;
type GroupsList = ReturnType<typeof useInfiniteList<GroupedGroup>>;
const WIDE_QUERY = "(min-width: 80rem)";
function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
function useWideScreen(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
}

// The record panel's Appears in, apart from OpenView's first load (F8).
const RecordAppearsIn = lazy(() => import("./sheet-appears-in"));
// The running view action, also the meta line's status. A button that
// starts one compares against it to show its own busy state (TASK-0061).
const UPDATING_VIEW = "Updating saved view…";
const SAVING_VIEW = "Saving saved view…";
const ARCHIVING_VIEW = "Archiving saved view…";
// A view action blocks every other view button until it ends.
const WAIT_FOR_ACTION = "Wait for the current action to finish.";

type PendingNavigation = {
  href: string;
  resume: () => void;
  discardDraft: boolean;
} | null;

function isUuid(value: string | null): value is string {
  return value !== null && UUID_PATTERN.test(value);
}

function isSavedViewLayout(value: string): value is SavedViewLayout {
  return value === "table" || value === "grid";
}

function groupSelectorForValue(value: string | null): OpenViewGroupSelector {
  return value === null ? { kind: "unspecified" } : { kind: "value", value };
}

function groupSelectorKey(group: OpenViewGroupSelector | null): string {
  if (group === null) return "none";
  return group.kind === "unspecified" ? "unspecified" : `value:${group.value}`;
}

function groupName(value: string | null, label: string): string {
  if (value === null) return "Unspecified";
  if (value === "") return "Blank value";
  return label;
}

function quickSortLabel(
  field: OpenViewDataSourceField,
  direction: "asc" | "desc",
) {
  const order = ["date", "datetime"].includes(field.type)
    ? direction === "desc"
      ? "Newest"
      : "Oldest"
    : ["number", "decimal", "int"].includes(field.type)
      ? direction === "desc"
        ? "High to low"
        : "Low to high"
      : direction === "desc"
        ? "Z to A"
        : "A to Z";
  return `${field.name} · ${order}`;
}

/** Replace the temporary View changes without a navigation or history entry. */
/** The history-state key of the entry a "Show only" left (SI-C1.4). */
const SHOW_ONLY_MARK = "openviewShowOnly";

function replaceTemporaryChanges(value: string | null) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(TEMPORARY_VIEW_PARAM, value);
  else url.searchParams.delete(TEMPORARY_VIEW_PARAM);
  // Next syncs useSearchParams only for calls without its own history state.
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

import {
  selectedFieldIds,
  useOpenViewDepartmentNames,
  useOpenViewSelectedFields,
} from "../hooks/use-openview-catalog";
import { toast } from "@/components/ui/toast";
import { useErrorText } from "@/lib/use-error-text";
import { listCountText } from "@/lib/list-pagination";

function DepartmentName({
  departmentId,
  fallback,
}: {
  departmentId: string | undefined;
  fallback: string;
}) {
  const names = useOpenViewDepartmentNames(departmentId ? [departmentId] : []);
  return names.get(departmentId ?? "") ?? fallback;
}

export default function ServerBackedViewsWorkspace({
  invalidUrl,
}: {
  invalidUrl: boolean;
}) {
  const router = useRouter();
  // Every navigation this workspace starts runs in this transition, so the
  // temporary-changes mirror below never rewrites the address under it.
  const [navigationPending, startNavigation] = useTransition();
  const searchParams = useSearchParams();
  const requestedModule = searchParams.get("module");
  const requestedView = searchParams.get("view");
  const requestedRecord = searchParams.get("record");
  const requestedChanges = searchParams.get(TEMPORARY_VIEW_PARAM);
  // The page's Reports view, its report and its copy (DC1).
  const reportsTab = searchParams.get("tab") === "reports";
  // The page's Sheets view lists its module sheets (docs/specs/sheets.md P2).
  const sheetsTab = searchParams.get("tab") === "sheets";
  // The page's Automations view lists manager-owned calculated fields.
  const automationsTab = searchParams.get("tab") === "automations";
  const requestedReport = searchParams.get("report");
  const requestedCopy = searchParams.get("copy");
  const resource = useServerViewsResource(requestedModule);
  const verifiedUserId = useVerifiedWorkspaceUserId();
  const interactionSuspended = useWorkspaceInteractionSuspended();
  const exportAccessDenied = useOpenViewAccessDenied();
  const exportButtonRef = useRef<HTMLButtonElement | null>(null);
  const [exportContext, setExportContext] = useState<{
    key: string;
    moduleId: string;
    viewId: string | null;
    definition: OpenViewQueryDefinition;
    fields: OpenViewDataSourceField[];
  } | null>(null);
  const {
    catalog,
    catalogLoading,
    catalogError,
    catalogReference,
    moduleId,
    moduleWorkspace,
    setModuleWorkspace,
    moduleLoading,
    moduleError,
    moduleReference,
    metadataLoadingMore,
    metadataError,
    metadataReference,
    retryMetadata,
    loadMoreModuleMetadata,
    refreshModule,
    retryCatalog,
    recordInvalidation: streamRecordInvalidation,
  } = resource;
  // A record change made here refreshes results at once; the stream's own
  // invalidation for it may arrive later.
  const [recordChanges, setRecordChanges] = useState(0);
  const recordInvalidation = streamRecordInvalidation + recordChanges;
  // Candidates 1 and 5 of subtle-interactions.md: the rows a writer
  // selected, the running list change, its page status with Undo (G7, G8),
  // and the records its response returned. Each belongs to one list
  // (`listActionsKey`), so another page, filter, sort, search, or view ends
  // them (SI-5.7).
  const [rowSelection, setRowSelection] = useState<{
    key: string;
    value: RowSelection;
  } | null>(null);
  const [listChange, setListChange] = useState<{
    key: string;
    busy: { recordId: string | null; fieldId: string; value: unknown } | null;
    notice: ListChangeNotice | null;
  } | null>(null);
  const [listRowUpdates, setListRowUpdates] = useState<{
    key: string;
    rows: ReadonlyMap<string, OpenViewRecord>;
  } | null>(null);
  const listChangeRun = useRef(0);
  // A menu change that takes its row out of the filtered list puts focus
  // on the next row's ... button, or the search box (N17).
  const pendingRemovedFocus = useRef<{
    recordId: string;
    nextId: string | null;
  } | null>(null);
  // SI-1.2: browser Back takes a "Show only" condition away again. Each
  // entry names the history entry it left by a mark in its state.
  const showOnlyHistory = useRef<
    { draftKey: string; mark: number; draft: SavedDraft | null }[]
  >([]);
  const showOnlyMarks = useRef(0);
  const [createRecordOpen, setCreateRecordOpen] = useState(false);
  // An open edit form keeps the record dialog from closing by accident.
  const [recordEditing, setRecordEditing] = useState(false);
  // The record header's in-place status and Undo (item 2, DR-2.5 to DR-2.8).
  const [recordInPlaceStatus, setRecordInPlaceStatus] =
    useState<RecordInPlaceStatus | null>(null);
  // DR-SI-9.3: an Undo that found the record deleted forever. The sheet
  // reads again and shows "Record unavailable"; the record's own status goes
  // with it, so the header keeps these words for that record (G7).
  const [recordGone, setRecordGone] = useState<{
    recordId: string;
    message: string;
  } | null>(null);
  const sheetRecordId = isUuid(requestedRecord) ? requestedRecord : null;
  const onRecordStatus = useCallback(
    (status: RecordInPlaceStatus | null) => {
      if (status?.kind === "gone") {
        if (sheetRecordId)
          setRecordGone({ recordId: sheetRecordId, message: status.message });
        setRecordInPlaceStatus(null);
      } else setRecordInPlaceStatus(status);
    },
    [sheetRecordId],
  );
  const recordGoneMessage =
    recordGone && recordGone.recordId === sheetRecordId
      ? recordGone.message
      : null;
  // DR-SI-9.2: after a delete, focus moves to its Undo, one frame after the
  // record menu gave focus back to its trigger.
  const recordUndoRef = useRef<HTMLButtonElement>(null);
  const deleteUndoShown =
    recordInPlaceStatus?.kind === "deleted" &&
    recordInPlaceStatus.undo !== null;
  useEffect(() => {
    if (!deleteUndoShown) return;
    const frame = window.requestAnimationFrame(() =>
      recordUndoRef.current?.focus(),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [deleteUndoShown]);
  // A module that refuses its records stays refused until Try again; another
  // module still reads its own.
  const [refusedRecords, setRefusedRecords] = useState<{
    moduleId: string | undefined;
    error: ApiError;
  } | null>(null);
  const recordsRefusal =
    refusedRecords !== null && refusedRecords.moduleId === moduleId
      ? refusedRecords.error
      : null;
  const [recordsScrollElement, setRecordsScrollElement] =
    useState<HTMLElement | null>(null);
  const [groupsScrollElement, setGroupsScrollElement] =
    useState<HTMLElement | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const searchFocusRef = useRef<HTMLElement | null>(null);
  const previewNextRef = useRef<{
    direction: 1 | -1;
    key: string;
  } | null>(null);
  const [inspectionContext, setInspectionContext] =
    useState<RecordInspectionContext | null>(null);
  const [inspectionLoading, setInspectionLoading] = useState(false);
  const [inspectionError, setInspectionError] = useErrorText();
  const inspectionRequest = useRef(0);
  const [generalSelectedGroup, setGeneralSelectedGroup] =
    useState<OpenViewGroupSelector | null>(null);
  const [draftState, setDraftState] = useState<{
    key: string;
    value: SavedDraft;
  } | null>(null);
  const [explicitUnsavedModules, setExplicitUnsavedModules] = useState<
    Set<string>
  >(() => new Set());
  const [pendingNavigation, setPendingNavigation] =
    useState<PendingNavigation>(null);
  const [pendingAction, setPendingAction] = useState("");
  const [notice, setNotice] = useState("");
  // Confirmations of calculated fields, links, guards and rules appear as a
  // toast, so they never push the page content down.
  const announce = (message: string) =>
    toast.add({ title: message, type: "success", appearance: "tinted" });
  const [actionErrorFailure, setActionError] = useErrorText();
  const actionError = actionErrorFailure?.message ?? "";
  const [saveOpen, setSaveOpen] = useState(false);
  // The panel keeps its kind while it closes, so its title does not change
  // during the exit.
  const [viewPanel, setViewPanel] = useState<{
    kind: "columns" | "layout";
    open: boolean;
  }>({ kind: "columns", open: false });
  // DR-3.5: a refused save names its unfinished filter rows.
  const [refusedFilterRows, setRefusedFilterRows] = useState<{
    draftKey: string;
    keys: ReadonlySet<string>;
    focus: boolean;
  } | null>(null);
  const [saveName, setSaveName] = useState("");
  // Save as new view creates a view even while a saved one is selected.
  const [saveAsNew, setSaveAsNew] = useState(false);
  // The record sheet header's place for Edit and the record menu.
  const [recordActionsSlot, setRecordActionsSlot] =
    useState<HTMLDivElement | null>(null);
  const [saveErrorFailure, setSaveError] = useErrorText();
  const saveError = saveErrorFailure?.message ?? "";
  const [saveConflict, setSaveConflict] = useState<SaveConflict | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveErrorFailure, setArchiveError] = useErrorText();
  const archiveError = archiveErrorFailure?.message ?? "";
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedErrorFailure, setArchivedError] = useErrorText();
  const archivedError = archivedErrorFailure?.message ?? "";
  const [archivedNotice, setArchivedNotice] = useState("");
  const editRevision = useRef(0);
  const [filterRowKeyState, setFilterRowKeyState] = useState<{
    draftKey: string;
    keys: Map<object, string>;
  } | null>(null);
  const nextFilterRowKey = useRef(0);
  const deepLinkRequest = useRef(0);
  const deepLinkStatusRef = useRef<{
    id: string;
    status: "loading" | "error";
  } | null>(null);
  const [deepLinkView, setDeepLinkView] = useState<OpenViewSavedView | null>(
    null,
  );
  const [deepLinkLookup, setDeepLinkLookup] = useState<{
    id: string;
    status: "loading" | "error";
  } | null>(null);

  useEffect(() => {
    if (!catalog || !moduleId) return;
    // Records keeps an unreadable module in the address and says so; the
    // Reports view moves to the module it shows, so the sidebar and the
    // breadcrumb follow it (DC26).
    if (requestedModule && (requestedModule === moduleId || !reportsTab))
      return;
    // The first readable module keeps the Reports view a link asked for
    // (DC8, DC9).
    startNavigation(() =>
      router.replace(
        serializeOpenViewUrl({
          section: "views",
          module: moduleId,
          ...(reportsTab
            ? {
                tab: "reports",
                report: isUuid(requestedReport) ? requestedReport : undefined,
                copy: isUuid(requestedCopy) ? requestedCopy : undefined,
              }
            : {}),
        }) as Route,
        { scroll: false },
      ),
    );
  }, [
    catalog,
    moduleId,
    requestedModule,
    reportsTab,
    requestedReport,
    requestedCopy,
    router,
  ]);

  const currentWorkspace =
    moduleWorkspace?.moduleId === moduleId ? moduleWorkspace : null;
  const moduleViews = useMemo(() => {
    const views = currentWorkspace?.views ?? [];
    if (
      !deepLinkView ||
      deepLinkView.moduleId !== moduleId ||
      views.some((view) => view.id === deepLinkView.id)
    )
      return views;
    return [...views, deepLinkView];
  }, [currentWorkspace, deepLinkView, moduleId]);
  const metadataView =
    moduleViews.find((view) => view.id === requestedView && !view.isDeleted) ??
    moduleViews.find((view) => view.isDefault && !view.isDeleted);
  const temporaryMetadata =
    requestedChanges && currentWorkspace
      ? parseTemporaryView(
          requestedChanges,
          metadataView
            ? draftForView(metadataView)
            : {
                name: "",
                definition: emptyDefinition(currentWorkspace.fields),
                presentation: emptyPresentation(currentWorkspace.fields),
              },
        )
      : null;
  const selectedFields = useOpenViewSelectedFields(
    moduleId,
    currentWorkspace?.fields,
    [
      ...selectedFieldIds(metadataView),
      ...selectedFieldIds(temporaryMetadata),
      ...(draftState?.key.startsWith(`${moduleId}:`)
        ? selectedFieldIds(draftState.value)
        : []),
    ],
  );
  const fields = selectedFields.items;
  // A missing or mismatched field is refused by normal URL validation.
  // Dependency failures must keep a valid arriving address available to Retry.
  const selectedMetadataFailure =
    selectedFields.error &&
    !(selectedFields.error instanceof ApiContractError) &&
    !(
      selectedFields.error instanceof ApiError &&
      selectedFields.error.status === 404
    );
  const fieldMetadataError = selectedMetadataFailure
    ? apiErrorMessage(
        selectedFields.error,
        "Field metadata could not be loaded. Try again.",
      )
    : "";
  const source = catalog?.find((item) => item.id === moduleId);
  const moduleName = source?.name;
  const departmentName = useOpenViewDepartmentNames(
    source?.departmentId ? [source.departmentId] : [],
  ).get(source?.departmentId ?? "");
  // The module's shared default view opens when the address names no view.
  const defaultViewId = currentWorkspace?.views.find(
    (view) => view.isDefault && !view.isDeleted,
  )?.id;
  const identity = useQuery(authMeOptions());
  // The selection bar opens its Change panel as a bottom sheet on a phone.
  const narrowList = useNarrowScreen();
  const wideRecords = useWideScreen();
  const workspaceCalendar = useQuery(workspaceCalendarQueryOptions());
  const displayRegion = useDisplayRegion(workspaceCalendar.data);
  const queryClient = useQueryClient();
  useEffect(() => {
    const queryKey = workspaceCalendarQueryOptions().queryKey;
    const refreshSettings = () => {
      const cold = queryClient
        .getQueryCache()
        .findAll({ queryKey, fetchStatus: "fetching" })
        .filter((query) => query.state.data === undefined);
      void Promise.all(
        cold.map((query) => query.cancel({ revert: true })),
      ).then(() => queryClient.invalidateQueries({ queryKey }));
    };
    const unsubscribe = subscribeWorkspaceInvalidations((event) => {
      if (event.type === "resync" || event.entity === "workspace_profiles")
        refreshSettings();
    }, refreshSettings);
    return () => {
      unsubscribe();
      void queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    };
  }, [queryClient]);
  // Only a manager of the module creates, changes or archives its views.
  const canManageViews = canManageOpenView(
    identity.data,
    source?.departmentId,
    moduleId,
  );
  // Calculated fields belong to the whole module and require department-level
  // manage (or admin), never module-only manage.
  const canManageCalculated = canManageOpenView(
    identity.data,
    source?.departmentId,
  );
  useEffect(() => {
    if (!automationsTab || !catalog || !moduleId || identity.isPending) return;
    if (canManageCalculated) return;
    if (requestedModule && requestedModule !== moduleId) return;
    startNavigation(() =>
      router.replace(
        serializeOpenViewUrl({
          section: "views",
          module: moduleId,
          view: isUuid(requestedView) ? requestedView : undefined,
          record: isUuid(requestedRecord) ? requestedRecord : undefined,
          changes: requestedChanges ?? undefined,
        }) as Route,
        { scroll: false },
      ),
    );
  }, [
    automationsTab,
    canManageCalculated,
    catalog,
    identity.isPending,
    moduleId,
    requestedChanges,
    requestedModule,
    requestedRecord,
    requestedView,
    router,
  ]);
  const recordLevel =
    source && moduleId
      ? openViewLevel(identity.data, source.departmentId, moduleId)
      : null;
  // The server checks every change; these only decide which controls show.
  const canWriteRecords = recordLevel === "write" || recordLevel === "manage";
  // Everyone who can open a record reads its history (S4-C5); the server
  // decides which entries and fields arrive. Administrators and managers of
  // the department read it through the department (D10.1).
  const canReadRecordHistory = Boolean(source);
  const managesRecordHistory = Boolean(
    source && openViewLevel(identity.data, source.departmentId) === "manage",
  );
  const routedView = isUuid(requestedView) ? requestedView : undefined;
  const explicitUnsavedSelection = Boolean(
    moduleId && explicitUnsavedModules.has(moduleId),
  );
  const implicitDraftSelection =
    !routedView && moduleId && draftState?.key.startsWith(`${moduleId}:`)
      ? draftState.key.slice(moduleId.length + 1)
      : undefined;
  const implicitSavedView = moduleViews.find(
    (view) => view.id === implicitDraftSelection && !view.isDeleted,
  );
  const implicitBaseDraft =
    implicitDraftSelection === undefined
      ? null
      : implicitDraftSelection === ""
        ? {
            name: "",
            definition: emptyDefinition(fields),
            presentation: emptyPresentation(fields),
          }
        : implicitSavedView
          ? draftForView(implicitSavedView)
          : null;
  const preserveImplicitDraft =
    implicitDraftSelection !== undefined &&
    (implicitBaseDraft === null ||
      JSON.stringify(draftState?.value) !== JSON.stringify(implicitBaseDraft));
  const selectedViewId =
    routedView ??
    (explicitUnsavedSelection
      ? undefined
      : preserveImplicitDraft
        ? implicitDraftSelection
        : defaultViewId) ??
    "";
  const draftKey = `${moduleId ?? ""}:${selectedViewId}`;
  const listedActiveView = moduleViews.find(
    (view) => view.id === selectedViewId && !view.isDeleted,
  );
  const activeSaved =
    listedActiveView ??
    (deepLinkView?.id === selectedViewId &&
    deepLinkView.moduleId === moduleId &&
    !deepLinkView.isDeleted
      ? deepLinkView
      : undefined);
  const baseDraft = useMemo<SavedDraft>(() => {
    if (activeSaved) return draftForView(activeSaved);
    return {
      name: "",
      definition: emptyDefinition(fields),
      presentation: emptyPresentation(fields),
    };
  }, [activeSaved, fields]);
  const draft = draftState?.key === draftKey ? draftState.value : baseDraft;
  const draftRef = useRef(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseDraft);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  // Temporary changes live in the page address so they can be bookmarked and
  // shared; only a manager's save stores them. `draftState` stays the one
  // owner of the draft: an address that arrives with a View (a link, reload,
  // or back/forward) restores it once, and the address then mirrors it. A
  // value the page wrote itself is never restored onto another View.
  const temporaryChanges = dirty ? encodeTemporaryView(baseDraft, draft) : null;
  const draftBaseReady = Boolean(
    moduleId &&
    currentWorkspace &&
    (!routedView || activeSaved) &&
    !selectedFields.pending &&
    !selectedMetadataFailure,
  );
  const restoredDraftKey = useRef<string | null>(null);
  const mirroredChanges = useRef<string | null>(null);
  useEffect(() => {
    if (!draftBaseReady || navigationPending) return;
    const address = new URLSearchParams(window.location.search);
    // Back and Forward move the address before the page commits that entry.
    // Until the page shows the entry the address names, decide nothing.
    if (
      address.get("module") !== requestedModule ||
      address.get("view") !== requestedView
    )
      return;
    // SI-C1.4: Back reached the entry a "Show only" left; its draft
    // returns, and the mirror does not write the condition back.
    const shownOnly = showOnlyHistory.current.at(-1);
    const entryState: unknown = window.history.state;
    if (
      shownOnly &&
      typeof entryState === "object" &&
      entryState !== null &&
      (entryState as Record<string, unknown>)[SHOW_ONLY_MARK] === shownOnly.mark
    ) {
      showOnlyHistory.current = showOnlyHistory.current.slice(0, -1);
      if (shownOnly.draftKey === draftKey) {
        setDraftState(
          shownOnly.draft ? { key: draftKey, value: shownOnly.draft } : null,
        );
        return;
      }
    }
    // Read the address itself. Next updates the search params after a
    // replaceState, in a transition, so they can still show a value this page
    // has already replaced; that value must not land on the next View.
    const addressChanges = address.get(TEMPORARY_VIEW_PARAM);
    if (restoredDraftKey.current !== draftKey) {
      restoredDraftKey.current = draftKey;
      const arrived =
        addressChanges !== null &&
        addressChanges !== mirroredChanges.current &&
        draftState?.key !== draftKey;
      const restored = arrived
        ? decodeTemporaryView(addressChanges, baseDraft, fields)
        : null;
      if (restored && JSON.stringify(restored) !== JSON.stringify(baseDraft)) {
        mirroredChanges.current = addressChanges;
        setDraftState({ key: draftKey, value: restored });
        return;
      }
    }
    mirroredChanges.current = temporaryChanges;
    if (temporaryChanges !== requestedChanges)
      replaceTemporaryChanges(temporaryChanges);
  }, [
    baseDraft,
    draftBaseReady,
    draftKey,
    draftState,
    fields,
    navigationPending,
    requestedModule,
    // Back and Forward on the same View rerun the mirror through this value.
    requestedChanges,
    requestedView,
    temporaryChanges,
  ]);
  const activeFields = useMemo(
    () => new Map(fields.map((field) => [field.id, field])),
    [fields],
  );
  const validModuleParam = !requestedModule || isUuid(requestedModule);
  const missingModuleParam = Boolean(
    catalog &&
    requestedModule &&
    !catalog.some((item) => item.id === requestedModule),
  );
  const missingRequestedView = Boolean(
    requestedView && currentWorkspace && !listedActiveView && !activeSaved,
  );
  const deepLinkLookupFailed = Boolean(
    requestedView &&
    deepLinkLookup?.id === requestedView &&
    deepLinkLookup.status === "error",
  );
  const invalidView = Boolean(
    requestedView &&
    (!isUuid(requestedView) || (missingRequestedView && deepLinkLookupFailed)),
  );
  const invalidRecord = Boolean(requestedRecord && !isUuid(requestedRecord));
  const invalidLink =
    invalidUrl ||
    !validModuleParam ||
    missingModuleParam ||
    invalidView ||
    invalidRecord;
  const normalizedDraftDefinition = useMemo(
    () => normalizeFilterValues(draft.definition),
    [draft.definition],
  );
  // DR-3.1: reads, counts, and Export use only applied conditions. Keyed by
  // content, so adding or editing an unfinished row reads nothing again.
  const appliedDraftKey = JSON.stringify(
    appliedDefinition(normalizedDraftDefinition),
  );
  const appliedDraftDefinition = useMemo(
    () => appliedDefinition(normalizedDraftDefinition),
    [appliedDraftKey],
  );
  const inspectionKey = JSON.stringify({
    moduleId,
    draftKey,
    definition: appliedDraftDefinition,
    groupByFieldId: draft.presentation.groupByFieldId,
    selectedGroup: generalSelectedGroup,
  });
  useEffect(() => {
    inspectionRequest.current += 1;
    previewNextRef.current = null;
    setInspectionLoading(false);
    setInspectionError(null);
    return () => {
      inspectionRequest.current += 1;
    };
  }, [inspectionKey]);
  const presentationLayout = draft.presentation.layout;
  const queryFieldIds = new Set(
    draft.definition.columns.map(({ fieldId }) => fieldId),
  );
  const queriedFields = fields.filter((field) => queryFieldIds.has(field.id));
  const groupByField = queriedFields.find(
    (field) => field.id === draft.presentation.groupByFieldId,
  );
  const groupByFieldId = groupByField?.id;
  // A calculated group-by field groups by its result type: the server
  // compares the effective type, never "calculated" (D6).
  const groupByFieldType = groupByField
    ? openViewEffectiveFieldType(groupByField)
    : undefined;
  const incompleteFilters = draft.definition.filters.some(
    (filter) => !isFilterApplied(filter),
  );
  // An unsafe number or a wrong range keeps its error under the field and blocks a save; an
  // unfinished row is named when a save is pressed (DR-3.5, DR-3.6).
  const unsafeFilters = draft.definition.filters.some(
    (filter) => hasUnsafeIntegerFilter(filter) || hasInvalidRangeFilter(filter),
  );
  const generalGroupedView = Boolean(moduleId && groupByField);
  const groupBySpec =
    groupByFieldId && groupByFieldType
      ? { fieldId: groupByFieldId, expectedType: groupByFieldType }
      : null;
  const groupByKey = groupByFieldId ?? "";
  useEffect(() => {
    setGeneralSelectedGroup(null);
  }, [draftKey]);
  // Automations still reads the first records: its editors show an example.
  const recordsHidden = reportsTab || sheetsTab;
  const recordsEnabled = Boolean(
    moduleId &&
    currentWorkspace &&
    currentWorkspace.fields.length > 0 &&
    !interactionSuspended &&
    !recordsHidden &&
    !exportAccessDenied &&
    !recordsRefusal,
  );
  const lookupDefinition: OpenViewQueryDefinition | null = isUuid(
    requestedRecord,
  )
    ? {
        ...appliedDraftDefinition,
        filters: [],
        search: requestedRecord,
        searchFields: [],
        deleted: "include",
      }
    : null;
  const recordFirstPageQuery = useQuery({
    queryKey: recordListKey(moduleId ?? "", appliedDraftDefinition),
    queryFn: () =>
      queryOpenViewRecords({
        moduleId: moduleId ?? "",
        definition: appliedDraftDefinition,
        limit: RECORD_PAGE_SIZE,
        offset: 0,
      }),
    enabled: recordsEnabled && !generalGroupedView,
    staleTime: 0,
  });
  const recordLookupQuery = useQuery({
    queryKey: recordLookupKey(moduleId ?? "", requestedRecord ?? ""),
    queryFn: () =>
      queryOpenViewRecords({
        moduleId: moduleId ?? "",
        definition: lookupDefinition!,
        limit: 1,
        offset: 0,
      }),
    enabled: Boolean(
      lookupDefinition &&
      moduleId &&
      currentWorkspace &&
      currentWorkspace.fields.length > 0 &&
      !interactionSuspended &&
      !recordsHidden &&
      !exportAccessDenied,
    ),
    staleTime: 0,
  });
  const groupsFirstPageQuery = useQuery({
    queryKey: groupedGroupsKey(
      moduleId ?? "",
      appliedDraftDefinition,
      groupByKey,
    ),
    queryFn: ({ signal }) =>
      queryOpenViewGroupedRecords({
        moduleId: moduleId ?? "",
        definition: appliedDraftDefinition,
        groupBy: {
          fieldId: groupByFieldId!,
          expectedType: groupByFieldType!,
        },
        limit: RECORD_PAGE_SIZE,
        offset: 0,
        groupLimit: GROUP_PAGE_SIZE,
        groupOffset: 0,
        selectedGroup: null,
        signal,
      }),
    enabled: Boolean(
      generalGroupedView && moduleId && groupBySpec && recordsEnabled,
    ),
    staleTime: 0,
  });
  const membersFirstPageQuery = useQuery({
    queryKey: groupedMembersKey(
      moduleId ?? "",
      appliedDraftDefinition,
      groupByKey,
      generalSelectedGroup ?? { kind: "unspecified" },
    ),
    queryFn: ({ signal }) =>
      queryOpenViewGroupedRecords({
        moduleId: moduleId ?? "",
        definition: appliedDraftDefinition,
        groupBy: {
          fieldId: groupByFieldId!,
          expectedType: groupByFieldType!,
        },
        limit: RECORD_PAGE_SIZE,
        offset: 0,
        groupLimit: GROUP_PAGE_SIZE,
        groupOffset: 0,
        selectedGroup: generalSelectedGroup,
        signal,
      }),
    enabled: Boolean(
      generalGroupedView &&
      moduleId &&
      groupBySpec &&
      generalSelectedGroup &&
      recordsEnabled,
    ),
    staleTime: 0,
  });
  const recordFirstPage = useMemo<InfinitePage<OpenViewRecord> | null>(() => {
    const data = recordFirstPageQuery.data;
    if (!data) return null;
    const pagination = data.pagination;
    return {
      items: data.items,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  }, [recordFirstPageQuery.data]);
  const membersFirstPage = useMemo<InfinitePage<OpenViewRecord> | null>(() => {
    const data = membersFirstPageQuery.data;
    if (!data?.pagination) return null;
    const pagination = data.pagination;
    return {
      items: data.items,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  }, [membersFirstPageQuery.data]);
  const groupsFirstPage = useMemo<InfinitePage<GroupedGroup> | null>(() => {
    const data = groupsFirstPageQuery.data;
    const pagination = data?.groupPagination;
    if (!data || !pagination) return null;
    return {
      items: data.groups,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  }, [groupsFirstPageQuery.data]);
  const loadRecordPage = useCallback(
    async ({
      offset,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewRecord>> => {
      if (!moduleId) throw new Error("No module selected.");
      const page = await queryOpenViewRecords({
        moduleId,
        definition: appliedDraftDefinition,
        limit: RECORD_PAGE_SIZE,
        offset,
      });
      const pagination = page.pagination;
      return {
        items: page.items,
        hasMore: pagination.hasMore,
        nextOffset: pagination.offset + pagination.count,
        total: pagination.total,
        totalIsCapped: pagination.totalIsCapped,
      };
    },
    [moduleId, appliedDraftDefinition],
  );
  const loadGroupsPage = async ({
    offset,
    signal,
  }: {
    offset: number;
    cursor: string | null;
    signal: AbortSignal;
  }): Promise<InfinitePage<GroupedGroup>> => {
    if (!moduleId || !groupByFieldId || !groupByFieldType)
      throw new Error("No group field.");
    const page = await queryOpenViewGroupedRecords({
      moduleId,
      definition: appliedDraftDefinition,
      groupBy: { fieldId: groupByFieldId, expectedType: groupByFieldType },
      limit: RECORD_PAGE_SIZE,
      offset: 0,
      groupLimit: GROUP_PAGE_SIZE,
      groupOffset: offset,
      selectedGroup: null,
      signal,
    });
    const pagination = page.groupPagination;
    if (!pagination) return { items: [], hasMore: false, nextOffset: offset };
    return {
      items: page.groups,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  };
  const loadMembersPage = async ({
    offset,
    signal,
  }: {
    offset: number;
    cursor: string | null;
    signal: AbortSignal;
  }): Promise<InfinitePage<OpenViewRecord>> => {
    if (
      !moduleId ||
      !groupByFieldId ||
      !groupByFieldType ||
      !generalSelectedGroup
    )
      throw new Error("No group selected.");
    const page = await queryOpenViewGroupedRecords({
      moduleId,
      definition: appliedDraftDefinition,
      groupBy: { fieldId: groupByFieldId, expectedType: groupByFieldType },
      limit: RECORD_PAGE_SIZE,
      offset,
      groupLimit: GROUP_PAGE_SIZE,
      groupOffset: 0,
      selectedGroup: generalSelectedGroup,
      signal,
    });
    const pagination = page.pagination;
    if (!pagination)
      return { items: page.items, hasMore: false, nextOffset: offset };
    return {
      items: page.items,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  };
  const refreshRecordFirstPage = useCallback(async () => {
    const result = await recordFirstPageQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [recordFirstPageQuery]);
  const refreshGroupsFirstPage = useCallback(async () => {
    const result = await groupsFirstPageQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [groupsFirstPageQuery]);
  const refreshMembersFirstPage = useCallback(async () => {
    const result = await membersFirstPageQuery.refetch({
      cancelRefetch: false,
    });
    if (result.isError) throw result.error;
  }, [membersFirstPageQuery]);
  const handleRecordsAccessLost = useCallback(
    (error: ApiError) => {
      if (error.status === 404) setRefusedRecords({ moduleId, error });
      inspectionRequest.current += 1;
      setInspectionLoading(false);
      setInspectionContext(null);
      setInspectionError(
        "This record is no longer available with your current access.",
      );
      if (error.status === 404)
        recordListDenial(
          queryClient,
          [recordsModuleKey(moduleId ?? "")],
          error,
        );
      else recordListDenial(queryClient, [RECORDS_QUERY_ROOT], error);
    },
    [moduleId, queryClient],
  );
  useEffect(() => {
    const error = recordLookupQuery.error;
    if (
      error instanceof ApiError &&
      isAccessLossStatus(error.status) &&
      error.status !== 404
    )
      handleRecordsAccessLost(error);
  }, [recordLookupQuery.error, handleRecordsAccessLost]);
  const retryRecordLists = useCallback(() => {
    setRefusedRecords(null);
    if (generalGroupedView) {
      if (generalSelectedGroup) void membersFirstPageQuery.refetch();
      void groupsFirstPageQuery.refetch();
    } else void recordFirstPageQuery.refetch();
  }, [
    generalGroupedView,
    generalSelectedGroup,
    groupsFirstPageQuery,
    membersFirstPageQuery,
    recordFirstPageQuery,
    setRefusedRecords,
  ]);
  const handleFocusRecord = useCallback(
    (id: string) => {
      setPendingFocusId(id);
    },
    [setPendingFocusId],
  );
  const recordResetKey = JSON.stringify({
    moduleId: moduleId ?? "",
    draftKey,
    definition: appliedDraftKey,
  });
  const membersResetKey = JSON.stringify({
    moduleId: moduleId ?? "",
    draftKey,
    definition: appliedDraftKey,
    groupBy: groupByKey,
    selectedGroup: groupSelectorKey(generalSelectedGroup),
  });
  const groupsResetKey = JSON.stringify({
    moduleId: moduleId ?? "",
    definition: appliedDraftKey,
    groupBy: groupByKey,
  });
  const activeResetKey = generalGroupedView ? membersResetKey : recordResetKey;
  const recordList = useInfiniteList<OpenViewRecord>({
    resetKey: recordResetKey,
    firstPage: generalGroupedView ? null : recordFirstPage,
    firstPageError: generalGroupedView ? null : recordFirstPageQuery.error,
    readAt: readStamp(recordFirstPageQuery),
    getId: (record) => record.id,
    loadPage: loadRecordPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More records could not be loaded.",
    onRefresh: refreshRecordFirstPage,
    onAccessLost: handleRecordsAccessLost,
    scrollElement: recordsScrollElement,
    enabled: recordsEnabled && !generalGroupedView,
    onFocusItem: handleFocusRecord,
    focusTopRef: searchFocusRef,
  });
  const membersList = useInfiniteList<OpenViewRecord>({
    resetKey: membersResetKey,
    firstPage: generalGroupedView ? membersFirstPage : null,
    firstPageError: generalGroupedView ? membersFirstPageQuery.error : null,
    readAt: readStamp(membersFirstPageQuery),
    getId: (record) => record.id,
    loadPage: loadMembersPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More records could not be loaded.",
    onRefresh: refreshMembersFirstPage,
    onAccessLost: handleRecordsAccessLost,
    scrollElement: recordsScrollElement,
    enabled: Boolean(
      recordsEnabled && generalGroupedView && generalSelectedGroup,
    ),
    onFocusItem: handleFocusRecord,
    focusTopRef: searchFocusRef,
  });
  const groupIdOf = useCallback(
    (group: GroupedGroup) => JSON.stringify(group.value),
    [],
  );
  const groupsList = useInfiniteList<GroupedGroup>({
    resetKey: groupsResetKey,
    firstPage: generalGroupedView ? groupsFirstPage : null,
    firstPageError: generalGroupedView ? groupsFirstPageQuery.error : null,
    readAt: readStamp(groupsFirstPageQuery),
    getId: groupIdOf,
    loadPage: loadGroupsPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More groups could not be loaded.",
    onRefresh: refreshGroupsFirstPage,
    onAccessLost: handleRecordsAccessLost,
    scrollElement: groupsScrollElement,
    enabled: recordsEnabled && generalGroupedView,
    onFocusItem: (_id, index) =>
      groupsScrollElement
        ?.querySelectorAll<HTMLElement>("ul button")
        [index]?.focus(),
    focusTopRef: searchFocusRef,
  });
  const activeList: RecordList = generalGroupedView ? membersList : recordList;
  const pageRows = activeList.items;
  const firstPageError = generalGroupedView
    ? generalSelectedGroup
      ? membersFirstPageQuery.error
      : groupsFirstPageQuery.error
    : recordFirstPageQuery.error;
  const firstPageAccessError =
    firstPageError instanceof ApiError &&
    isAccessLossStatus(firstPageError.status)
      ? firstPageError
      : null;
  const firstPageErrorMessage =
    firstPageError && !firstPageAccessError
      ? apiErrorMessage(firstPageError, "Records could not be loaded.")
      : "";
  const firstPageErrorReference =
    firstPageError && !firstPageAccessError
      ? apiErrorReference(firstPageError)
      : undefined;
  const listRefused =
    activeList.accessLost ?? recordsRefusal ?? firstPageAccessError;
  const activeListRef = useRef<RecordList>(activeList);
  const groupsListRef = useRef<GroupsList>(groupsList);
  useLayoutEffect(() => {
    activeListRef.current = activeList;
    groupsListRef.current = groupsList;
  });
  useEffect(() => {
    const list = activeListRef.current;
    if (!isUuid(requestedRecord) || list.accessLost) return;
    const data = recordLookupQuery.data;
    if (!data) return;
    const fresh = data.items.find((row) => row.id === requestedRecord);
    if (!fresh) {
      list.removeItem(requestedRecord, activeResetKey);
      return;
    }
    if (recordStaysInList(fresh, appliedDraftDefinition))
      list.patchItem(fresh.id, () => fresh, activeResetKey);
    else list.removeItem(requestedRecord, activeResetKey);
  }, [
    activeResetKey,
    appliedDraftDefinition,
    recordLookupQuery.dataUpdatedAt,
    requestedRecord,
  ]);
  useEffect(() => {
    searchFocusRef.current = document.getElementById(SEARCH_ID);
  }, [
    moduleId,
    currentWorkspace,
    catalogLoading,
    recordsHidden,
    automationsTab,
  ]);
  // A change that arrives while another tab of the page is open.
  const missedChange = useRef(false);
  useEffect(() => {
    if (!recordsEnabled || !missedChange.current) return;
    missedChange.current = false;
    for (const list of [activeListRef.current, groupsListRef.current])
      if (list.items.length > 0) void list.notifyUpdate({ ownable: false });
  }, [recordsEnabled]);
  useEffect(() => {
    let subscribing = true;
    const notify = (ownable: boolean) => {
      if (!recordsEnabled) {
        missedChange.current = true;
        return;
      }
      if (generalGroupedView) {
        if (generalSelectedGroup)
          void activeListRef.current.notifyUpdate({ ownable });
        void groupsListRef.current.notifyUpdate({ ownable });
      } else {
        void activeListRef.current.notifyUpdate({ ownable });
      }
    };
    const refreshOpenRecord = () => {
      if (!isUuid(requestedRecord)) return;
      void queryClient.invalidateQueries({
        queryKey: recordLookupKey(moduleId ?? "", requestedRecord),
        exact: true,
      });
    };
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" && invalidatesRecords(event.entity))
        ) {
          notify(event.type === "invalidate");
          refreshOpenRecord();
        }
      },
      () => {
        if (!subscribing) {
          notify(false);
          refreshOpenRecord();
        }
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, [
    generalGroupedView,
    generalSelectedGroup,
    moduleId,
    queryClient,
    recordsEnabled,
    requestedRecord,
  ]);
  useEffect(
    () => () => {
      void queryClient.invalidateQueries({
        queryKey: RECORDS_QUERY_ROOT,
        refetchType: "none",
      });
    },
    [queryClient],
  );
  const generalGroupLoading = Boolean(
    generalGroupedView &&
    groupsFirstPageQuery.data === undefined &&
    (groupsFirstPageQuery.isPending || groupsFirstPageQuery.isFetching),
  );
  const generalGroupError =
    generalGroupedView &&
    groupsFirstPageQuery.error &&
    !groupsFirstPageQuery.data
      ? apiErrorMessage(
          groupsFirstPageQuery.error,
          "Grouped records could not be loaded.",
        )
      : "";
  const groupsErrorReference =
    generalGroupedView &&
    groupsFirstPageQuery.error &&
    !groupsFirstPageQuery.data
      ? apiErrorReference(groupsFirstPageQuery.error)
      : undefined;
  const groupTotal = groupsList.total;
  const groupRange =
    groupTotal === null
      ? generalGroupLoading
        ? "Loading groups…"
        : "Groups unavailable"
      : groupTotal === 0
        ? "No groups"
        : `Groups 1–${groupsList.items.length} of ${groupTotal}`;
  const groupOptions = groupsList.items.map((group) => {
    const selector = groupSelectorForValue(group.value);
    const key = groupSelectorKey(selector);
    return {
      key,
      label: groupName(group.value, group.label),
      count: group.count,
      selected: key === groupSelectorKey(generalSelectedGroup),
      selector,
    };
  });
  const rowPageLoading =
    (generalGroupedView
      ? membersFirstPageQuery.isFetching || groupsFirstPageQuery.isFetching
      : recordFirstPageQuery.isFetching) ||
    activeList.loadingMore ||
    groupsList.loadingMore;
  // Item 6: the record this page just created. Its list (DR-6.6) is the
  // applied conditions, sort, search, and view.
  const createdRecord = useCreatedRecord({
    listKey: JSON.stringify({
      draftKey,
      definition: appliedDraftDefinition,
    }),
    moduleId,
    definition: appliedDraftDefinition,
    groupedView: generalGroupedView,
    sheetRecordId: isUuid(requestedRecord) ? requestedRecord : null,
    invalidation: recordInvalidation,
  });
  const listActionsKey = JSON.stringify({
    draftKey,
    definition: appliedDraftDefinition,
    group: generalSelectedGroup,
    layout: presentationLayout,
  });
  const currentListChange =
    listChange?.key === listActionsKey ? listChange : null;
  const listBusy = currentListChange?.busy ?? null;
  const listNotice = currentListChange?.notice ?? null;
  // DR-SI-1.7: a changed row shows the server's record until a newer read.
  const listRows =
    listRowUpdates?.key === listActionsKey
      ? pageRows.map((row) => {
          const updated = listRowUpdates.rows.get(row.id);
          return updated &&
            Date.parse(updated.updatedAt) >= Date.parse(row.updatedAt)
            ? updated
            : row;
        })
      : pageRows;
  const listRowIds = listRows.map((row) => row.id);
  // A change made here sends one record event to every open list. Its own
  // lists settle at once and pass that event over; another person's event
  // still reaches them.
  const beginOwnRecordChange = () => {
    const endActive = activeList.beginOwnChange();
    const endGroups = generalGroupedView ? groupsList.beginOwnChange() : null;
    return () => {
      endActive();
      endGroups?.();
    };
  };
  const settleOwnGroups = (countsChanged: boolean) => {
    if (!generalGroupedView) return;
    if (countsChanged) void groupsList.refresh({ own: true });
    else groupsList.patchItem("", (group) => group);
  };
  const staysInOwnList = (
    record: OpenViewRecord,
    definition: OpenViewQueryDefinition,
  ) =>
    recordStaysInList(record, definition) &&
    (!groupBySpec ||
      !generalSelectedGroup ||
      recordStaysInGroup(
        record,
        activeList.items.find((row) => row.id === record.id),
        groupBySpec,
        generalSelectedGroup,
      ));
  /**
   * The records of one own change, in place. `reread` reads page 1 again when
   * a record belongs to the list but has no row in it.
   */
  const settleOwnRecords = (
    records: readonly OpenViewRecord[],
    key: string,
    definition: OpenViewQueryDefinition,
    { reread = false, endOwn }: { reread?: boolean; endOwn?: () => void } = {},
  ) => {
    const settled = records.map((record) => ({
      record,
      stays: staysInOwnList(record, definition),
      loaded: activeList.items.some((row) => row.id === record.id),
    }));
    const settle = ({ record, stays }: (typeof settled)[number]) =>
      stays
        ? activeList.patchItem(record.id, () => record, key)
        : activeList.removeItem(record.id, key);
    settleOwnGroups(settled.some((item) => !item.stays || !item.loaded));
    if (reread && settled.some((item) => item.stays && !item.loaded)) {
      void activeList.refresh({ own: true });
      return;
    }
    // One event for the whole change: only the first row counts as own.
    const [first, ...others] = settled;
    if (first) settle(first);
    if (others.length === 0) return;
    endOwn?.();
    others.forEach(settle);
  };
  /** One write of the record sheet, from its request to its answer. */
  const beginSheetChange = () => {
    const recordId = requestedRecord;
    const key = activeResetKey;
    const definition = appliedDraftDefinition;
    const endOwn = beginOwnRecordChange();
    return (outcome?: "deleted" | "restored" | "purged") => {
      const row = activeList.items.find((item) => item.id === recordId);
      if (recordId && outcome === "purged") {
        settleOwnGroups(true);
        activeList.removeItem(recordId, key);
      } else if (recordId && outcome) {
        const isDeleted = outcome === "deleted";
        const shown = isDeleted
          ? definition.deleted !== "exclude"
          : definition.deleted !== "only";
        settleOwnGroups(definition.deleted !== "include");
        if (!shown) activeList.removeItem(recordId, key);
        else if (row)
          activeList.patchItem(
            recordId,
            (item) => ({ ...item, isDeleted }),
            key,
          );
        else void activeList.refresh({ own: true });
      }
      endOwn();
    };
  };
  // A record write's response shows at once, in the list and the open sheet,
  // until the reread lands (DR-SI-1.7); the key is the list it belongs to.
  const applySavedRecord = (saved: OpenViewRecord) => {
    setListRowUpdates((current) => {
      const rows = new Map(current?.key === listActionsKey ? current.rows : []);
      rows.set(saved.id, saved);
      return { key: listActionsKey, rows };
    });
    settleOwnRecords([saved], activeResetKey, appliedDraftDefinition);
  };
  const listSelection =
    rowSelection?.key === listActionsKey ? rowSelection.value : emptySelection;
  const selectedIds = selectedOnPage(listSelection, listRowIds);
  useEffect(() => {
    const follow = pendingRemovedFocus.current;
    if (!follow || activeList.loadingMore) return;
    pendingRemovedFocus.current = null;
    if (activeList.error || activeList.accessLost || recordsRefusal) return;
    if (listRows.some((record) => record.id === follow.recordId)) return;
    const active = document.activeElement;
    const inMenu =
      active instanceof Element && active.closest('[role="menu"]') !== null;
    if (active && active !== document.body && !inMenu) return;
    const nextButton =
      follow.nextId && listRows.some((record) => record.id === follow.nextId)
        ? document.querySelector<HTMLElement>(
            `[data-record-id="${follow.nextId}"] [data-record-actions]`,
          )
        : null;
    (nextButton ?? document.getElementById(SEARCH_ID))?.focus();
  }, [
    activeList.accessLost,
    activeList.error,
    activeList.loadingMore,
    listRows,
    recordsRefusal,
  ]);
  const activeInspectionContext =
    inspectionContext?.key === inspectionKey &&
    inspectionContext.recordId === requestedRecord
      ? inspectionContext
      : null;
  const inspectedIndex = activeInspectionContext
    ? listRows.findIndex((row) => row.id === requestedRecord)
    : -1;
  const hasPreviousInspectedRecord = Boolean(
    activeInspectionContext && inspectedIndex > 0,
  );
  const hasNextInspectedRecord = Boolean(
    activeInspectionContext &&
    inspectedIndex >= 0 &&
    (inspectedIndex < listRows.length - 1 || activeList.hasMore),
  );
  const displayFields = resolveDisplayFields(
    fields,
    draft.definition.columns,
    draft.presentation.columnFieldIds,
  );
  const isCardPresentation = presentationLayout === "grid";
  const visibleFields = displayFields.length
    ? displayFields
    : !isCardPresentation
      ? fields.filter((field) => queryFieldIds.has(field.id)).slice(0, 8)
      : [];
  const cardHeaderFieldIds = new Set(
    [draft.presentation.primaryFieldId, draft.presentation.secondaryFieldId]
      .filter((fieldId): fieldId is string => fieldId !== null)
      .filter((fieldId) => queryFieldIds.has(fieldId)),
  );
  const presentationControlFields = isCardPresentation
    ? queriedFields.filter((field) => !cardHeaderFieldIds.has(field.id))
    : queriedFields;
  const pinnedField = visibleFields.find((field) =>
    draft.presentation.pinnedFieldIds.includes(field.id),
  );
  const tableFields = pinnedField
    ? [
        pinnedField,
        ...visibleFields.filter((field) => field.id !== pinnedField.id),
      ]
    : visibleFields;
  // SI-5.1: a writer selects rows in the table, never with the Deleted filter.
  const selectionAllowed =
    canWriteRecords &&
    !isCardPresentation &&
    draft.definition.deleted === "exclude";
  const selectedRows = selectionAllowed
    ? listRows.filter((row) => selectedIds.includes(row.id))
    : [];
  const listTitle = (row: OpenViewRecord) =>
    recordTitle(row, queriedFields, draft.presentation.primaryFieldId);
  const exportContextKey = JSON.stringify({
    moduleId,
    draftKey,
    viewId: activeSaved?.id ?? null,
    verifiedUserId,
  });
  const canExport = Boolean(
    moduleId &&
    source &&
    currentWorkspace &&
    identity.isSuccess &&
    identity.data.id === verifiedUserId &&
    recordLevel &&
    !invalidLink &&
    !fieldMetadataError &&
    !selectedFields.error &&
    !selectedFields.pending &&
    !moduleLoading &&
    !interactionSuspended &&
    !exportAccessDenied,
  );
  useEffect(() => {
    // A lost source or read permission ends this export context permanently.
    // A subsequent retry requires a new explicit Export action.
    if (exportContext && (!canExport || exportContext.key !== exportContextKey))
      setExportContext(null);
  }, [canExport, exportContext, exportContextKey]);
  const presentationVisibleFields = isCardPresentation
    ? visibleFields.filter((field) => !cardHeaderFieldIds.has(field.id))
    : tableFields;
  const presentationVisibleFieldIds = new Set(
    presentationVisibleFields.map((field) => field.id),
  );
  const presentationSettingsFields = [
    ...presentationVisibleFields,
    ...presentationControlFields.filter(
      (field) => !presentationVisibleFieldIds.has(field.id),
    ),
  ];
  const cardFieldIds = new Set(
    [
      ...visibleFields.map(({ id }) => id),
      draft.presentation.primaryFieldId,
      draft.presentation.secondaryFieldId,
    ].filter((fieldId): fieldId is string => fieldId !== null),
  );
  const cardFields = [...cardFieldIds].flatMap((fieldId) => {
    const field = fields.find(
      (candidate) => candidate.id === fieldId && queryFieldIds.has(fieldId),
    );
    return field ? [field] : [];
  });
  const currentDefault = Boolean(activeSaved?.isDefault);
  const canEditSaved = Boolean(canManageViews && activeSaved?.canEdit);
  const quickSortFields = fields.filter((field) => queryFieldIds.has(field.id));
  const firstSort = draft.definition.sort[0];
  const quickSortValue = firstSort
    ? `${firstSort.fieldId}:${firstSort.direction}`
    : "";
  const changeLayout = (value: string) => {
    if (!isSavedViewLayout(value)) return;
    updatePresentation((current) => ({ ...current, layout: value }));
  };
  const changeQuickSort = (value: string) => {
    if (!value) {
      updateDefinition((current) => ({
        ...current,
        sort: [],
      }));
      return;
    }
    const separator = value.lastIndexOf(":");
    const fieldId = value.slice(0, separator);
    const direction = value.slice(separator + 1);
    const field = quickSortFields.find((candidate) => candidate.id === fieldId);
    if (!field || (direction !== "asc" && direction !== "desc")) return;
    updateDefinition((current) => ({
      ...current,
      sort: [
        {
          fieldId: field.id,
          // The server compares the effective type, never "calculated" (D6).
          expectedType: openViewEffectiveFieldType(field),
          direction,
        },
        ...current.sort.filter((sort) => sort.fieldId !== field.id).slice(0, 2),
      ],
    }));
  };
  const archivedViews = moduleViews.filter((view) => view.isDeleted);
  const saveTarget = canEditSaved ? activeSaved : undefined;
  const renameTarget = saveAsNew ? undefined : saveTarget;
  const setRoute = useCallback(
    (
      patch: {
        module?: string | undefined;
        view?: string | undefined;
        record?: string | undefined;
      },
      replace = false,
    ) => {
      const targetModule = patch.module === undefined ? moduleId : patch.module;
      const view = Object.hasOwn(patch, "view")
        ? patch.view
        : selectedViewId || undefined;
      const target = serializeOpenViewUrl({
        section: "views",
        module: targetModule,
        view,
        record: Object.hasOwn(patch, "record")
          ? patch.record
          : isUuid(requestedRecord)
            ? requestedRecord
            : undefined,
        // Opening or closing a record keeps the temporary changes.
        changes:
          targetModule === moduleId && view === (selectedViewId || undefined)
            ? (temporaryChanges ?? undefined)
            : undefined,
      });
      if (
        replace &&
        typeof window !== "undefined" &&
        target === `${window.location.pathname}${window.location.search}`
      )
        return;
      startNavigation(() => {
        if (replace) router.replace(target as Route, { scroll: false });
        else router.push(target as Route, { scroll: false });
      });
    },
    // This callback's identity tracks the current address and temporary draft.
    // eslint-disable-next-line react-hooks/preserve-manual-memoization -- dependencies are listed explicitly
    [moduleId, requestedRecord, router, selectedViewId, temporaryChanges],
  );

  const openRecordFromResults = (
    recordId: string,
    pageContext?: RecordInspectionPage,
    fromList = true,
  ) => {
    if (fromList) createdRecord.openedFromList(recordId);
    endListChange();
    const rows = pageContext?.rows ?? listRows;
    if (
      moduleId &&
      (pageContext || !listRefused) &&
      rows.some((row) => row.id === recordId)
    ) {
      setInspectionContext({
        key: inspectionKey,
        recordId,
        rows: [...rows],
        offset: 0,
        total: pageContext?.total ?? activeList.total ?? rows.length,
        definition: appliedDraftDefinition,
        source: pageContext?.source ?? {
          kind: "records",
          limit: RECORD_PAGE_SIZE,
          group:
            generalGroupedView && groupBySpec && generalSelectedGroup
              ? {
                  fieldId: groupBySpec.fieldId,
                  fieldType: groupBySpec.expectedType,
                  selected: generalSelectedGroup,
                  offset: 0,
                }
              : null,
        },
      });
    } else {
      setInspectionContext(null);
    }
    setRoute({ record: recordId });
  };

  const navigateInspectedRecord = (direction: -1 | 1) => {
    const context = activeInspectionContext;
    if (!context || !moduleId || inspectedIndex < 0 || inspectionLoading)
      return;
    const adjacent = listRows[inspectedIndex + direction];
    if (adjacent) {
      setInspectionContext({
        ...context,
        recordId: adjacent.id,
        rows: [...listRows],
        offset: 0,
        total: activeList.total ?? context.total,
      });
      setRoute({ record: adjacent.id });
      return;
    }
    if (direction > 0 && activeList.hasMore) {
      previewNextRef.current = { direction, key: inspectionKey };
      setInspectionLoading(true);
      setInspectionError(null);
      void activeList.loadMore();
      return;
    }
    if (direction < 0 && inspectedIndex === 0) return;
    setInspectionError(
      activeList.error
        ? "Adjacent records could not be loaded. Try again."
        : "The adjacent record is unavailable. Return to results and try again.",
    );
  };

  useEffect(() => {
    const pending = previewNextRef.current;
    if (!pending || pending.key !== inspectionKey || !activeInspectionContext)
      return;
    if (listRefused) {
      previewNextRef.current = null;
      setInspectionLoading(false);
      return;
    }
    const index = listRows.findIndex((row) => row.id === requestedRecord);
    if (index < 0) {
      previewNextRef.current = null;
      setInspectionLoading(false);
      return;
    }
    const adjacent = listRows[index + pending.direction];
    if (adjacent) {
      previewNextRef.current = null;
      setInspectionLoading(false);
      setInspectionError(null);
      setInspectionContext({
        ...activeInspectionContext,
        recordId: adjacent.id,
        rows: [...listRows],
        offset: 0,
        total: activeList.total ?? activeInspectionContext.total,
      });
      setRoute({ record: adjacent.id });
      return;
    }
    if (!activeList.loadingMore) {
      previewNextRef.current = null;
      setInspectionLoading(false);
      if (activeList.error || !activeList.hasMore || activeList.stalled)
        setInspectionError("Adjacent records could not be loaded. Try again.");
    }
  }, [
    activeInspectionContext,
    activeList.error,
    activeList.hasMore,
    activeList.loadingMore,
    activeList.stalled,
    activeList.total,
    inspectionKey,
    listRefused,
    listRows,
    requestedRecord,
    setRoute,
  ]);

  const copyInspectedRecordLink = async () => {
    if (!moduleId || !isUuid(requestedRecord)) return;
    const path = serializeOpenViewUrl({
      section: "views",
      module: moduleId,
      view: selectedViewId || undefined,
      record: requestedRecord,
    });
    try {
      await navigator.clipboard.writeText(
        new URL(path, window.location.origin).href,
      );
      setNotice("Link copied.");
    } catch {
      setInspectionError("Copy is unavailable in this browser.");
    }
  };

  const returnToResults = () => {
    inspectionRequest.current += 1;
    previewNextRef.current = null;
    setInspectionLoading(false);
    setInspectionContext(null);
    setInspectionError(null);
    setRoute({ record: undefined });
  };

  const selectSavedView = (next: string) => {
    if (!moduleId || next === selectedViewId) return;
    const href = serializeOpenViewUrl({
      section: "views",
      module: moduleId,
      view: next || undefined,
    }) as Route;
    const resume = () => {
      setExplicitUnsavedModules((current) => {
        const shouldBeUnsaved = next === "";
        if (current.has(moduleId) === shouldBeUnsaved) return current;
        const updated = new Set(current);
        if (shouldBeUnsaved) updated.add(moduleId);
        else updated.delete(moduleId);
        return updated;
      });
      startNavigation(() => router.push(href, { scroll: false }));
    };
    // DR-1.3: only a view manager is asked; for anyone else the draft goes
    // at once, and its address entry keeps it for Back.
    if (dirty && canManageViews)
      setPendingNavigation({ href, resume, discardDraft: true });
    else {
      if (dirty) setDraftState(null);
      resume();
    }
  };

  useEffect(() => {
    const cancelActiveLookup = () => {
      if (deepLinkStatusRef.current?.status === "loading") {
        deepLinkRequest.current += 1;
        deepLinkStatusRef.current = null;
      }
    };
    if (
      !requestedView ||
      !isUuid(requestedView) ||
      !currentWorkspace ||
      (requestedModule &&
        !catalog?.some((sourceEntry) => sourceEntry.id === requestedModule))
    ) {
      cancelActiveLookup();
      return;
    }
    if (listedActiveView) {
      cancelActiveLookup();
      deepLinkStatusRef.current = null;
      setDeepLinkLookup((current) =>
        current?.id === requestedView ? null : current,
      );
      return;
    }
    if (deepLinkView?.id === requestedView && !deepLinkView.isDeleted) {
      cancelActiveLookup();
      deepLinkStatusRef.current = null;
      if (
        !requestedModule &&
        catalog?.some(
          (sourceEntry) => sourceEntry.id === deepLinkView.moduleId,
        ) &&
        moduleId !== deepLinkView.moduleId
      )
        setRoute(
          { module: deepLinkView.moduleId, view: deepLinkView.id },
          true,
        );
      else if (deepLinkView.moduleId !== moduleId) {
        deepLinkStatusRef.current = { id: requestedView, status: "error" };
        setDeepLinkLookup({ id: requestedView, status: "error" });
      }
      return;
    }
    if (
      deepLinkStatusRef.current?.id === requestedView &&
      (deepLinkStatusRef.current.status === "loading" ||
        deepLinkStatusRef.current.status === "error")
    )
      return;

    const request = ++deepLinkRequest.current;
    deepLinkStatusRef.current = { id: requestedView, status: "loading" };
    setDeepLinkLookup({ id: requestedView, status: "loading" });
    void getOpenViewSavedView(requestedView)
      .then((view) => {
        if (request !== deepLinkRequest.current) return;
        if (
          view.isDeleted ||
          !catalog?.some((sourceEntry) => sourceEntry.id === view.moduleId) ||
          (requestedModule && requestedModule !== view.moduleId)
        ) {
          deepLinkStatusRef.current = { id: requestedView, status: "error" };
          setDeepLinkLookup({ id: requestedView, status: "error" });
          return;
        }
        deepLinkStatusRef.current = null;
        setDeepLinkView(view);
        setModuleWorkspace((previous) => {
          if (!previous || previous.moduleId !== view.moduleId) return previous;
          return {
            ...previous,
            views: upsertSavedView(previous.views, view),
          };
        });
        setDeepLinkLookup(null);
        if (!requestedModule && moduleId !== view.moduleId)
          setRoute({ module: view.moduleId, view: view.id }, true);
      })
      .catch(() => {
        if (request !== deepLinkRequest.current) return;
        deepLinkStatusRef.current = { id: requestedView, status: "error" };
        setDeepLinkLookup({ id: requestedView, status: "error" });
      });
    return () => {
      if (request === deepLinkRequest.current) {
        deepLinkRequest.current += 1;
        if (
          deepLinkStatusRef.current?.id === requestedView &&
          deepLinkStatusRef.current.status === "loading"
        )
          deepLinkStatusRef.current = null;
      }
    };
  }, [
    catalog,
    currentWorkspace,
    deepLinkView,
    listedActiveView,
    moduleId,
    requestedModule,
    requestedView,
    setRoute,
  ]);

  const navigationGuard = useCallback(
    (href: string, resume: () => void) => {
      if (pendingAction) return false;
      if (!dirty) return true;
      if (
        typeof window !== "undefined" &&
        new URL(href, window.location.origin).href === window.location.href
      )
        return true;
      // DR-1.3: someone who cannot save a view leaves at once, as "Discard
      // and continue" does: the draft goes inside the navigation, so the
      // address entry keeps it for Back.
      if (!canManageViews) {
        setDraftState(null);
        startNavigation(resume);
        return false;
      }
      setPendingNavigation({ href, resume, discardDraft: true });
      return false;
    },
    [
      // eslint-disable-next-line react-hooks/preserve-manual-memoization -- dependencies are listed explicitly
      canManageViews,
      dirty,
      pendingAction,
      setDraftState,
      setPendingNavigation,
      startNavigation,
    ],
  );
  useWorkspaceNavigationGuard(navigationGuard);

  const confirmDraftDiscard = (resume: () => void) => {
    if (!dirtyRef.current || !canManageViews) {
      resume();
      return;
    }
    setPendingNavigation({
      href: typeof window === "undefined" ? "/openview" : window.location.href,
      resume,
      discardDraft: false,
    });
  };

  const updateDraft = (update: (current: SavedDraft) => SavedDraft) => {
    const next = update(draft);
    if (
      JSON.stringify(next.definition) !== JSON.stringify(draft.definition) ||
      next.presentation.groupByFieldId !== draft.presentation.groupByFieldId
    ) {
      setGeneralSelectedGroup(null);
    }
    editRevision.current += 1;
    draftRef.current = next;
    const nextDirty = JSON.stringify(next) !== JSON.stringify(baseDraft);
    dirtyRef.current = nextDirty;
    setDraftState(nextDirty ? { key: draftKey, value: next } : null);
    setNotice("");
    setActionError("");
  };

  const updateDefinition = (
    update: (current: OpenViewQueryDefinition) => OpenViewQueryDefinition,
  ) =>
    updateDraft((current) => ({
      ...current,
      definition: update(current.definition),
    }));

  const filterRowKeyFor = (
    filter: OpenViewQueryDefinition["filters"][number],
    index: number,
  ) => {
    if (filterRowKeyState?.draftKey === draftKey) {
      const existingKey = filterRowKeyState.keys.get(filter);
      if (existingKey) return existingKey;
    }
    return `${draftKey}:saved-filter:${index}`;
  };

  const updateFilterAtIndex = (
    filters: OpenViewQueryDefinition["filters"],
    index: number,
    update: (
      filter: OpenViewQueryDefinition["filters"][number],
    ) => OpenViewQueryDefinition["filters"][number],
  ) =>
    filters.map((filter, filterIndex) => {
      if (filterIndex !== index) return filter;
      const updated = update(filter);
      const keys = new Map<object, string>();
      filters.forEach((candidate, candidateIndex) => {
        keys.set(
          candidateIndex === index ? updated : candidate,
          filterRowKeyFor(candidate, candidateIndex),
        );
      });
      setFilterRowKeyState({ draftKey, keys });
      return updated;
    });

  const updateFilter = (
    index: number,
    update: (
      filter: OpenViewQueryDefinition["filters"][number],
    ) => OpenViewQueryDefinition["filters"][number],
  ) =>
    updateDefinition((current) => ({
      ...current,
      filters: updateFilterAtIndex(current.filters, index, update),
    }));

  const removeFilter = (index: number) =>
    updateDefinition((current) => {
      const keys = new Map<object, string>();
      current.filters.forEach((item, itemIndex) => {
        if (itemIndex !== index)
          keys.set(item, filterRowKeyFor(item, itemIndex));
      });
      setFilterRowKeyState({ draftKey, keys });
      return {
        ...current,
        filters: current.filters.filter((_, itemIndex) => itemIndex !== index),
      };
    });

  // OD14, N6, N15: the first choice field stays pinned in the filter row even under `or`.
  const quickField = fields.find(
    (field) => openViewEffectiveFieldType(field) === "select",
  );
  // DR-SI-1.4, N17: "<Field> is <value>" replaces the field's applied
  // conditions; on the quick-filter field it is that strip's choice. Back
  // removes it. A cell's "Filter by" uses the same setters for its type.
  const applyFilterCondition = (
    fieldId: string,
    condition: OpenViewQueryDefinition["filters"][number],
  ) => {
    // Mark the entry this leaves, then add the entry the condition lives
    // in; the router keeps a mark in the state it copies.
    const mark = ++showOnlyMarks.current;
    showOnlyHistory.current = [
      ...showOnlyHistory.current,
      { draftKey, mark, draft: dirty ? draft : null },
    ];
    window.history.replaceState(
      { [SHOW_ONLY_MARK]: mark },
      "",
      window.location.href,
    );
    window.history.pushState(null, "", window.location.href);
    updateDefinition((current) => {
      const keys = new Map<object, string>();
      const filters = current.filters.filter((item, itemIndex) => {
        if (replacedByShowOnly(item, fieldId)) return false;
        keys.set(item, filterRowKeyFor(item, itemIndex));
        return true;
      });
      keys.set(
        condition,
        `${draftKey}:show-only:${nextFilterRowKey.current++}`,
      );
      setFilterRowKeyState({ draftKey, keys });
      return { ...current, filters: [...filters, condition] };
    });
  };
  const applyShowOnly = (field: OpenViewDataSourceField, value: string) =>
    applyFilterCondition(field.id, showOnlyCondition(field.id, value));
  const applyFilterByValue = (
    field: OpenViewDataSourceField,
    value: unknown,
  ) => {
    const condition = filterByCondition(field, value);
    if (condition) applyFilterCondition(field.id, condition);
  };

  const reconcileRecordIds = async (
    ids: readonly string[],
    key: string,
    definition: OpenViewQueryDefinition,
  ) => {
    if (!moduleId) return;
    for (const id of ids) {
      try {
        const page = await queryOpenViewRecords({
          moduleId,
          definition: {
            ...definition,
            filters: [],
            search: id,
            searchFields: [],
            deleted: "include",
          },
          limit: 1,
          offset: 0,
        });
        const fresh = page.items.find((row) => row.id === id);
        if (!fresh) activeList.removeItem(id, key);
        else if (recordStaysInList(fresh, definition)) {
          if (activeList.items.some((row) => row.id === id))
            activeList.patchItem(id, () => fresh, key);
          else void activeList.refresh({ own: true });
        } else activeList.removeItem(id, key);
      } catch {
        // The next read settles it.
      }
    }
  };

  // One list change at a time: one `batch-update`, then the page status
  // and its Undo (DR-SI-1.6 to DR-SI-1.9, DR-SI-5.7 to DR-SI-5.10).
  const startListChange = ({
    field,
    sent,
    items,
    scope,
    undo,
    busyRecordId,
    keepSelection = false,
    followRemoved = null,
  }: {
    field: Parameters<typeof runListChange>[0]["field"];
    sent: SentRecord[];
    items: RecordBatchItem[];
    scope: "cell" | "selection";
    undo: boolean;
    busyRecordId: string | null;
    /** A context-menu action on one row leaves another row's selection. */
    keepSelection?: boolean;
    /** A one-record menu change: follow this row if the list drops it. */
    followRemoved?: { recordId: string; nextId: string | null } | null;
  }) => {
    if (!moduleId || listBusy || items.length === 0) return;
    const key = listActionsKey;
    const resetKey = activeResetKey;
    const definition = appliedDraftDefinition;
    const run = ++listChangeRun.current;
    const offered = listNotice?.undo ?? null;
    pendingRemovedFocus.current = null;
    setListChange({
      key,
      busy: {
        recordId: busyRecordId,
        fieldId: field.id,
        value: items[0].value,
      },
      // An Undo keeps the change's words until it settles.
      notice: undo ? listNotice : null,
    });
    const endOwn = beginOwnRecordChange();
    void (async () => {
      try {
        const outcome = await runListChange({
          field,
          fields,
          sent,
          items,
          scope,
          undo,
          send: (batch) =>
            batchUpdateOpenViewRecords({ moduleId, items: batch }),
        });
        if (run !== listChangeRun.current) return;
        setListChange({
          key,
          busy: null,
          notice: outcome.keepUndo
            ? { ...outcome.notice, undo: offered }
            : outcome.notice,
        });
        if (outcome.updated.length > 0) {
          setListRowUpdates((current) => {
            const rows = new Map(current?.key === key ? current.rows : []);
            for (const record of outcome.updated) rows.set(record.id, record);
            return { key, rows };
          });
          settleOwnRecords(outcome.updated, resetKey, definition, {
            reread: true,
            endOwn,
          });
        }
        if (
          scope === "selection" &&
          !undo &&
          !keepSelection &&
          outcome.updated.length > 0
        ) {
          setRowSelection(null);
          focusToolbarAfterBar(false);
        }
        if (outcome.readAgain)
          void reconcileRecordIds(
            sent.map((item) => item.recordId),
            resetKey,
            definition,
          );
        if (outcome.updated.length > 0 || outcome.readAgain)
          setRecordChanges((value) => value + 1);
        if (
          followRemoved &&
          outcome.updated.some((record) => record.id === followRemoved.recordId)
        )
          pendingRemovedFocus.current = followRemoved;
      } finally {
        endOwn();
      }
    })();
  };
  const changeRows = (
    rows: readonly OpenViewRecord[],
    field: OpenViewDataSourceField,
    value: unknown,
    scope: "cell" | "selection",
    keepSelection = false,
  ) => {
    const items = changeItems(rows, field.id, value);
    const changing = new Set(items.map((item) => item.recordId));
    const singleRow = rows[0];
    let followRemoved: { recordId: string; nextId: string | null } | null =
      null;
    if (
      scope === "selection" &&
      keepSelection &&
      rows.length === 1 &&
      singleRow
    ) {
      const order = listRows.map((row) => row.id);
      const at = order.indexOf(singleRow.id);
      followRemoved = {
        recordId: singleRow.id,
        nextId: at >= 0 ? (order[at + 1] ?? null) : null,
      };
    }
    startListChange({
      field,
      items,
      scope,
      undo: false,
      keepSelection,
      followRemoved,
      busyRecordId: scope === "cell" ? (rows[0]?.id ?? null) : null,
      sent: rows
        .filter((row) => changing.has(row.id))
        .map((row) => ({
          recordId: row.id,
          title: listTitle(row),
          previous: row.data[field.id] ?? null,
        })),
    });
  };
  const undoListChange = () => {
    const undo = listNotice?.undo;
    if (!undo) return;
    startListChange({
      field: undo.field,
      items: undo.items,
      scope: undo.scope,
      undo: true,
      busyRecordId:
        undo.scope === "cell" ? (undo.items[0]?.recordId ?? null) : null,
      sent: undoSent(undo),
    });
  };
  // The toolbar row returns where the selection bar was; so does focus,
  // when the bar took it with it.
  const focusToolbarAfterBar = (always: boolean) =>
    window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (always || !active || active === document.body)
        document.getElementById(SEARCH_ID)?.focus();
    });
  // G8: the offer to undo ends with the person's next action.
  const endListChange = () => {
    if (!listBusy) setListChange(null);
  };
  // N17 decision 9: a single record's Delete from its list menu deletes at
  // once with a 12s toast Undo; a refusal of that restore explains itself.
  const restoreDeletedRecord = async (
    record: OpenViewRecord,
    recordFields: readonly OpenViewDataSourceField[],
  ) => {
    const key = activeResetKey;
    const endOwn = beginOwnRecordChange();
    try {
      await restoreOpenViewRecord(record.id);
      settleOwnGroups(true);
      reportDone(DELETE_UNDO_WORDS.restored);
      // The toast outlives the render that deleted: read the rows of now.
      if (!activeListRef.current.items.some((row) => row.id === record.id))
        void activeList.refresh({ own: true });
      setRecordChanges((value) => value + 1);
    } catch (error) {
      const failure = deleteUndoFailure(error, recordFields);
      if (failure.kind === "already-restored") {
        settleOwnGroups(true);
        reportError(DELETE_UNDO_WORDS.alreadyRestored);
        void activeList.refresh({ own: true });
        setRecordChanges((value) => value + 1);
      } else if (failure.kind === "deleted-forever") {
        activeList.removeItem(record.id, key);
        settleOwnGroups(true);
        reportError(DELETE_UNDO_WORDS.deletedForever);
        setRecordChanges((value) => value + 1);
      } else if (failure.kind === "refused") reportError(failure.message);
      else reportError(failure.message, failure.reference);
    } finally {
      endOwn();
    }
  };
  const deleteRecordFromList = async (
    record: OpenViewRecord,
  ): Promise<boolean> => {
    if (!moduleId || listBusy || pendingAction) return false;
    endListChange();
    const key = activeResetKey;
    const endOwn = beginOwnRecordChange();
    try {
      await deleteOpenViewRecord(record.id);
    } catch (error) {
      endOwn();
      reportError(
        apiErrorMessage(error, "The record could not be deleted."),
        apiErrorReference(error),
      );
      return false;
    }
    settleOwnGroups(true);
    activeList.removeItem(record.id, key);
    const recordFields = fields;
    reportUndoable("Record deleted.", () => {
      void restoreDeletedRecord(record, recordFields);
    });
    setRecordChanges((value) => value + 1);
    endOwn();
    return true;
  };
  const choiceCell: ChoiceCellRenderer = (row, field, variant) => {
    const stored = row.data[field.id];
    const busy = listBusy?.recordId === row.id && listBusy.fieldId === field.id;
    const value = busy ? listBusy.value : stored;
    if (value === null || value === undefined || value === "") return null;
    const label = busy
      ? (selectOptions(field).find((option) => option.id === value)?.label ??
        String(value))
      : String(openViewRecordFieldValue(row, field));
    return (
      <ChoiceCellMenu
        fieldName={field.name}
        label={label}
        variant={variant}
        busy={busy}
        disabled={Boolean(listBusy) || Boolean(pendingAction)}
        onShowOnly={
          typeof stored === "string" &&
          showOnlyOffered(draft.definition, field.id, stored)
            ? () => applyShowOnly(field, stored)
            : null
        }
        change={
          canWriteRecords && !row.isDeleted
            ? {
                options: changeOptions(field),
                current: stored === "" ? null : stored,
                onPick: (next) => changeRows([row], field, next, "cell"),
              }
            : null
        }
      />
    );
  };

  const addFilter = (
    newFilter: OpenViewQueryDefinition["filters"][number],
  ): string | null => {
    if (draft.definition.filters.length >= MAX_VIEW_FILTERS) return null;
    const newKey = `${draftKey}:new-filter:${nextFilterRowKey.current++}`;
    updateDefinition((current) => {
      if (current.filters.length >= MAX_VIEW_FILTERS) return current;
      const keys = new Map<object, string>();
      current.filters.forEach((item, itemIndex) => {
        keys.set(item, filterRowKeyFor(item, itemIndex));
      });
      keys.set(newFilter, newKey);
      setFilterRowKeyState({ draftKey, keys });
      return { ...current, filters: [...current.filters, newFilter] };
    });
    return newKey;
  };

  const updatePresentation = (
    update: (
      current: OpenViewSavedView["presentation"],
    ) => OpenViewSavedView["presentation"],
  ) =>
    updateDraft((current) => ({
      ...current,
      presentation: update(current.presentation),
    }));

  const updatePresentationFieldVisibility = (
    fieldId: string,
    visible: boolean,
  ) => {
    const currentVisibleIds = visibleFields.map((field) => field.id);
    if (visible) {
      updatePresentation((current) => {
        const columnFieldIds = current.columnFieldIds.length
          ? current.columnFieldIds
          : currentVisibleIds;
        if (columnFieldIds.includes(fieldId) || columnFieldIds.length >= 20)
          return current;
        return { ...current, columnFieldIds: [...columnFieldIds, fieldId] };
      });
      return;
    }
    if (presentationLayout === "table" && currentVisibleIds.length <= 1) return;
    updatePresentation((current) => {
      const columnFieldIds = current.columnFieldIds.length
        ? current.columnFieldIds
        : currentVisibleIds;
      const nextColumnFieldIds = columnFieldIds.filter((id) => id !== fieldId);
      return {
        ...current,
        columnFieldIds: nextColumnFieldIds,
        pinnedFieldIds: current.pinnedFieldIds.filter((id) =>
          nextColumnFieldIds.includes(id),
        ),
      };
    });
  };

  const movePresentationField = (fieldId: string, direction: -1 | 1) => {
    const visibleIds = presentationVisibleFields.map((field) => field.id);
    const index = visibleIds.indexOf(fieldId);
    const nextPosition = index + direction;
    if (index < 0 || nextPosition < 0 || nextPosition >= visibleIds.length)
      return;
    const pinnedIndex = pinnedField ? visibleIds.indexOf(pinnedField.id) : -1;
    if (presentationLayout === "table" && pinnedIndex >= 0) {
      if (
        (fieldId === pinnedField?.id && direction === 1) ||
        (fieldId !== pinnedField?.id && nextPosition === pinnedIndex)
      )
        return;
    }
    const nextVisibleIds = [...visibleIds];
    [nextVisibleIds[index], nextVisibleIds[nextPosition]] = [
      nextVisibleIds[nextPosition],
      nextVisibleIds[index],
    ];
    const reorderableIds = new Set(visibleIds);
    updatePresentation((current) => {
      const columnFieldIds = current.columnFieldIds.length
        ? current.columnFieldIds
        : visibleFields.map((field) => field.id);
      let nextIdIndex = 0;
      return {
        ...current,
        columnFieldIds: columnFieldIds.map((id) =>
          reorderableIds.has(id) ? nextVisibleIds[nextIdIndex++] : id,
        ),
      };
    });
  };

  const updatePinnedField = (fieldId: string, pinned: boolean) => {
    if (!pinned) {
      updatePresentation((current) => ({
        ...current,
        pinnedFieldIds: current.pinnedFieldIds.filter((id) => id !== fieldId),
      }));
      return;
    }
    updatePresentation((current) => {
      const columnFieldIds = current.columnFieldIds.length
        ? current.columnFieldIds
        : visibleFields.map((field) => field.id);
      return {
        ...current,
        columnFieldIds: [
          fieldId,
          ...columnFieldIds.filter((id) => id !== fieldId),
        ],
        pinnedFieldIds: [fieldId],
      };
    });
  };

  const acceptSavedView = (view: OpenViewSavedView, select = true) => {
    setModuleWorkspace((previous) => {
      if (!previous || previous.moduleId !== view.moduleId) return previous;
      return { ...previous, views: upsertSavedView(previous.views, view) };
    });
    setDeepLinkView((current) => (current?.id === view.id ? view : current));
    if (select)
      setRoute(
        { module: view.moduleId, view: view.id, record: undefined },
        true,
      );
  };

  const saveView = async (
    mode: "create" | "update",
    name: string,
    resolveConflict = false,
  ) => {
    if (
      !canManageViews ||
      !moduleId ||
      pendingAction ||
      incompleteFilters ||
      (saveConflict && mode === "update" && !resolveConflict)
    )
      return;
    draftRef.current = draft;
    const cleanName = name.trim();
    if (!cleanName) {
      setSaveError("Give this view a name before saving.");
      return;
    }
    if (mode === "update" && !saveTarget) return;
    const submittedRevision = editRevision.current;
    setSaveError("");
    setActionError("");
    setPendingAction(mode === "update" ? UPDATING_VIEW : SAVING_VIEW);
    try {
      const saved =
        mode === "update" && saveTarget
          ? await updateOpenViewSavedView({
              id: saveTarget.id,
              revision: saveTarget.revision,
              name: cleanName,
              definition: normalizeFilterValues(draft.definition),
              presentation: draft.presentation,
            })
          : await createOpenViewSavedView({
              moduleId,
              name: cleanName,
              definition: normalizeFilterValues(draft.definition),
              presentation: draft.presentation,
            });
      const changedDuringSave = submittedRevision !== editRevision.current;
      acceptSavedView(saved, !changedDuringSave);
      setSaveConflict(null);
      if (!changedDuringSave) {
        draftRef.current = draftForView(saved);
        dirtyRef.current = false;
        setDraftState(null);
        setSaveOpen(false);
        setNotice(`“${saved.name}” was saved.`);
      } else {
        const latestDraft = draftRef.current;
        const newerEditsRemain =
          JSON.stringify(latestDraft) !== JSON.stringify(draftForView(saved));
        dirtyRef.current = newerEditsRemain;
        setDraftState(
          newerEditsRemain ? { key: draftKey, value: latestDraft } : null,
        );
        setNotice(
          newerEditsRemain
            ? `“${saved.name}” was saved. Your newer edits remain open as an unsaved draft.`
            : `“${saved.name}” was saved.`,
        );
      }
    } catch (error) {
      const conflict = getOpenViewConflict(error);
      if (conflict && saveTarget) {
        setSaveOpen(true);
        try {
          const latest = await getOpenViewSavedView(saveTarget.id);
          setModuleWorkspace((previous) => {
            if (!previous || previous.moduleId !== latest.moduleId)
              return previous;
            return {
              ...previous,
              views: upsertSavedView(previous.views, latest),
            };
          });
          setDeepLinkView((current) =>
            current?.id === latest.id ? latest : current,
          );
          const local = draftRef.current;
          setSaveConflict({
            base: saveTarget,
            latest,
            local: { ...local, name: cleanName },
          });
          setSaveName(cleanName);
          setSaveError("");
          setActionError("");
        } catch (refreshError) {
          setSaveError(
            `${apiErrorMessage(refreshError, "The latest saved view could not be reloaded.")} Your local edits remain open.`,
            refreshError,
          );
        }
      } else {
        setSaveError(
          apiErrorMessage(
            error,
            "The view could not be saved. Your edits remain open.",
          ),
          error,
        );
      }
    } finally {
      setPendingAction("");
    }
  };

  // DR-3.5: Save view with an unfinished row sends nothing; the filter opens
  // with the error under it, and focus moves to the first unfinished one.
  const refuseUnfinishedSave = () => {
    const keys = new Set(
      draft.definition.filters.flatMap((filter, index) =>
        isFilterApplied(filter) ? [] : [filterRowKeyFor(filter, index)],
      ),
    );
    if (keys.size === 0) return false;
    setRefusedFilterRows({ draftKey, keys, focus: true });
    return true;
  };

  const saveChanges = () => {
    if (!activeSaved || !canEditSaved || saveConflict) return;
    if (refuseUnfinishedSave()) return;
    void saveView("update", activeSaved.name);
  };

  const openSaveDialog = (asNew?: boolean) => {
    if (saveConflict) {
      setSaveOpen(true);
      return;
    }
    if (asNew && refuseUnfinishedSave()) return;
    setSaveError("");
    setSaveAsNew(Boolean(asNew));
    setSaveName(asNew ? "" : (saveTarget?.name ?? ""));
    setSaveOpen(true);
  };

  const copyViewLink = async () => {
    try {
      // The address carries any unsaved changes, so the link shares them.
      await navigator.clipboard.writeText(window.location.href);
      setNotice("Link copied.");
    } catch {
      setActionError("Copy is unavailable in this browser.");
    }
  };

  const reloadConflictLatest = () => {
    if (!saveConflict) return;
    const { latest } = saveConflict;
    const latestDraft = draftForView(latest);
    setDraftState(null);
    draftRef.current = latestDraft;
    dirtyRef.current = false;
    setDeepLinkView(latest);
    setModuleWorkspace((previous) => {
      if (!previous || previous.moduleId !== latest.moduleId) return previous;
      return {
        ...previous,
        views: upsertSavedView(previous.views, latest),
      };
    });
    setSaveConflict(null);
    setSaveOpen(false);
    setSaveError("");
    setNotice(`Reloaded latest revision ${latest.revision}.`);
  };

  const saveMyVersionOverLatest = () => {
    if (!saveConflict || pendingAction) return;
    void saveView("update", saveName.trim() || saveConflict.local.name, true);
  };

  const archiveView = async () => {
    if (!activeSaved || !canEditSaved || pendingAction) return;
    setArchiveError("");
    setPendingAction(ARCHIVING_VIEW);
    try {
      await archiveOpenViewSavedView({
        id: activeSaved.id,
        revision: activeSaved.revision,
      });
      const archivedView = {
        ...activeSaved,
        isDefault: false,
        isDeleted: true,
        revision: activeSaved.revision + 1,
      };
      setModuleWorkspace((previous) => {
        if (!previous || previous.moduleId !== activeSaved.moduleId)
          return previous;
        return {
          ...previous,
          views: upsertSavedView(previous.views, archivedView),
        };
      });
      setDeepLinkView((current) =>
        current?.id === archivedView.id ? archivedView : current,
      );
      setDraftState(null);
      setRoute({ view: undefined, record: undefined }, true);
      setArchiveOpen(false);
      setNotice(`“${activeSaved.name}” was archived.`);
      refreshModule();
    } catch (error) {
      setArchiveError(
        apiErrorMessage(error, "The saved view could not be archived."),
        error,
      );
    } finally {
      setPendingAction("");
    }
  };

  const restoreView = async (view: OpenViewSavedView) => {
    if (!canManageViews || !view.canEdit || pendingAction) return;
    setArchivedError("");
    setPendingAction(`Restoring ${view.name}…`);
    try {
      const restored = await restoreOpenViewSavedView({
        id: view.id,
        revision: view.revision,
      });
      setModuleWorkspace((previous) => {
        if (!previous || previous.moduleId !== restored.moduleId)
          return previous;
        return {
          ...previous,
          views: upsertSavedView(previous.views, restored),
        };
      });
      setDeepLinkView((current) =>
        current?.id === restored.id ? restored : current,
      );
      setDraftState(null);
      setArchivedError("");
      setArchivedNotice(`“${restored.name}” was restored.`);
      setNotice(`“${restored.name}” was restored.`);
      setRoute({ view: restored.id, record: undefined }, true);
      refreshModule();
    } catch (error) {
      setArchivedError(
        apiErrorMessage(error, "The saved view could not be restored."),
        error,
      );
    } finally {
      setPendingAction("");
    }
  };

  const setDefault = async () => {
    if (!activeSaved || !canEditSaved || pendingAction) return;
    setActionError("");
    setPendingAction(
      currentDefault
        ? "Clearing the default view…"
        : "Setting the default view…",
    );
    try {
      const saved = await updateOpenViewSavedView({
        id: activeSaved.id,
        revision: activeSaved.revision,
        isDefault: !currentDefault,
      });
      // Setting a default clears the previous one on the server; reread the
      // module so every view shows its current revision.
      setModuleWorkspace((previous) =>
        previous && previous.moduleId === saved.moduleId
          ? {
              ...previous,
              views: upsertSavedView(
                previous.views.map((view) =>
                  saved.isDefault && view.isDefault
                    ? { ...view, isDefault: false }
                    : view,
                ),
                saved,
              ),
            }
          : previous,
      );
      setDeepLinkView((current) =>
        current?.id === saved.id ? saved : current,
      );
      if (!saved.isDefault && !routedView) setDraftState(null);
      setNotice(
        saved.isDefault
          ? `“${saved.name}” is now the default view of this module.`
          : "The default view was cleared.",
      );
      refreshModule();
    } catch (error) {
      setActionError(
        apiErrorMessage(error, "The default view could not be changed."),
        error,
      );
    } finally {
      setPendingAction("");
    }
  };

  const resetChanges = () => {
    if (!dirty || pendingAction || saveConflict) return;
    const restoredDraft = activeSaved ? draftForView(activeSaved) : baseDraft;
    editRevision.current += 1;
    draftRef.current = restoredDraft;
    dirtyRef.current = false;
    setDraftState(null);
    setGeneralSelectedGroup(null);
    setActionError("");
    setNotice("View changes were reset.");
  };

  const duplicateActiveView = async () => {
    if (
      !activeSaved ||
      !moduleId ||
      pendingAction ||
      saveConflict ||
      incompleteFilters
    )
      return;
    const submittedRevision = editRevision.current;
    const submittedDraft = draftRef.current;
    setActionError("");
    setNotice("");
    setPendingAction("Duplicating saved view…");
    try {
      const duplicated = await createOpenViewSavedView({
        moduleId,
        name: duplicateViewName(activeSaved.name, moduleViews),
        definition: normalizeFilterValues(submittedDraft.definition),
        presentation: submittedDraft.presentation,
      });
      setModuleWorkspace((previous) => {
        if (!previous || previous.moduleId !== duplicated.moduleId)
          return previous;
        return {
          ...previous,
          views: upsertSavedView(previous.views, duplicated),
        };
      });
      const changedDuringDuplicate = submittedRevision !== editRevision.current;
      const nextDraft = changedDuringDuplicate
        ? draftRef.current
        : draftForView(duplicated);
      draftRef.current = nextDraft;
      const newerEditsRemain =
        JSON.stringify(nextDraft) !== JSON.stringify(draftForView(duplicated));
      dirtyRef.current = newerEditsRemain;
      setDraftState(
        newerEditsRemain
          ? { key: `${duplicated.moduleId}:${duplicated.id}`, value: nextDraft }
          : null,
      );
      setRoute(
        { module: duplicated.moduleId, view: duplicated.id, record: undefined },
        true,
      );
      setNotice(`“${duplicated.name}” was duplicated.`);
    } catch (error) {
      setActionError(
        apiErrorMessage(
          error,
          "The saved view could not be duplicated. Your edits remain open.",
        ),
        error,
      );
    } finally {
      setPendingAction("");
    }
  };

  // Reports (DC1–DC7): the count in the switch, the Reports view's address,
  // and the report dialog, which also opens from the Records view menu.
  // Reports are an Office feature (spec editions.md ED-11): Desk reads none.
  const hasReports = useHasFeature("reports");
  const reportsReady = useFeatureReady("reports");
  const reportCountQuery = useQuery({
    ...moduleReportListOptions(moduleId ?? "", "exclude"),
    enabled: reportsReady && Boolean(moduleId && reportsTab),
  });
  const reportCount =
    reportCountQuery.data && !exportAccessDenied
      ? reportCountQuery.data.pagination.total
      : null;
  const reportCountCapped =
    reportCountQuery.data?.pagination.totalIsCapped ?? false;
  // The Sheets view's count reads the same entry as its list; a failed read
  // shows no number.
  const sheetCountQuery = useQuery({
    ...moduleWorksheetsOptions(moduleId ?? ""),
    enabled: Boolean(moduleId && sheetsTab && requestedModule === moduleId),
  });
  const sheetCount =
    sheetCountQuery.data && !exportAccessDenied
      ? sheetCountQuery.data.total
      : null;
  const [calculatedEditor, setCalculatedEditor] = useState<{
    moduleId: string;
    moduleName: string;
    mode: "create" | "edit";
    existingField?: CalculatedFieldEditorField;
    initialCreateDraft?: { name: string; draft: BuilderDraft };
  } | null>(null);
  const [pendingCalculatedDraft, setPendingCalculatedDraft] = useState<{
    sourceModuleId: string;
    moduleId: string;
    name: string;
    draft: BuilderDraft;
  } | null>(null);
  const [linkEditor, setLinkEditor] = useState<{
    moduleId: string;
    moduleName: string;
    departmentId: string;
  } | null>(null);
  const [guardEditor, setGuardEditor] = useState<{
    moduleId: string;
    moduleName: string;
    mode: "create" | "edit";
    existingGuard?: ModuleGuard;
  } | null>(null);
  const [calculatedDelete, setCalculatedDelete] = useState<{
    kind: "calculated" | "link";
    moduleId: string;
    moduleName: string;
    field: CalculatedFieldDeleteTarget;
  } | null>(null);
  const [guardDelete, setGuardDelete] = useState<{
    moduleId: string;
    moduleName: string;
    guard: ModuleGuard;
  } | null>(null);
  const [ruleEditor, setRuleEditor] = useState<{
    moduleId: string;
    moduleName: string;
    mode: "create" | "edit";
    existingRule?: ModuleAutomation;
  } | null>(null);
  const allFieldsQuery = useQuery({
    ...allFieldsOptions(moduleId ?? ""),
    enabled: Boolean(
      moduleId &&
      canManageCalculated &&
      (automationsTab ||
        calculatedEditor !== null ||
        linkEditor !== null ||
        calculatedDelete !== null ||
        guardEditor !== null ||
        ruleEditor !== null),
    ),
  });
  const linksQuery = useQuery({
    ...relationshipFieldsAllOptions(),
    enabled: Boolean(
      moduleId &&
      canManageCalculated &&
      (automationsTab ||
        calculatedEditor !== null ||
        linkEditor !== null ||
        calculatedDelete !== null ||
        ruleEditor !== null),
    ),
  });
  const hasAutomations = useHasFeature("automations");
  const automationsReady = useFeatureReady("automations");
  const guardsQuery = useQuery({
    ...moduleGuardsOptions(moduleId ?? ""),
    enabled: Boolean(
      moduleId &&
      canManageCalculated &&
      (automationsTab || guardEditor !== null) &&
      automationsReady,
    ),
  });
  const rulesQuery = useQuery({
    ...moduleRulesOptions(moduleId ?? ""),
    enabled: Boolean(
      moduleId && canManageCalculated && automationsTab && automationsReady,
    ),
  });
  const allModuleFields = useMemo(
    () =>
      allFieldsQuery.data && !exportAccessDenied ? allFieldsQuery.data : [],
    [allFieldsQuery.data, exportAccessDenied],
  );
  const allLinks = useMemo(
    () => (linksQuery.data && !exportAccessDenied ? linksQuery.data : []),
    [linksQuery.data, exportAccessDenied],
  );
  const moduleOutgoingLinks = useMemo(
    () =>
      moduleId
        ? allLinks.filter(
            (link) =>
              link.moduleId === moduleId && link.addedByDepartmentId !== null,
          )
        : [],
    [allLinks, moduleId],
  );
  const calculatedFields = useMemo(
    () => allModuleFields.filter((field) => field.type === "calculated"),
    [allModuleFields],
  );
  const moduleGuards = useMemo(
    () => (guardsQuery.data && !exportAccessDenied ? guardsQuery.data : []),
    [guardsQuery.data, exportAccessDenied],
  );
  const guardsEditionRequired =
    !hasAutomations ||
    (guardsQuery.isError && isEditionRefusal(guardsQuery.error));
  const visibleGuardsCount = guardsEditionRequired ? 0 : moduleGuards.length;
  const moduleRules = useMemo(
    () => (rulesQuery.data && !exportAccessDenied ? rulesQuery.data.items : []),
    [rulesQuery.data, exportAccessDenied],
  );
  const rulesEditionRequired =
    !hasAutomations ||
    (rulesQuery.isError && isEditionRefusal(rulesQuery.error));
  const visibleRulesCount = rulesEditionRequired
    ? 0
    : (rulesQuery.data?.pagination.total ?? moduleRules.length);
  const automationsCount =
    canManageCalculated && allFieldsQuery.data && !exportAccessDenied
      ? calculatedFields.length +
        moduleOutgoingLinks.length +
        visibleGuardsCount +
        visibleRulesCount
      : null;
  const [ruleDelete, setRuleDelete] = useState<{
    moduleId: string;
    moduleName: string;
    rule: ModuleAutomation;
  } | null>(null);
  const [ruleRuns, setRuleRuns] = useState<{
    moduleId: string;
    moduleName: string;
    rule: ModuleAutomation;
  } | null>(null);
  const [togglingRuleIds, setTogglingRuleIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [ruleToggleErrors, setRuleToggleErrors] = useState<
    Record<string, ApiErrorText>
  >({});
  const calculatedEditorOpenerRef = useRef<HTMLElement | null>(null);
  const linkEditorOpenerRef = useRef<HTMLElement | null>(null);
  const calculatedDeleteOpenerRef = useRef<HTMLElement | null>(null);
  const guardEditorOpenerRef = useRef<HTMLElement | null>(null);
  const guardDeleteOpenerRef = useRef<HTMLElement | null>(null);
  const ruleEditorOpenerRef = useRef<HTMLElement | null>(null);
  const ruleDeleteOpenerRef = useRef<HTMLElement | null>(null);
  const ruleRunsOpenerRef = useRef<HTMLElement | null>(null);
  const departmentModulesQuery = useQuery(
    departmentModulesOptions(
      linkEditor?.departmentId ?? "",
      Boolean(linkEditor?.departmentId),
    ),
  );
  const ruleTargetsQuery = useQuery({
    ...ruleTargetsOptions(
      moduleId ?? "",
      Boolean(
        moduleId &&
        canManageCalculated &&
        (automationsTab || ruleEditor !== null || guardEditor !== null) &&
        automationsReady &&
        hasAutomations,
      ),
    ),
  });
  // The department page's "Add a rule" lands here and opens the new-rule panel.
  const addRuleRequested = searchParams.get("add") === "rule";
  useEffect(() => {
    if (!addRuleRequested || !automationsTab) return;
    if (!canManageCalculated || !automationsReady || !hasAutomations) return;
    if (!moduleId || !moduleName || requestedModule !== moduleId) return;
    ruleEditorOpenerRef.current = null;
    setRuleEditor({ moduleId, moduleName, mode: "create" });
    // Used once: closing the panel or reloading must not reopen it.
    const url = new URL(window.location.href);
    url.searchParams.delete("add");
    window.history.replaceState(null, "", url);
  }, [
    addRuleRequested,
    automationsTab,
    canManageCalculated,
    automationsReady,
    hasAutomations,
    moduleId,
    moduleName,
    requestedModule,
  ]);
  const [pendingCreatedField, setPendingCreatedField] = useState<{
    moduleId: string;
    field: CalculatedField;
    phase: "append-column" | "show-column";
    focusHeader: boolean;
  } | null>(null);
  const [pendingFocusFieldId, setPendingFocusFieldId] = useState<string | null>(
    null,
  );
  useEffect(() => {
    setPendingFocusFieldId(null);
    setPendingCreatedField((current) =>
      current && current.moduleId === moduleId ? current : null,
    );
  }, [moduleId]);
  const reportsActive = Boolean(reportsTab && moduleId && moduleName);
  // Only the module the address names: a module the person cannot read keeps
  // the Records view's notice, never another module's sheets (SH-67).
  const sheetsActive = Boolean(
    sheetsTab && moduleId && moduleName && requestedModule === moduleId,
  );
  const automationsActive = Boolean(
    automationsTab &&
    moduleId &&
    moduleName &&
    requestedModule === moduleId &&
    canManageCalculated,
  );
  useEffect(() => {
    if (!pendingCalculatedDraft) return;
    if (
      moduleId &&
      moduleId !== pendingCalculatedDraft.sourceModuleId &&
      moduleId !== pendingCalculatedDraft.moduleId
    ) {
      setPendingCalculatedDraft(null);
      return;
    }
    if (
      pendingCalculatedDraft.moduleId !== moduleId ||
      !moduleName ||
      !automationsActive ||
      !canManageCalculated
    ) {
      return;
    }
    calculatedEditorOpenerRef.current = null;
    setCalculatedEditor({
      moduleId,
      moduleName,
      mode: "create",
      initialCreateDraft: {
        name: pendingCalculatedDraft.name,
        draft: pendingCalculatedDraft.draft,
      },
    });
    setPendingCalculatedDraft(null);
  }, [
    pendingCalculatedDraft,
    moduleId,
    moduleName,
    automationsActive,
    canManageCalculated,
  ]);
  // Reports, Sheets, or Automations: the Records view's list, statuses and actions rest.
  const otherViewActive = reportsActive || sheetsActive || automationsActive;
  const departmentId = source?.departmentId ?? null;
  const linkedModuleIds = useMemo(() => {
    if (
      !moduleId ||
      !canManageCalculated ||
      (!automationsActive &&
        !calculatedEditor &&
        !calculatedDelete &&
        !ruleEditor)
    ) {
      return [];
    }
    const ids = new Set<string>();
    for (const link of allLinks) {
      if (link.isDeleted || !link.targetModuleId) continue;
      if (link.moduleId === moduleId && link.targetModuleId !== moduleId) {
        const target = catalog?.find((item) => item.id === link.targetModuleId);
        if (!departmentId || target?.departmentId === departmentId) {
          ids.add(link.targetModuleId);
        }
      } else if (
        link.targetModuleId === moduleId &&
        link.moduleId !== moduleId
      ) {
        const sourceMod = catalog?.find((item) => item.id === link.moduleId);
        if (!departmentId || sourceMod?.departmentId === departmentId) {
          ids.add(link.moduleId);
        }
      }
    }
    return [...ids];
  }, [
    moduleId,
    // eslint-disable-next-line react-hooks/preserve-manual-memoization -- dependencies are listed explicitly
    canManageCalculated,
    automationsActive,
    calculatedEditor,
    calculatedDelete,
    ruleEditor,
    allLinks,
    catalog,
    departmentId,
  ]);
  const linkedModuleFieldQueries = useQueries({
    queries: linkedModuleIds.map((linkedId) => allFieldsOptions(linkedId)),
  });
  const linkedFieldsByModule = useMemo(() => {
    const map: Record<string, OpenViewDataSourceField[]> = {};
    if (moduleId) map[moduleId] = allModuleFields;
    linkedModuleIds.forEach((linkedId, index) => {
      const data = linkedModuleFieldQueries[index]?.data;
      if (data) map[linkedId] = data;
    });
    return map;
  }, [moduleId, allModuleFields, linkedModuleIds, linkedModuleFieldQueries]);
  const moduleNamesById = useMemo(
    () => new Map((catalog ?? []).map((item) => [item.id, item.name])),
    [catalog],
  );
  const automationsLinkContext = useMemo(
    () =>
      moduleId && allLinks.length > 0
        ? {
            moduleId,
            links: allLinks,
            fieldsByModule: linkedFieldsByModule,
            modules: catalog ?? [],
          }
        : undefined,
    [moduleId, allLinks, linkedFieldsByModule, catalog],
  );
  useEffect(() => {
    if (!pendingCreatedField || pendingCreatedField.moduleId !== moduleId) {
      return;
    }
    if (pendingCreatedField.phase === "append-column") {
      updateDefinition((current) =>
        appendCalculatedColumnToDefinition(current, pendingCreatedField.field),
      );
      setPendingCreatedField((current) =>
        current ? { ...current, phase: "show-column" } : null,
      );
      return;
    }
    const outcome = afterCreateColumnOutcome({
      field: pendingCreatedField.field,
      columnFieldIds: draft.presentation.columnFieldIds,
      visibleFieldIds: visibleFields.map((field) => field.id),
    });
    updatePresentationFieldVisibility(pendingCreatedField.field.id, true);
    setRecordChanges((value) => value + 1);
    if (outcome.statusMessage) {
      announce(outcome.statusMessage);
    } else if (
      pendingCreatedField.focusHeader &&
      !isCardPresentation &&
      !narrowList
    ) {
      setPendingFocusFieldId(pendingCreatedField.field.id);
    }
    setPendingCreatedField(null);
  }, [pendingCreatedField, moduleId]);

  useEffect(() => {
    if (!pendingFocusFieldId) return;
    const trigger = document.querySelector<HTMLElement>(
      `[data-calculated-field-trigger="${CSS.escape(pendingFocusFieldId)}"]`,
    );
    if (!trigger) return;
    setPendingFocusFieldId(null);
    if (trigger.getClientRects().length > 0) {
      trigger.focus();
    }
  }, [pendingFocusFieldId, tableFields, otherViewActive]);

  const resolveCalculatedTrigger = (trigger: HTMLElement | null) =>
    trigger ??
    (typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);

  const openAddCalculated = (trigger: HTMLElement | null) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    calculatedEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setCalculatedEditor({ moduleId, moduleName, mode: "create" });
  };

  const openEditCalculated = (
    field: CalculatedFieldEditorField,
    trigger: HTMLElement | null,
  ) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    calculatedEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setCalculatedEditor({
      moduleId,
      moduleName,
      mode: "edit",
      existingField: field,
    });
  };

  const openDeleteCalculated = (
    field: CalculatedFieldDeleteTarget,
    trigger: HTMLElement | null,
    kind: "calculated" | "link" = "calculated",
  ) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    calculatedDeleteOpenerRef.current = resolveCalculatedTrigger(trigger);
    setCalculatedDelete({ kind, moduleId, moduleName, field });
  };

  const openAddLink = (trigger: HTMLElement | null) => {
    if (!canManageCalculated || !moduleId || !moduleName || !departmentId)
      return;
    linkEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setLinkEditor({ moduleId, moduleName, departmentId });
  };

  const handleLinkSaved = async (created: DepartmentLinkField) => {
    await Promise.all([
      ...moduleFieldKeys(created.moduleId).map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
      queryClient.invalidateQueries({
        queryKey: openViewKeys.relationshipFieldsAll(),
      }),
    ]);
    announce(`${created.name} connection added.`);
  };

  const openAddGuard = (trigger: HTMLElement | null) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    guardEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setGuardEditor({ moduleId, moduleName, mode: "create" });
  };

  const openEditGuard = (guard: ModuleGuard, trigger: HTMLElement | null) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    guardEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setGuardEditor({
      moduleId,
      moduleName,
      mode: "edit",
      existingGuard: guard,
    });
  };

  const openDeleteGuard = (guard: ModuleGuard, trigger: HTMLElement | null) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    guardDeleteOpenerRef.current = resolveCalculatedTrigger(trigger);
    setGuardDelete({ moduleId, moduleName, guard });
  };

  const handleGuardSaved = async (
    saved: ModuleGuard,
    mode: "create" | "edit",
  ) => {
    await queryClient.invalidateQueries({
      queryKey: openViewKeys.moduleGuards(saved.moduleId),
    });
    announce(
      mode === "create" ? `${saved.name} created.` : `${saved.name} saved.`,
    );
  };

  const openAddRule = (trigger: HTMLElement | null) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    ruleEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setRuleEditor({ moduleId, moduleName, mode: "create" });
  };

  const openEditRule = (
    rule: ModuleAutomation,
    trigger: HTMLElement | null,
  ) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    ruleEditorOpenerRef.current = resolveCalculatedTrigger(trigger);
    setRuleEditor({
      moduleId,
      moduleName,
      mode: "edit",
      existingRule: rule,
    });
  };

  const openDeleteRule = (
    rule: ModuleAutomation,
    trigger: HTMLElement | null,
  ) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    ruleDeleteOpenerRef.current = resolveCalculatedTrigger(trigger);
    setRuleDelete({ moduleId, moduleName, rule });
  };

  const openRuleRuns = (
    rule: ModuleAutomation,
    trigger: HTMLElement | null,
  ) => {
    if (!canManageCalculated || !moduleId || !moduleName) return;
    ruleRunsOpenerRef.current = resolveCalculatedTrigger(trigger);
    setRuleRuns({ moduleId, moduleName, rule });
  };

  const handleRuleSaved = async (
    saved: ModuleAutomation,
    mode: "create" | "edit",
  ) => {
    await invalidateAutomationRuleQueries(queryClient, {
      moduleId: saved.moduleId,
      departmentId: departmentId ?? undefined,
      automationId: saved.id,
    });
    announce(
      mode === "create" ? `${saved.name} created.` : `${saved.name} saved.`,
    );
  };

  const handleToggleRuleEnabled = async (
    rule: ModuleAutomation,
    nextEnabled: boolean,
  ) => {
    if (!canManageCalculated || togglingRuleIds.has(rule.id)) return;
    setTogglingRuleIds((current) => {
      const next = new Set(current);
      next.add(rule.id);
      return next;
    });
    setRuleToggleErrors((current) => {
      if (!(rule.id in current)) return current;
      const next = { ...current };
      delete next[rule.id];
      return next;
    });
    try {
      const updated = await updateModuleAutomation({
        automationId: rule.id,
        updatedAt: rule.updatedAt,
        enabled: nextEnabled,
      });
      await invalidateAutomationRuleQueries(queryClient, {
        moduleId: updated.moduleId,
        departmentId: departmentId ?? undefined,
        automationId: updated.id,
      });
      announce(
        updated.enabled
          ? `${updated.name} turned on.`
          : `${updated.name} turned off.`,
      );
    } catch (error) {
      const refusal = getModuleAutomationRefusal(error);
      let message = apiErrorMessage(
        error,
        `${rule.name} could not be updated. Try again.`,
      );
      if (refusal?.kind === "stale_automation") {
        void rulesQuery.refetch();
        message = "Someone changed this workflow. Reloaded the latest state.";
      } else if (refusal?.kind === "approval_required") {
        void rulesQuery.refetch();
        message =
          "This workflow needs another department's approval before it can turn on.";
      } else if (refusal) {
        message = refusal.message;
      }
      // A refusal says what to do; only a failure carries its error code.
      const reference = refusal ? undefined : apiErrorReference(error);
      setRuleToggleErrors((current) => ({
        ...current,
        [rule.id]: { message, reference },
      }));
    } finally {
      setTogglingRuleIds((current) => {
        const next = new Set(current);
        next.delete(rule.id);
        return next;
      });
    }
  };

  const handleCalculatedSaved = async (
    saved: CalculatedField,
    mode: "create" | "edit",
  ) => {
    const targetModuleId = saved.moduleId;
    await Promise.all(
      moduleFieldKeys(targetModuleId).map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
    if (mode === "create") {
      setPendingCreatedField({
        moduleId: targetModuleId,
        field: saved,
        phase: "append-column",
        focusHeader: !otherViewActive,
      });
    } else {
      void activeListRef.current.refresh({ own: true });
      setRecordChanges((value) => value + 1);
    }
  };
  // The dialog keeps its module and name, so a refused read that hides the
  // catalog does not close it or drop the draft.
  const [reportDialog, setReportDialog] = useState<{
    moduleId: string;
    moduleName: string;
    target: ReportDialogTarget;
  } | null>(null);
  const routeReports = useCallback(
    (route: ReportsRoute, replace = false) => {
      const targetModule = route.module ?? moduleId;
      const sameModule = targetModule === moduleId;
      const target = serializeOpenViewUrl({
        section: "views",
        module: targetModule,
        view: sameModule ? selectedViewId || undefined : undefined,
        changes: sameModule ? (temporaryChanges ?? undefined) : undefined,
        tab: "reports",
        report: route.report,
        copy: route.report ? route.copy : undefined,
      });
      startNavigation(() => {
        if (replace) router.replace(target as Route, { scroll: false });
        else router.push(target as Route, { scroll: false });
      });
    },
    [moduleId, router, selectedViewId, temporaryChanges],
  );
  // The view the person is looking at, as a snapshot: the report dialog
  // builds its draft from the snapshot, so it never shares the page's draft
  // objects (and the compiler keeps this page's memoization).
  // The view the person is looking at, for "Make a report from this view"
  // (DC7). Children turn it into the dialog's target, so the page never
  // hands its own draft objects to a report draft.
  const reportGroup = generalGroupedView ? groupByField : undefined;
  const reportView: ReportViewSource = {
    name: activeSaved?.name ?? "",
    columns: tableFields.length
      ? tableFields.map((field) => ({
          fieldId: field.id,
          // The server compares the effective type, never "calculated" (D6).
          expectedType: openViewEffectiveFieldType(field),
        }))
      : draft.definition.columns,
    filters: normalizedDraftDefinition.filters,
    logic: normalizedDraftDefinition.logic,
    sort: normalizedDraftDefinition.sort,
    groupBy: reportGroup
      ? {
          fieldId: reportGroup.id,
          expectedType: openViewEffectiveFieldType(reportGroup),
        }
      : null,
  };
  const openReportDialog = (target: ReportDialogTarget) => {
    if (moduleId && moduleName)
      setReportDialog({ moduleId, moduleName, target });
  };
  const onReportSaved = (saved: OpenViewReport, created: boolean) => {
    // The list shows the saved revision at once; the read confirms it.
    queryClient.setQueryData(
      moduleReportListOptions(saved.moduleId, "exclude").queryKey,
      (page) =>
        page
          ? {
              ...page,
              items: created
                ? [saved, ...page.items]
                : page.items.map((item) =>
                    item.id === saved.id ? saved : item,
                  ),
              // A capped total is a lower bound: it stays (U8).
              pagination:
                created && !page.pagination.totalIsCapped
                  ? { ...page.pagination, total: page.pagination.total + 1 }
                  : page.pagination,
            }
          : page,
    );
    void queryClient.invalidateQueries({ queryKey: reportKeys.lists });
    setReportDialog(null);
    reportDone(created ? "Report created." : "Report saved.");
    routeReports({ module: saved.moduleId, report: saved.id }, !created);
  };

  const recoverLink = () => {
    if (!moduleId) return;
    setRoute({ module: moduleId, view: undefined, record: undefined }, true);
  };

  if (!catalogError && catalog?.length === 0) {
    // OD13: one state for a person with no readable module. Only an
    // administrator can publish one, so only they are offered the Sandbox.
    const administrator = identity.data?.role === "admin";
    return (
      <div className="openview-ui slim-ui flex min-w-0 flex-col">
        <PageHeader title="Records" />
        <Empty>
          <EmptyHeader>
            <EmptyTitle role="heading" aria-level={2}>
              {administrator
                ? "Nothing published yet"
                : "No records to show yet"}
            </EmptyTitle>
            <EmptyDescription>
              {administrator
                ? "Records appear here once a module is published in the Sandbox."
                : "An administrator can give access in Access › Groups."}
            </EmptyDescription>
          </EmptyHeader>
          {administrator ? (
            <EmptyContent>
              <Button asChild>
                <GuardedWorkspaceLink href={"/sandbox" as Route}>
                  Open Sandbox
                </GuardedWorkspaceLink>
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }

  // The open record's own authorized lookup. It is separate from the list so
  // a link to a record outside the loaded rows still opens, while the list
  // stays mounted with its scroll and loaded rows.
  const linkedRecordRow =
    isUuid(requestedRecord) &&
    recordLookupQuery.data &&
    !recordLookupQuery.error &&
    !listRefused
      ? (recordLookupQuery.data.items.find(
          (row) => row.id === requestedRecord,
        ) ?? null)
      : null;
  // A write's response shows in the open sheet too, until the reread lands
  // (D6); the authorized row must exist first, and only a newer answer wins.
  const linkedSavedRow =
    linkedRecordRow && listRowUpdates?.key === listActionsKey
      ? listRowUpdates.rows.get(linkedRecordRow.id)
      : undefined;
  const linkedRecord =
    linkedRecordRow && linkedSavedRow
      ? Date.parse(linkedSavedRow.updatedAt) >=
        Date.parse(linkedRecordRow.updatedAt)
        ? linkedSavedRow
        : linkedRecordRow
      : linkedRecordRow;
  const linkedRecordLoading = Boolean(
    isUuid(requestedRecord) &&
    (recordLookupQuery.isPending || recordLookupQuery.isFetching) &&
    !linkedRecordRow,
  );
  const linkedRecordErrorMessage = recordLookupQuery.error
    ? apiErrorMessage(recordLookupQuery.error, "Records could not be loaded.")
    : "";
  const linkedRecordErrorReference = recordLookupQuery.error
    ? apiErrorReference(recordLookupQuery.error)
    : undefined;
  const copyRecordLinkItem = (
    <DropdownMenuItem onClick={() => void copyInspectedRecordLink()}>
      Copy link
    </DropdownMenuItem>
  );
  // While a record is open the list stays mounted behind the sheet; the count
  // still waits for a loaded first page.
  const recordTotal =
    activeList.total !== null &&
    !generalGroupedView &&
    !isUuid(requestedRecord) &&
    !(recordFirstPageQuery.isPending && pageRows.length === 0) &&
    !listRefused
      ? activeList.total
      : null;
  // Refreshes report here, in the meta line, so the page never shifts.
  const status = metadataLoadingMore
    ? "Loading more fields and views…"
    : pendingAction ||
      (moduleLoading
        ? "Refreshing views and fields…"
        : rowPageLoading
          ? "Refreshing records…"
          : "");
  const meta = [
    departmentName,
    reportsTab
      ? reportCount === null
        ? null
        : reportCount === 0
          ? "no reports yet"
          : listCountText(reportCount, reportCountCapped, "report", "reports")
      : sheetsTab
        ? sheetCount === null
          ? null
          : sheetCount === 0
            ? "no sheets yet"
            : `${sheetCount} ${sheetCount === 1 ? "sheet" : "sheets"}`
        : automationsActive
          ? automationsCount === null
            ? null
            : automationsSummaryText({
                calculatedCount: calculatedFields.length,
                linkCount: moduleOutgoingLinks.length,
                guardCount: visibleGuardsCount,
                ruleCount: visibleRulesCount,
              })
          : recordTotal === null
            ? null
            : `${recordTotal} ${recordTotal === 1 ? "record" : "records"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const savePending =
    Boolean(pendingAction) || unsafeFilters || Boolean(saveConflict);
  // OD5: one primary. With unsaved changes a manager saves the view;
  // otherwise a writer adds a record.
  const saving = dirty && canManageViews;
  // A blocked save says why (the Four Moments Rule), a running action
  // included (TASK-0061 rule 6); Save view's own update shows as busy.
  const updatingView = canEditSaved && pendingAction === UPDATING_VIEW;
  const saveBlockedReason = pendingAction
    ? updatingView
      ? null
      : WAIT_FOR_ACTION
    : saveConflict
      ? "Resolve the conflict in the save dialog first."
      : unsafeFilters
        ? "Complete or remove the unfinished filter first."
        : null;
  const openExport = () => {
    if (!canExport || !moduleId) return;
    setExportContext({
      key: exportContextKey,
      moduleId,
      viewId: activeSaved?.id ?? null,
      definition: appliedDraftDefinition,
      fields: tableFields,
    });
  };
  const headerActions = moduleId ? (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <label
          htmlFor="openview-saved-view"
          className="text-muted-foreground shrink-0 text-sm max-md:sr-only"
        >
          View
        </label>
        <Select
          id="openview-saved-view"
          aria-label="Saved view"
          className="w-36 min-w-0 sm:w-48"
          value={activeSaved?.id ?? ""}
          disabled={!currentWorkspace || Boolean(pendingAction)}
          onValueChange={selectSavedView}
        >
          <option value="">All records</option>
          {moduleViews
            .filter((view) => !view.isDeleted)
            .map((view) => (
              <option key={view.id} value={view.id}>
                {view.name}
                {view.id === defaultViewId ? " · default" : ""}
              </option>
            ))}
        </Select>
      </div>
      {/* Below 768px Export moves into the view menu, so the header keeps
          the view, the menu and the primary on one line. */}
      <Button
        ref={exportButtonRef}
        type="button"
        variant="outline"
        className="max-md:hidden"
        disabled={!canExport}
        onClick={openExport}
      >
        <Download aria-hidden="true" />
        Export
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="More view actions"
            />
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="slim-ui min-w-56">
          <DropdownMenuGroup>
            <DropdownMenuItem
              className="md:hidden"
              disabled={!canExport}
              onClick={openExport}
            >
              Export…
            </DropdownMenuItem>
            <DropdownMenuItem
              className="md:hidden"
              disabled={Boolean(pendingAction)}
              onClick={() => setViewPanel({ kind: "columns", open: true })}
            >
              Columns…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void copyViewLink()}>
              Copy link
            </DropdownMenuItem>
            {dirty ? (
              <DropdownMenuItem
                disabled={Boolean(pendingAction) || Boolean(saveConflict)}
                onClick={resetChanges}
              >
                Reset changes
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              disabled={!currentWorkspace || Boolean(pendingAction)}
              onClick={() => setArchivedOpen(true)}
            >
              Archived views
              {archivedViews.length ? ` (${archivedViews.length})` : ""}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {canManageViews ? (
            <>
              {hasReports ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <MakeReportFromViewItem
                      view={reportView}
                      disabled={!currentWorkspace || incompleteFilters}
                      onOpen={openReportDialog}
                    />
                  </DropdownMenuGroup>
                </>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                {saving ? null : (
                  <DropdownMenuItem
                    disabled={savePending}
                    onClick={() => openSaveDialog(true)}
                  >
                    Save as new view…
                  </DropdownMenuItem>
                )}
                {saveTarget ? (
                  <DropdownMenuItem
                    disabled={
                      Boolean(pendingAction) || dirty || Boolean(saveConflict)
                    }
                    onClick={() => openSaveDialog()}
                  >
                    Rename view…
                  </DropdownMenuItem>
                ) : null}
                {activeSaved ? (
                  <DropdownMenuItem
                    disabled={savePending || incompleteFilters}
                    onClick={() => void duplicateActiveView()}
                  >
                    Duplicate view
                  </DropdownMenuItem>
                ) : null}
                {canEditSaved ? (
                  <DropdownMenuItem
                    disabled={Boolean(pendingAction)}
                    onClick={() => {
                      if (currentDefault && !routedView)
                        confirmDraftDiscard(() => void setDefault());
                      else void setDefault();
                    }}
                  >
                    {currentDefault
                      ? "Clear default view"
                      : "Make default view"}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuGroup>
            </>
          ) : null}
          {canEditSaved ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  disabled={Boolean(pendingAction)}
                  onClick={() => setArchiveOpen(true)}
                >
                  Archive view
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {canWriteRecords ? (
        <DisabledReason
          stable
          reason={
            pendingAction
              ? WAIT_FOR_ACTION
              : currentWorkspace?.fieldsHasMore
                ? "Load all fields before creating a record."
                : metadataLoadingMore
                  ? "Wait for all fields to load."
                  : null
          }
        >
          <Button
            type="button"
            variant={saving ? "outline" : "default"}
            disabled={
              Boolean(currentWorkspace?.fieldsHasMore) || metadataLoadingMore
            }
            onClick={() => {
              createdRecord.end();
              endListChange();
              setCreateRecordOpen(true);
            }}
          >
            <Plus aria-hidden="true" />
            New record
          </Button>
        </DisabledReason>
      ) : null}
      {saving && canEditSaved ? (
        <DisabledReason reason={saveBlockedReason}>
          <Button
            type="button"
            variant="outline"
            disabled={savePending}
            onClick={() => openSaveDialog(true)}
          >
            Save as new view
          </Button>
        </DisabledReason>
      ) : null}
      {saving ? (
        <DisabledReason stable reason={saveBlockedReason}>
          <Button
            type="button"
            disabled={unsafeFilters || Boolean(saveConflict)}
            pending={updatingView}
            pendingLabel="Saving…"
            onClick={canEditSaved ? saveChanges : () => openSaveDialog(true)}
          >
            Save view
          </Button>
        </DisabledReason>
      ) : null}
    </>
  ) : null;
  const pageHref = (tab: "records" | "reports" | "sheets" | "automations") =>
    serializeOpenViewUrl({
      section: "views",
      module: moduleId,
      view: selectedViewId || undefined,
      changes: temporaryChanges ?? undefined,
      tab,
    });
  const pageSwitch =
    moduleId && moduleName ? (
      <ModulePageSwitch
        moduleName={moduleName}
        view={
          reportsTab
            ? "reports"
            : sheetsActive
              ? "sheets"
              : automationsActive
                ? "automations"
                : "records"
        }
        recordsHref={pageHref("records")}
        reportsHref={pageHref("reports")}
        sheetsHref={pageHref("sheets")}
        automationsHref={
          canManageCalculated ? pageHref("automations") : undefined
        }
      />
    ) : null;
  // The module header's tabs, meta line and actions wait on the catalog
  // and the module: their skeletons hold the title block's height meanwhile.
  const headerPends =
    ((catalogLoading && !catalog) || (moduleLoading && !currentWorkspace)) &&
    !catalogError &&
    !moduleError;
  // Item 6: its status holds the meta text's place while it is active, even
  // while a page status ("Refreshing records…") shows over it for a moment.
  const createdStatusActive =
    Boolean(createdRecord.status) && !otherViewActive && !listNotice;
  // G7 (PR4 screen review): a list change's status takes the meta text's
  // place too, on one line; its words shrink first.
  const listStatusActive = Boolean(listNotice) && !otherViewActive;
  // At every width the status lies over the meta text in the right side of the
  // tab row, so the tabs and toolbar stay still and actions stay reachable.
  const statusOverMeta = createdStatusActive || listStatusActive;
  const overMetaClassName = "invisible";
  // Its "Open record" shows with its words, not over a page status.
  const createdOpenShown =
    createdRecord.openable && !otherViewActive && !status;
  const isAdmin =
    identity.data?.role === "admin" && identity.data.id === verifiedUserId;
  return (
    <div className="openview-ui slim-ui flex min-h-0 min-w-0 flex-col xl:flex-1">
      <div
        className={cn(
          "mb-3 grid min-w-0 shrink-0 gap-x-4 gap-y-3 sm:items-start",
          // A name keeps its longest word clear of the actions; the loading
          // bar is wider than most names and may shrink.
          moduleName
            ? "sm:grid-cols-[minmax(min-content,1fr)_auto]"
            : "sm:grid-cols-[minmax(0,1fr)_auto]",
        )}
      >
        <div className="order-1 min-w-0 sm:col-start-1 sm:row-start-1">
          <PageHeader
            title={moduleName ?? "Records"}
            titleLoading={!moduleName && headerPends}
            // Keeps the title row at button height from 640px to 1279px so
            // the tabs under it never shift when Records actions appear.
            className="mb-0 sm:min-h-11 xl:min-h-0"
          />
        </div>
        {otherViewActive || !headerActions ? null : (
          <div className="order-3 flex shrink-0 flex-wrap items-center gap-2 sm:order-2 sm:col-start-2 sm:row-start-1 sm:justify-end">
            {headerActions}
          </div>
        )}
        {/* Zero width with a full minimum: the tabs never widen the title's
            column, which would push the actions onto a second line. */}
        <div className="order-2 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 sm:order-3 sm:col-span-2 sm:row-start-2 sm:w-0 sm:min-w-full xl:flex-nowrap">
          {pageSwitch ??
            (headerPends ? (
              <ModulePageSwitchSkeleton
                showAutomations={Boolean(canManageCalculated)}
              />
            ) : null)}
          <p className="text-muted-foreground relative ml-auto flex min-h-6 min-w-0 flex-1 items-center justify-end gap-x-2 text-sm leading-6 max-sm:ml-0 max-sm:w-full max-sm:basis-full max-sm:justify-start">
            {/* DR-6.1: an item 6 or list status takes the meta text's place
              within its own space on the tab row (under the tabs on phones).
              The meta and badge keep their boxes, invisible and out of the
              accessibility tree, so the line, tabs, and toolbar never move. */}
            {meta ? (
              <span
                className={cn(
                  "min-w-0 truncate",
                  statusOverMeta && overMetaClassName,
                )}
              >
                {meta}
              </span>
            ) : headerPends ? (
              <span aria-hidden="true" className="flex items-center">
                <Skeleton className="h-5 w-56 max-w-full" />
              </span>
            ) : null}
            {/* DR-1.2: only a view manager can save, so only they see it.
              It yields with the meta text while an item 6 status shows;
              Save view still shows the change. */}
            {dirty && canManageViews && !otherViewActive ? (
              <Badge
                variant="outline"
                className={cn("shrink-0", statusOverMeta && overMetaClassName)}
              >
                Unsaved changes
              </Badge>
            ) : null}
            {/* One status region for every page status (DA14 and item 6),
              never remounted: at rest it sits in the line; while an item 6
              or list status shows, its wrapper lies over the meta text. */}
            <span
              className={
                statusOverMeta
                  ? "absolute inset-y-0 right-0 z-10 flex max-w-full min-w-0 items-center justify-end gap-x-2 whitespace-nowrap max-sm:right-auto max-sm:left-0 max-sm:justify-start"
                  : "contents"
              }
            >
              <span role="status" className="min-w-0 truncate">
                {otherViewActive ? (
                  ""
                ) : status ? (
                  status
                ) : listNotice ? (
                  <ListChangeWords notice={listNotice} />
                ) : (
                  createdRecord.status
                )}
              </span>
              {listNotice && !otherViewActive && !status ? (
                // R4-5: with a record sheet open, its header holds the
                // only Undo; opening a record from the list ends this one
                // (G8), and an address-opened sheet hides it.
                sheetRecordId ? null : (
                  <ListChangeActions
                    notice={listNotice}
                    undoDisabled={Boolean(listBusy)}
                    onUndo={undoListChange}
                    onOpenRecord={(recordId) =>
                      openRecordFromResults(recordId, undefined, false)
                    }
                  />
                )
              ) : createdOpenShown ? (
                <Button
                  type="button"
                  variant="ghost"
                  // Sized to the line (h-auto leaves the slim 32px rule;
                  // min-h-0! the phone 44px floor); the hit area still
                  // reaches 44px, and 32px from 1280px.
                  className="text-action-text relative h-auto min-h-0! shrink-0 px-2 py-0 leading-6 whitespace-nowrap underline-offset-4 after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-[''] hover:bg-transparent hover:underline xl:after:-inset-y-1"
                  // Opens the record without clearing the status
                  // (fromList false): DR-6.1 clears it only when a record is
                  // opened from the list.
                  onClick={() =>
                    createdRecord.id &&
                    openRecordFromResults(createdRecord.id, undefined, false)
                  }
                >
                  Open record
                </Button>
              ) : null}
            </span>
            {/* Holds the status's empty place in the line while its wrapper
              is lifted, so the line keeps its rest height. */}
            {statusOverMeta ? <span aria-hidden="true" /> : null}
          </p>
        </div>
      </div>
      {reportsActive && moduleId && moduleName && !hasReports ? (
        <EditionPreview feature="reports" />
      ) : reportsActive &&
        moduleId &&
        moduleName &&
        !reportsReady ? null : reportsActive && moduleId && moduleName ? (
        <ModuleReports
          key={moduleId}
          moduleId={moduleId}
          moduleName={moduleName}
          fields={fields}
          canManage={canManageViews}
          copyBlockedReason={
            identity.data?.role === "guest"
              ? "Guests cannot make copies."
              : null
          }
          isAdmin={isAdmin}
          reportId={isUuid(requestedReport) ? requestedReport : undefined}
          copyId={isUuid(requestedCopy) ? requestedCopy : undefined}
          region={displayRegion}
          onRoute={routeReports}
          view={reportView}
          onOpenDialog={openReportDialog}
        />
      ) : null}
      {sheetsActive && moduleId && moduleName ? (
        <ModuleSheets
          key={moduleId}
          anchor={{ kind: "module", moduleId, moduleName }}
          canCreate={identity.data ? identity.data.role !== "guest" : false}
        />
      ) : null}
      {automationsActive && moduleId && moduleName ? (
        <ModuleAutomations
          key={moduleId}
          moduleName={moduleName}
          calculatedFields={calculatedFields}
          allFields={allModuleFields}
          linkContext={automationsLinkContext}
          loading={allFieldsQuery.isPending}
          error={allFieldsQuery.isError ? allFieldsQuery.error : null}
          onRetry={() => void allFieldsQuery.refetch()}
          onAdd={() => openAddCalculated(null)}
          onEdit={(field) => openEditCalculated(field, null)}
          onDelete={(field) => openDeleteCalculated(field, null, "calculated")}
          links={moduleOutgoingLinks}
          moduleNamesById={moduleNamesById}
          linksLoading={linksQuery.isPending}
          linksError={linksQuery.isError ? linksQuery.error : null}
          onRetryLinks={() => void linksQuery.refetch()}
          onAddLink={() => openAddLink(null)}
          onDeleteLink={(link) =>
            openDeleteCalculated({ id: link.id, name: link.name }, null, "link")
          }
          showGuards
          guards={moduleGuards}
          guardsLoading={guardsQuery.isPending}
          guardsError={guardsQuery.isError ? guardsQuery.error : null}
          guardsEditionRequired={guardsEditionRequired}
          onRetryGuards={() => void guardsQuery.refetch()}
          onAddGuard={() => openAddGuard(null)}
          onEditGuard={(guard) => openEditGuard(guard, null)}
          onDeleteGuard={(guard) => openDeleteGuard(guard, null)}
          showRules
          rules={moduleRules}
          rulesLoading={rulesQuery.isPending}
          rulesError={rulesQuery.isError ? rulesQuery.error : null}
          rulesEditionRequired={rulesEditionRequired}
          rulesTargets={ruleTargetsQuery.data}
          rulesLinks={allLinks}
          rulesLinkedFieldsByModule={linkedFieldsByModule}
          togglingRuleIds={togglingRuleIds}
          ruleToggleErrors={ruleToggleErrors}
          region={displayRegion}
          onRetryRules={() => void rulesQuery.refetch()}
          onAddRule={openAddRule}
          onEditRule={openEditRule}
          onDeleteRule={openDeleteRule}
          onToggleRuleEnabled={(rule, nextEnabled) =>
            void handleToggleRuleEnabled(rule, nextEnabled)
          }
          onViewRuleRuns={openRuleRuns}
        />
      ) : null}
      {calculatedEditor &&
      canManageCalculated &&
      calculatedEditor.moduleId === moduleId ? (
        <CalculatedFieldEditor
          moduleId={calculatedEditor.moduleId}
          moduleName={calculatedEditor.moduleName}
          departmentId={departmentId ?? undefined}
          fields={allModuleFields}
          links={allLinks}
          modules={catalog ?? []}
          linkedFieldsByModule={linkedFieldsByModule}
          rows={listRows}
          primaryFieldId={draft.presentation.primaryFieldId}
          region={displayRegion}
          mode={calculatedEditor.mode}
          existingField={calculatedEditor.existingField}
          initialCreateDraft={calculatedEditor.initialCreateDraft}
          fieldsLoading={allFieldsQuery.isPending}
          fieldsError={allFieldsQuery.isError && !allFieldsQuery.data}
          onRetryFields={() => void allFieldsQuery.refetch()}
          onSaved={(saved) =>
            void handleCalculatedSaved(saved, calculatedEditor.mode)
          }
          onClose={() => setCalculatedEditor(null)}
          onReloadField={async () => {
            await Promise.all(
              moduleFieldKeys(calculatedEditor.moduleId).map((queryKey) =>
                queryClient.invalidateQueries({ queryKey }),
              ),
            );
          }}
          returnFocus={calculatedEditorOpenerRef}
        />
      ) : null}
      {linkEditor && canManageCalculated && linkEditor.moduleId === moduleId ? (
        <CalculatedLinkEditor
          moduleId={linkEditor.moduleId}
          moduleName={linkEditor.moduleName}
          departmentName={departmentName}
          targetModules={
            departmentModulesQuery.data ??
            (catalog ?? [])
              .filter((item) => item.departmentId === linkEditor.departmentId)
              .map((item) => ({
                id: item.id,
                departmentId: item.departmentId,
                name: item.name,
              }))
          }
          modulesLoading={departmentModulesQuery.isPending}
          modulesError={
            departmentModulesQuery.isError && !departmentModulesQuery.data
          }
          onRetryModules={() => void departmentModulesQuery.refetch()}
          onSaved={(created) => void handleLinkSaved(created)}
          canAddTotal={(targetId) => {
            const targetMod = (
              departmentModulesQuery.data ??
              catalog ??
              []
            ).find((item) => item.id === targetId);
            const targetDeptId =
              targetMod?.departmentId ?? linkEditor.departmentId;
            return canManageOpenView(identity.data, targetDeptId);
          }}
          onAddTotal={(created) => {
            if (!created.targetModuleId) return;
            const targetId = created.targetModuleId;
            setPendingCalculatedDraft({
              sourceModuleId: created.moduleId,
              moduleId: targetId,
              name: `Total of ${linkEditor.moduleName}`,
              draft: createPostLinkTotalDraft(created.id, allModuleFields),
            });
            startNavigation(() =>
              router.push(
                serializeOpenViewUrl({
                  section: "views",
                  module: targetId,
                  tab: "automations",
                }) as Route,
                { scroll: false },
              ),
            );
          }}
          onClose={() => setLinkEditor(null)}
          returnFocus={linkEditorOpenerRef}
        />
      ) : null}
      <CalculatedFieldDeleteDialog
        kind={calculatedDelete?.kind ?? "calculated"}
        field={
          canManageCalculated &&
          calculatedDelete &&
          calculatedDelete.moduleId === moduleId
            ? calculatedDelete.field
            : null
        }
        moduleName={calculatedDelete?.moduleName ?? moduleName ?? ""}
        onClose={() => setCalculatedDelete(null)}
        onDeleted={async (_field, statusMessage) => {
          const targetModuleId = calculatedDelete?.moduleId ?? moduleId;
          setCalculatedDelete(null);
          if (targetModuleId) {
            await Promise.all(
              moduleFieldKeys(targetModuleId).map((queryKey) =>
                queryClient.invalidateQueries({ queryKey }),
              ),
            );
          }
          void activeListRef.current.refresh({ own: true });
          setRecordChanges((value) => value + 1);
          announce(statusMessage);
        }}
        onEditDependent={(dependent) => {
          if (!moduleId || !moduleName) return;
          const target =
            allModuleFields.find(
              (candidate) => candidate.id === dependent.id,
            ) ?? fields.find((candidate) => candidate.id === dependent.id);
          setCalculatedDelete(null);
          if (!target) {
            for (const [modId, modFields] of Object.entries(
              linkedFieldsByModule,
            )) {
              const crossModuleField = modFields.find(
                (candidate) => candidate.id === dependent.id,
              );
              if (crossModuleField) {
                startNavigation(() =>
                  router.push(
                    serializeOpenViewUrl({
                      section: "views",
                      module: modId,
                      tab: "automations",
                    }) as Route,
                    { scroll: false },
                  ),
                );
                return;
              }
            }
          }
          calculatedEditorOpenerRef.current = calculatedDeleteOpenerRef.current;
          setCalculatedEditor({
            moduleId,
            moduleName,
            mode: "edit",
            existingField: target ?? {
              id: dependent.id,
              moduleId,
              name: dependent.name,
              type: "calculated",
              required: false,
              position: 0,
              config: {},
            },
          });
        }}
        returnFocus={calculatedDeleteOpenerRef}
      />
      {guardEditor &&
      canManageCalculated &&
      guardEditor.moduleId === moduleId ? (
        <GuardEditor
          moduleId={guardEditor.moduleId}
          moduleName={guardEditor.moduleName}
          allFields={allModuleFields}
          mode={guardEditor.mode}
          existingGuard={guardEditor.existingGuard}
          existingGuards={moduleGuards}
          targets={ruleTargetsQuery.data}
          targetsLoading={ruleTargetsQuery.isPending}
          targetsError={ruleTargetsQuery.isError && !ruleTargetsQuery.data}
          onRetryTargets={() => void ruleTargetsQuery.refetch()}
          onSaved={(saved) => void handleGuardSaved(saved, guardEditor.mode)}
          onClose={() => setGuardEditor(null)}
          onReloadGuard={async () => {
            const targetId = guardEditor.existingGuard?.id;
            const targetModuleId = guardEditor.moduleId;
            await queryClient.invalidateQueries({
              queryKey: openViewKeys.moduleGuards(targetModuleId),
            });
            const result = await guardsQuery.refetch();
            return targetId
              ? result.data?.find((item) => item.id === targetId)
              : undefined;
          }}
          returnFocus={guardEditorOpenerRef}
        />
      ) : null}
      <GuardDeleteDialog
        guard={
          canManageCalculated &&
          guardDelete &&
          guardDelete.moduleId === moduleId
            ? guardDelete.guard
            : null
        }
        moduleName={guardDelete?.moduleName ?? moduleName ?? ""}
        onClose={() => setGuardDelete(null)}
        onDeleted={async (_guard, statusMessage) => {
          const targetModuleId = guardDelete?.moduleId ?? moduleId;
          setGuardDelete(null);
          if (targetModuleId) {
            await queryClient.invalidateQueries({
              queryKey: openViewKeys.moduleGuards(targetModuleId),
            });
          }
          announce(statusMessage);
        }}
        returnFocus={guardDeleteOpenerRef}
      />
      {ruleEditor && canManageCalculated && ruleEditor.moduleId === moduleId ? (
        <RuleEditor
          moduleId={ruleEditor.moduleId}
          moduleName={ruleEditor.moduleName}
          departmentId={departmentId ?? undefined}
          allFields={allModuleFields}
          links={allLinks}
          modules={catalog ?? []}
          linkedFieldsByModule={linkedFieldsByModule}
          primaryFieldId={draft.presentation.primaryFieldId}
          region={displayRegion}
          mode={ruleEditor.mode}
          existingRule={ruleEditor.existingRule}
          targets={ruleTargetsQuery.data}
          targetsLoading={ruleTargetsQuery.isPending}
          targetsError={ruleTargetsQuery.isError && !ruleTargetsQuery.data}
          onRetryTargets={() => void ruleTargetsQuery.refetch()}
          onSaved={(saved, savedMode) => void handleRuleSaved(saved, savedMode)}
          onClose={() => setRuleEditor(null)}
          onReloadRule={async () => {
            const targetId = ruleEditor.existingRule?.id;
            if (!targetId) return;
            const fresh = await getModuleAutomation(targetId);
            await invalidateAutomationRuleQueries(queryClient, {
              moduleId: fresh.moduleId,
              departmentId: departmentId ?? undefined,
              automationId: fresh.id,
            });
            return fresh;
          }}
          returnFocus={ruleEditorOpenerRef}
        />
      ) : null}
      <RuleDeleteDialog
        rule={
          canManageCalculated && ruleDelete && ruleDelete.moduleId === moduleId
            ? ruleDelete.rule
            : null
        }
        moduleName={ruleDelete?.moduleName ?? moduleName ?? ""}
        onClose={() => setRuleDelete(null)}
        onDeleted={async (_rule, statusMessage) => {
          const targetModuleId = ruleDelete?.moduleId ?? moduleId;
          setRuleDelete(null);
          if (targetModuleId) {
            await invalidateAutomationRuleQueries(queryClient, {
              moduleId: targetModuleId,
              departmentId: departmentId ?? undefined,
            });
          }
          announce(statusMessage);
        }}
        returnFocus={ruleDeleteOpenerRef}
      />
      {ruleRuns && canManageCalculated && ruleRuns.moduleId === moduleId ? (
        <RuleRunsPanel
          rule={ruleRuns.rule}
          moduleName={ruleRuns.moduleName}
          region={displayRegion}
          onClose={() => setRuleRuns(null)}
          returnFocus={ruleRunsOpenerRef}
        />
      ) : null}
      {reportDialog ? (
        <ReportRecipeEditor
          moduleId={reportDialog.moduleId}
          moduleName={reportDialog.moduleName}
          target={reportDialog.target}
          onClose={() => setReportDialog(null)}
          onSaved={onReportSaved}
        />
      ) : null}
      {/* Records stay mounted under the Reports view, so their drafts and
          leave guard keep working (DC1). */}
      <div className={otherViewActive ? "hidden" : "contents"}>
        <LoadingRegion
          loading={catalogLoading && !catalog}
          label="Loading OpenView catalog…"
          className="access-fill"
          skeleton={<ViewsWorkspaceSkeleton />}
        >
          <div className="access-fill flex min-w-0 flex-col gap-3">
            {workspaceCalendar.isError && (
              <ReadError
                message={
                  workspaceCalendar.data
                    ? "Regional settings could not be refreshed. The last loaded settings are still in use."
                    : "Could not load regional settings. Dates are unavailable."
                }
                reference={apiErrorReference(workspaceCalendar.error)}
                onRetry={() => void workspaceCalendar.refetch()}
              />
            )}
            {currentWorkspace &&
            (currentWorkspace.fieldsHasMore ||
              currentWorkspace.viewsHasMore) ? (
              <Alert
                role="note"
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <span>
                  This module has more fields or saved views than the first page
                  shows.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={Boolean(pendingAction) || metadataLoadingMore}
                  onClick={() => void loadMoreModuleMetadata()}
                >
                  Load more metadata
                </Button>
              </Alert>
            ) : null}

            {catalogError ? (
              <ReadError
                message={
                  <>
                    {catalogError}
                    {catalog?.length
                      ? " Previously loaded catalog data remains available."
                      : ""}
                  </>
                }
                reference={catalogReference}
                onRetry={retryCatalog}
              />
            ) : null}
            {metadataError || fieldMetadataError ? (
              <ReadError
                message={metadataError || fieldMetadataError}
                reference={
                  metadataError
                    ? metadataReference
                    : apiErrorReference(selectedFields.error)
                }
                onRetry={
                  fieldMetadataError ? selectedFields.retry : retryMetadata
                }
              />
            ) : null}
            {moduleError ? (
              <ReadError
                message={
                  <>
                    {moduleError}
                    {currentWorkspace
                      ? " Previously loaded data remains available."
                      : ""}
                  </>
                }
                reference={moduleReference}
                onRetry={refreshModule}
              />
            ) : null}
            {invalidLink ? (
              <Alert
                role="alert"
                variant="warning"
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <span>
                  This OpenView link is unavailable or contains unsupported
                  state. Return to the current workspace to clear it.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={Boolean(pendingAction)}
                  onClick={recoverLink}
                >
                  Return to workspace
                </Button>
              </Alert>
            ) : null}
            {deepLinkLookup?.id === requestedView &&
            deepLinkLookup.status === "loading" ? (
              <Alert role="status">Looking up the linked saved view…</Alert>
            ) : null}
            {notice ? <Alert role="status">{notice}</Alert> : null}
            {actionError ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={actionErrorFailure?.reference}
              >
                {actionError}
              </Alert>
            ) : null}
            <LoadingRegion
              loading={moduleLoading && !currentWorkspace}
              label="Loading fields and saved views…"
              className="access-fill"
              skeleton={<ViewsWorkspaceSkeleton />}
            >
              {moduleError && !currentWorkspace ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>Records unavailable</EmptyTitle>
                    <EmptyDescription>{moduleError}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={refreshModule}
                    >
                      Try again
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : !moduleName || !moduleId ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>No module selected</EmptyTitle>
                    <EmptyDescription>
                      Choose a module in the sidebar.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="access-fill flex min-w-0 flex-col gap-3">
                  {/* DR-SI-5.4: with rows selected, the selection bar takes
                    the toolbar's place in the same height. The toolbar stays
                    mounted, invisible and inert, so the rows never move and
                    its state is there when the bar goes. */}
                  <div className="relative min-w-0 shrink-0">
                    {selectedRows.length > 0 ? (
                      <div className="absolute inset-x-0 top-0 z-10">
                        <RecordSelectionBar
                          rows={selectedRows}
                          fields={queriedFields.filter(changesFromList)}
                          busy={Boolean(listBusy)}
                          narrow={narrowList}
                          onApply={(field, value) =>
                            changeRows(selectedRows, field, value, "selection")
                          }
                          onClear={() => {
                            setRowSelection(null);
                            focusToolbarAfterBar(true);
                          }}
                        />
                      </div>
                    ) : null}
                    {/* From 768px the whole toolbar yields. A phone's toolbar
                      has several rows: only the search row yields; Status,
                      Filter, Sort, and Layout stay usable, and a change there
                      ends the selection (DR-SI-5.4, DR-SI-5.10, N6). */}
                    <div
                      inert={selectedRows.length > 0 && !narrowList}
                      className={cn(
                        selectedRows.length > 0 &&
                          (narrowList
                            ? "[&_[data-search-row]]:invisible"
                            : "invisible"),
                      )}
                    >
                      <RecordFilterBar
                        moduleId={moduleId}
                        moduleName={moduleName}
                        searchId={SEARCH_ID}
                        query={draft.definition.search ?? ""}
                        onQueryChange={(query) =>
                          updateDefinition((current) => ({
                            ...current,
                            search: query || null,
                          }))
                        }
                        definition={draft.definition}
                        fields={fields}
                        activeFields={activeFields}
                        quickField={quickField}
                        rowKeyFor={filterRowKeyFor}
                        refreshKey={recordInvalidation}
                        sort={quickSortValue}
                        sortOptions={[
                          ...(!quickSortFields.some(
                            (field) => field.id === firstSort?.fieldId,
                          ) && firstSort
                            ? [
                                {
                                  value: quickSortValue,
                                  label: "Saved sort field unavailable",
                                  disabled: true,
                                },
                              ]
                            : []),
                          { value: "", label: "Default order" },
                          ...quickSortFields.flatMap((field) => [
                            {
                              value: `${field.id}:asc`,
                              label: quickSortLabel(field, "asc"),
                            },
                            {
                              value: `${field.id}:desc`,
                              label: quickSortLabel(field, "desc"),
                            },
                          ]),
                        ]}
                        onSortChange={changeQuickSort}
                        sortDisabled={Boolean(pendingAction)}
                        filtersDisabled={Boolean(pendingAction)}
                        refusedRowKeys={
                          refusedFilterRows?.draftKey === draftKey
                            ? refusedFilterRows.keys
                            : undefined
                        }
                        focusRefusedRow={
                          refusedFilterRows?.draftKey === draftKey &&
                          refusedFilterRows.focus
                        }
                        onRefusedRowFocused={() =>
                          setRefusedFilterRows((current) =>
                            current?.focus
                              ? { ...current, focus: false }
                              : current,
                          )
                        }
                        onLogicChange={(logic) =>
                          updateDefinition((current) => ({
                            ...current,
                            logic,
                          }))
                        }
                        onDeletedChange={(deleted) =>
                          updateDefinition((current) => ({
                            ...current,
                            deleted,
                          }))
                        }
                        onUpdateFilter={(index, next) =>
                          updateFilter(index, () => next)
                        }
                        onRemoveFilter={removeFilter}
                        onAddFilter={addFilter}
                        onClearAll={() =>
                          updateDefinition((current) => ({
                            ...current,
                            logic: "and",
                            filters: [],
                            deleted: "exclude",
                            search: null,
                          }))
                        }
                        actions={
                          <div className="flex items-center gap-2">
                            {/* On a phone Columns moves into the view menu. */}
                            <Button
                              type="button"
                              variant="outline"
                              className="max-md:hidden"
                              disabled={Boolean(pendingAction)}
                              onClick={() =>
                                setViewPanel({ kind: "columns", open: true })
                              }
                            >
                              <Columns3 aria-hidden="true" />
                              Columns
                            </Button>
                            <LayoutMenu
                              layout={presentationLayout}
                              disabled={Boolean(pendingAction)}
                              onLayoutChange={changeLayout}
                              onOpenSettings={() =>
                                setViewPanel({ kind: "layout", open: true })
                              }
                            />
                          </div>
                        }
                      />
                    </div>
                  </div>

                  <div className="access-fill min-w-0">
                    {generalGroupedView ? (
                      <LiveGroupedResults
                        fieldName={groupByField?.name ?? ""}
                        range={groupRange}
                        loading={generalGroupLoading}
                        error={generalGroupError}
                        errorReference={groupsErrorReference}
                        hasPage={groupsFirstPage !== null}
                        groups={groupOptions}
                        pending={Boolean(pendingAction)}
                        scrollRef={setGroupsScrollElement}
                        updates={
                          groupsList.hasUpdates ? (
                            <InfiniteListUpdates
                              onRefresh={() => void groupsList.refresh()}
                            />
                          ) : null
                        }
                        end={
                          <InfiniteListEnd
                            hasMore={groupsList.hasMore}
                            loadingMore={groupsList.loadingMore}
                            error={groupsList.error}
                            loadedPages={groupsList.loadedPages}
                            itemCount={groupsList.items.length}
                            stalled={groupsList.stalled}
                            hasUpdates={groupsList.hasUpdates}
                            sentinelRef={groupsList.sentinelRef}
                            loadMoreButtonRef={groupsList.loadMoreButtonRef}
                            containerRef={groupsList.endContainerRef}
                            statusRef={groupsList.statusRef}
                            endRef={groupsList.endRef}
                            retryTargetRef={groupsList.retryTargetRef}
                            onLoadMore={() => void groupsList.loadMore()}
                            onRetry={() => void groupsList.retry()}
                            onRefresh={() => void groupsList.refresh()}
                          />
                        }
                        onRetry={retryRecordLists}
                        onSelectGroup={(group) => {
                          setGeneralSelectedGroup(group);
                        }}
                      />
                    ) : null}

                    {generalGroupedView && generalGroupError ? (
                      <Alert
                        role="alert"
                        variant="destructive"
                        reference={groupsErrorReference}
                      >
                        Grouped results are unavailable. Use the retry action
                        above.
                      </Alert>
                    ) : generalGroupedView && !generalSelectedGroup ? (
                      <Alert role="note">
                        Choose a group to see its records.
                      </Alert>
                    ) : listRefused ? (
                      <Empty>
                        <EmptyHeader>
                          <EmptyTitle>Records could not be loaded</EmptyTitle>
                          <EmptyDescription>
                            You no longer have access to these records. Sign in
                            or ask for access, then retry.
                            <ErrorReference
                              id={apiErrorReference(listRefused)}
                            />
                          </EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={retryRecordLists}
                            aria-label="Try again: records"
                          >
                            Try again
                          </Button>
                        </EmptyContent>
                      </Empty>
                    ) : firstPageErrorMessage && pageRows.length === 0 ? (
                      <Empty>
                        <EmptyHeader>
                          <EmptyTitle>Records could not be loaded</EmptyTitle>
                          <EmptyDescription>
                            {firstPageErrorMessage}
                            <ErrorReference id={firstPageErrorReference} />
                          </EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={retryRecordLists}
                            aria-label="Try again: records"
                          >
                            Try again
                          </Button>
                        </EmptyContent>
                      </Empty>
                    ) : rowPageLoading && pageRows.length === 0 ? (
                      <LoadingRegion
                        loading
                        label={
                          generalGroupedView
                            ? "Loading records in the selected group…"
                            : "Loading matching records…"
                        }
                        className="access-fill"
                        skeleton={
                          isCardPresentation ? (
                            <RecordCardsSkeleton
                              cardSize={draft.presentation.cardSize}
                              count={isUuid(requestedRecord) ? 1 : 25}
                              pairs={Math.max(
                                1,
                                Math.min(6, cardFields.length - 2),
                              )}
                            />
                          ) : (
                            <RecordTableSkeleton
                              fields={tableFields}
                              showSelection={selectionAllowed}
                              compact={draft.presentation.density === "compact"}
                              showChip={Boolean(quickField)}
                              wrap={draft.presentation.wrap}
                              rows={isUuid(requestedRecord) ? 1 : 25}
                            />
                          )
                        }
                      />
                    ) : pageRows.length === 0 ? (
                      <Empty>
                        <EmptyHeader>
                          <EmptyTitle>No records match this view</EmptyTitle>
                          <EmptyDescription>
                            Try a broader search or remove one of the active
                            filters.
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    ) : fields.length === 0 ? (
                      <Empty>
                        <EmptyHeader>
                          <EmptyTitle>No active fields</EmptyTitle>
                          <EmptyDescription>
                            This module has records but no active fields to
                            display.
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    ) : (
                      <LiveRecordResults
                        region={displayRegion}
                        selectedId={
                          isUuid(requestedRecord) ? requestedRecord : null
                        }
                        page={{
                          rows: listRows,
                          offset: 0,
                          total: activeList.totalIsCapped
                            ? null
                            : (activeList.total ?? pageRows.length),
                          hasMore: activeList.hasMore,
                          loading: rowPageLoading,
                        }}
                        cardLayout={
                          presentationLayout === "grid" ? "grid" : null
                        }
                        cardFields={cardFields}
                        tableFields={tableFields}
                        pinnedFieldId={pinnedField?.id ?? null}
                        presentation={draft.presentation}
                        scrollElement={
                          wideRecords ? recordsScrollElement : null
                        }
                        internalScroll={wideRecords}
                        onScrollElement={setRecordsScrollElement}
                        updates={
                          activeList.hasUpdates ? (
                            <InfiniteListUpdates
                              onRefresh={() => void activeList.refresh()}
                            />
                          ) : null
                        }
                        end={
                          <InfiniteListEnd
                            hasMore={activeList.hasMore}
                            loadingMore={activeList.loadingMore}
                            error={activeList.error}
                            loadedPages={activeList.loadedPages}
                            itemCount={activeList.items.length}
                            stalled={activeList.stalled}
                            hasUpdates={activeList.hasUpdates}
                            sentinelRef={activeList.sentinelRef}
                            loadMoreButtonRef={activeList.loadMoreButtonRef}
                            containerRef={activeList.endContainerRef}
                            statusRef={activeList.statusRef}
                            endRef={activeList.endRef}
                            retryTargetRef={activeList.retryTargetRef}
                            onLoadMore={() => void activeList.loadMore()}
                            onRetry={() => void activeList.retry()}
                            onRefresh={() => void activeList.refresh()}
                          />
                        }
                        footer={
                          <InfiniteListFooter
                            total={activeList.total}
                            totalIsCapped={activeList.totalIsCapped}
                            one="record"
                            many="records"
                            showBackToTop={activeList.showBackToTop}
                            onBackToTop={activeList.backToTop}
                          />
                        }
                        pendingFocusId={pendingFocusId}
                        onFocusHandled={() => setPendingFocusId(null)}
                        newRecords={createdRecord.pinned}
                        choiceCell={choiceCell}
                        chipFieldId={quickField?.id ?? null}
                        selection={
                          selectionAllowed
                            ? {
                                selectedIds: new Set(selectedIds),
                                disabled:
                                  Boolean(listBusy) || Boolean(pendingAction),
                                onToggle: (recordId, range) =>
                                  setRowSelection({
                                    key: listActionsKey,
                                    value: toggleRow(
                                      listSelection,
                                      listRowIds,
                                      recordId,
                                      range,
                                    ),
                                  }),
                                onToggleAll: () =>
                                  setRowSelection({
                                    key: listActionsKey,
                                    value: toggleAllRows(
                                      listSelection,
                                      listRowIds,
                                    ),
                                  }),
                              }
                            : null
                        }
                        busyRecordId={listBusy?.recordId ?? null}
                        recordMenu={
                          moduleId
                            ? {
                                moduleId,
                                canWrite: canWriteRecords,
                                linkForRecord: (record) =>
                                  serializeOpenViewUrl({
                                    section: "views",
                                    module: moduleId,
                                    view: selectedViewId || undefined,
                                    record: record.id,
                                    changes: temporaryChanges ?? undefined,
                                  }),
                                onChangeRecords: (
                                  rows,
                                  field,
                                  value,
                                  keepSelection,
                                ) =>
                                  changeRows(
                                    rows,
                                    field,
                                    value,
                                    "selection",
                                    keepSelection,
                                  ),
                                onFilterByValue: applyFilterByValue,
                                onDeleteRecord: deleteRecordFromList,
                                definition: draft.definition,
                                filterLimit: MAX_VIEW_FILTERS,
                                busyReason:
                                  listBusy || pendingAction
                                    ? RECORD_MENU_BUSY_REASON
                                    : null,
                              }
                            : null
                        }
                        moduleFields={queriedFields}
                        searchId={SEARCH_ID}
                        onOpenRecord={openRecordFromResults}
                        onAddCalculated={
                          canManageCalculated ? openAddCalculated : null
                        }
                        onEditCalculated={
                          canManageCalculated ? openEditCalculated : null
                        }
                        onDeleteCalculated={
                          canManageCalculated ? openDeleteCalculated : null
                        }
                      />
                    )}
                  </div>

                  <Dialog
                    open={viewPanel.open}
                    onOpenChange={(open) => {
                      if (!open)
                        setViewPanel((current) => ({
                          ...current,
                          open: false,
                        }));
                    }}
                  >
                    <DialogContent
                      className={cn(dialogFrameContentClass, "max-w-5xl")}
                    >
                      <DialogFrameHeader
                        title={
                          <DialogTitle>
                            {viewPanel.kind === "columns"
                              ? "Columns"
                              : "Layout settings"}
                          </DialogTitle>
                        }
                        description={
                          <DialogDescription>
                            Changes apply to the view as you make them.
                          </DialogDescription>
                        }
                        closeLabel={
                          viewPanel.kind === "columns"
                            ? "Close columns"
                            : "Close layout settings"
                        }
                        onClose={() =>
                          setViewPanel((current) => ({
                            ...current,
                            open: false,
                          }))
                        }
                      />

                      {viewPanel.kind === "columns" ? (
                        <SavedViewColumnControls
                          layout={presentationLayout}
                          fields={presentationSettingsFields}
                          visibleFields={presentationVisibleFields}
                          selectedVisibleFieldCount={
                            presentationVisibleFields.length
                          }
                          visibleFieldIds={presentationVisibleFieldIds}
                          pinnedFieldId={pinnedField?.id ?? null}
                          presentation={draft.presentation}
                          onToggleVisibility={updatePresentationFieldVisibility}
                          onTogglePinned={updatePinnedField}
                          onMove={movePresentationField}
                          onDensityChange={(density) =>
                            updatePresentation((current) => ({
                              ...current,
                              density,
                            }))
                          }
                          onCardSizeChange={(cardSize) =>
                            updatePresentation((current) => ({
                              ...current,
                              cardSize,
                            }))
                          }
                          onWrapChange={(wrap) =>
                            updatePresentation((current) => ({
                              ...current,
                              wrap,
                            }))
                          }
                        />
                      ) : null}

                      {viewPanel.kind === "layout" ? (
                        <div className="flex flex-col gap-6">
                          <Field className="max-w-sm">
                            <FieldLabel htmlFor="openview-presentation-layout">
                              Presentation layout
                            </FieldLabel>
                            <Select
                              id="openview-presentation-layout"
                              value={presentationLayout}
                              onValueChange={changeLayout}
                            >
                              <option value="table">Table</option>
                              <option value="grid">Grid</option>
                            </Select>
                          </Field>
                          <SavedViewAdvancedControls
                            model={{
                              draft,
                              fields: {
                                all: fields,
                                queried: queriedFields,
                                groupByField,
                              },
                            }}
                            actions={{ updateDefinition, updatePresentation }}
                          />
                        </div>
                      ) : null}
                    </DialogContent>
                  </Dialog>

                  <Sheet
                    open={isUuid(requestedRecord)}
                    dismissible={!recordEditing}
                    onOpenChange={(open) => {
                      if (!open && isUuid(requestedRecord)) returnToResults();
                    }}
                  >
                    {/* OD7: the record opens in a right sheet. Its name is
                      the heading; the sheet keeps the name "Record
                      details" for assistive technology. */}
                    <SheetContent
                      className="openview-ui slim-ui flex w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:w-[min(92vw,40rem)]"
                      // The sheet opens from the address, so focus returns to
                      // the record's row, or else the search.
                      finalFocus={() =>
                        (isUuid(requestedRecord)
                          ? document.querySelector<HTMLElement>(
                              `[data-record-id="${requestedRecord}"] button`,
                            )
                          : null) ??
                        document.getElementById(SEARCH_ID) ??
                        true
                      }
                    >
                      <SheetTitle className="sr-only">
                        Record details
                      </SheetTitle>
                      {/* DR-12.1: below 640px the actions row shows first and
                        the title takes the full width; the DOM keeps the title
                        first for screen readers. */}
                      <header className="flex shrink-0 items-start gap-3 border-b p-5 pr-3 max-sm:flex-col-reverse max-sm:items-stretch max-sm:gap-2 max-sm:pt-3">
                        <div className="min-w-0 flex-1">
                          <h2 className="text-lg leading-tight font-semibold wrap-anywhere max-sm:line-clamp-2">
                            {linkedRecord ? (
                              recordTitle(
                                linkedRecord,
                                queriedFields,
                                draft.presentation.primaryFieldId,
                              )
                            ) : linkedRecordLoading ? (
                              <>
                                <span className="sr-only" role="status">
                                  Loading record…
                                </span>
                                <span aria-hidden="true" className="block">
                                  <Skeleton className="h-7 w-56 max-w-full" />
                                </span>
                              </>
                            ) : (
                              "Record unavailable"
                            )}
                          </h2>
                          {linkedRecord || recordGoneMessage ? (
                            <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                              {linkedRecord ? (
                                <>
                                  <span>
                                    {[moduleName, departmentName]
                                      .filter(Boolean)
                                      .join(" · ")}
                                    {" · Updated "}
                                    <time dateTime={linkedRecord.updatedAt}>
                                      {recordUpdatedDate(
                                        linkedRecord.updatedAt,
                                        displayRegion,
                                      )}
                                    </time>
                                  </span>
                                  {linkedRecord.isDeleted ? (
                                    <Badge variant="destructive">Deleted</Badge>
                                  ) : canWriteRecords ? null : (
                                    <Badge variant="secondary">Read-only</Badge>
                                  )}
                                </>
                              ) : null}
                              {/* A value changed in place (DR-2.4 to
                                DR-2.8) or a delete (DR-SI-9.2, DR-SI-9.3):
                                its status, then its Undo. */}
                              {/* Mounted while the sheet shows a record and
                                empty at rest, so a screen reader announces
                                each new status; empty, it has no size. It
                                stays when an Undo finds the record deleted
                                forever, to say so. */}
                              <span
                                role="status"
                                className={
                                  recordInPlaceStatus?.kind === "failed"
                                    ? "text-destructive"
                                    : "text-foreground"
                                }
                              >
                                {recordGoneMessage ??
                                  recordInPlaceStatus?.message}
                                {recordInPlaceStatus?.kind === "failed" ? (
                                  <ErrorReference
                                    id={recordInPlaceStatus.reference}
                                    className="mt-0"
                                  />
                                ) : null}
                              </span>
                              {(recordInPlaceStatus?.kind === "saved" ||
                                recordInPlaceStatus?.kind === "deleted") &&
                              recordInPlaceStatus.undo ? (
                                <Button
                                  ref={recordUndoRef}
                                  type="button"
                                  variant="ghost"
                                  className="text-action-text px-2 underline-offset-4 hover:bg-transparent hover:underline"
                                  onClick={recordInPlaceStatus.undo}
                                >
                                  Undo
                                </Button>
                              ) : null}
                            </p>
                          ) : linkedRecordLoading ? (
                            <p
                              aria-hidden="true"
                              className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
                            >
                              <Skeleton className="h-5 w-72 max-w-full" />
                            </p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1 max-sm:justify-end">
                          {linkedRecord &&
                          activeInspectionContext &&
                          !recordEditing ? (
                            <>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="Previous record"
                                disabled={
                                  !hasPreviousInspectedRecord ||
                                  inspectionLoading
                                }
                                onClick={() => void navigateInspectedRecord(-1)}
                              >
                                <ChevronUp aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="Next record"
                                disabled={
                                  !hasNextInspectedRecord || inspectionLoading
                                }
                                onClick={() => void navigateInspectedRecord(1)}
                              >
                                <ChevronDown aria-hidden="true" />
                              </Button>
                            </>
                          ) : null}
                          {/* Edit and the record menu render here. */}
                          <div
                            ref={setRecordActionsSlot}
                            className="flex items-center gap-1"
                          />
                          <SheetClose
                            render={
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="Close"
                                disabled={recordEditing}
                              />
                            }
                          >
                            <X aria-hidden="true" />
                          </SheetClose>
                        </div>
                      </header>
                      <LiveRecordInspector
                        region={displayRegion}
                        actionsSlot={recordActionsSlot}
                        menuItems={copyRecordLinkItem}
                        record={linkedRecord}
                        recordLoading={linkedRecordLoading}
                        recordError={linkedRecordErrorMessage}
                        recordErrorReference={linkedRecordErrorReference}
                        inspectionLoading={inspectionLoading}
                        inspectionError={inspectionError?.message ?? ""}
                        inspectionErrorReference={inspectionError?.reference}
                        fields={queriedFields}
                        onRetryRecord={() =>
                          void recordLookupQuery.refetch({
                            cancelRefetch: false,
                          })
                        }
                        trailingTab={
                          linkedRecord && moduleId && moduleName
                            ? {
                                value: "sheets",
                                label: <RecordSheetsTabLabel />,
                                content: (
                                  <div className="flex min-w-0 flex-col gap-4">
                                    <RecordSheetsPanel
                                      key={linkedRecord.id}
                                      anchor={{
                                        kind: "record",
                                        recordId: linkedRecord.id,
                                        recordTitle: recordTitle(
                                          linkedRecord,
                                          queriedFields,
                                          draft.presentation.primaryFieldId,
                                        ),
                                        moduleName,
                                      }}
                                      canCreate={
                                        identity.data
                                          ? identity.data.role !== "guest"
                                          : false
                                      }
                                    />
                                    {/* Appears in loads on first use of the tab (F8). */}
                                    <Suspense fallback={null}>
                                      <RecordAppearsIn
                                        key={linkedRecord.id}
                                        recordId={linkedRecord.id}
                                      />
                                    </Suspense>
                                  </div>
                                ),
                              }
                            : undefined
                        }
                        controls={
                          moduleId && source
                            ? {
                                moduleId,
                                departmentId: source.departmentId,
                                editableFields: fields,
                                fieldsHasMore: Boolean(
                                  currentWorkspace?.fieldsHasMore,
                                ),
                                fieldsLoadingMore: metadataLoadingMore,
                                onLoadMoreFields: () =>
                                  void loadMoreModuleMetadata(),
                                dataSources: catalog ?? [],
                                canWrite: canWriteRecords,
                                canReadHistory: canReadRecordHistory,
                                managesHistory: managesRecordHistory,
                                onChanged: (message) => {
                                  if (message) setNotice(message);
                                  setRecordChanges((value) => value + 1);
                                  void recordLookupQuery.refetch({
                                    cancelRefetch: false,
                                  });
                                },
                                // The write response shows at once, before
                                // the reread lands (D6).
                                onSaved: applySavedRecord,
                                onOwnActionStart: beginSheetChange,
                                onEditingChange: setRecordEditing,
                                inPlace: { onStatus: onRecordStatus },
                                // SI-9.1: Delete record deletes at once,
                                // with Undo in this header.
                                deleteWithUndo: true,
                              }
                            : undefined
                        }
                      />
                    </SheetContent>
                  </Sheet>
                  {exportContext &&
                  exportContext.key === exportContextKey &&
                  canExport ? (
                    <ExportDialog
                      moduleId={exportContext.moduleId}
                      viewId={exportContext.viewId}
                      definition={exportContext.definition}
                      fields={exportContext.fields}
                      returnFocus={exportButtonRef}
                      onClose={() => setExportContext(null)}
                      onDownloaded={() => {
                        setExportContext(null);
                        setNotice("Export downloaded.");
                        reportDone("Export downloaded.");
                      }}
                    />
                  ) : null}
                  {moduleId && canWriteRecords ? (
                    <RecordCreateDialog
                      open={createRecordOpen}
                      moduleId={moduleId}
                      moduleName={moduleName ?? "this module"}
                      fields={fields}
                      // SI-2.1: the applied conditions give starting values;
                      // a User value only for the signed-in person.
                      definition={appliedDraftDefinition}
                      identityId={
                        identity.data?.id === verifiedUserId
                          ? identity.data.id
                          : null
                      }
                      titleOf={listTitle}
                      onOwnActionStart={beginOwnRecordChange}
                      onOpenChange={setCreateRecordOpen}
                      onCreated={(made, opened) => {
                        setCreateRecordOpen(false);
                        // DR-6.1: a status in the meta line, not a banner.
                        // SI-3.4: every record made in the dialog; the
                        // opened one's sheet first (Create, Open record).
                        createdRecord.start(
                          made.map((record) => record.id),
                          opened?.id ?? null,
                        );
                        void activeList.refresh({ own: true });
                        settleOwnGroups(true);
                        setRecordChanges((value) => value + 1);
                        if (opened) {
                          setInspectionContext(null);
                          setRoute({ record: opened.id });
                        }
                      }}
                    />
                  ) : null}
                </div>
              )}
            </LoadingRegion>

            <Dialog
              open={saveOpen}
              onOpenChange={(open) => {
                if (!pendingAction && (!saveConflict || open)) {
                  setSaveOpen(open);
                  setSaveError("");
                }
              }}
            >
              <DialogContent className={dialogFrameContentClass}>
                <DialogFrameHeader
                  title={
                    <DialogTitle>
                      {saveConflict
                        ? "Update saved view"
                        : renameTarget
                          ? "Rename view"
                          : "Save view"}
                    </DialogTitle>
                  }
                  description={
                    <DialogDescription>
                      {renameTarget ? "Rename" : "Save"} this view for everyone
                      who can read this module in the{" "}
                      <DepartmentName
                        departmentId={source?.departmentId}
                        fallback="current"
                      />{" "}
                      department. Record access still follows each person’s
                      access.
                    </DialogDescription>
                  }
                  closeLabel="Close without saving"
                  closeDisabled={
                    Boolean(pendingAction) || Boolean(saveConflict)
                  }
                  onClose={() => setSaveOpen(false)}
                />
                {saveConflict ? (
                  <Alert
                    role="alert"
                    variant="destructive"
                    className="flex flex-col gap-3"
                  >
                    <p className="font-medium">
                      Another edit was saved at revision{" "}
                      {saveConflict.latest.revision}.
                    </p>
                    <p>
                      Latest saved fields changed:{" "}
                      {changedSavedViewFields(
                        saveConflict.base,
                        saveConflict.latest,
                      ).join(", ")}
                      .
                    </p>
                    <p>
                      Your local version remains open: “
                      {saveConflict.local.name}
                      ”, local search “
                      {saveConflict.local.definition.search ?? "none"}”,{" "}
                      {saveConflict.local.definition.filters.length} filters,{" "}
                      {saveConflict.local.definition.sort.length} sort rules,
                      and {saveConflict.local.presentation.layout} layout with{" "}
                      {saveConflict.local.presentation.columnFieldIds.length}{" "}
                      columns.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={Boolean(pendingAction)}
                        onClick={reloadConflictLatest}
                      >
                        Reload latest
                      </Button>
                      <DisabledReason
                        stable
                        reason={
                          pendingAction
                            ? null
                            : !saveName.trim()
                              ? "Name the view first."
                              : incompleteFilters
                                ? "Complete or remove the unfinished filter first."
                                : null
                        }
                      >
                        <Button
                          type="button"
                          disabled={!saveName.trim() || incompleteFilters}
                          pending={Boolean(pendingAction)}
                          pendingLabel={UPDATING_VIEW}
                          onClick={saveMyVersionOverLatest}
                        >
                          Keep my changes
                        </Button>
                      </DisabledReason>
                    </div>
                  </Alert>
                ) : null}
                {saveError ? (
                  <Alert
                    role="alert"
                    variant="destructive"
                    reference={saveErrorFailure?.reference}
                  >
                    {saveError}
                  </Alert>
                ) : null}
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="openview-save-name">
                      View name
                    </FieldLabel>
                    <Input
                      id="openview-save-name"
                      maxLength={200}
                      value={saveName}
                      disabled={Boolean(pendingAction)}
                      onChange={(event) => setSaveName(event.target.value)}
                    />
                  </Field>
                </FieldGroup>
                <DialogFrameFooter>
                  <DialogFooter className="mt-0">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={Boolean(pendingAction) || Boolean(saveConflict)}
                      onClick={() => setSaveOpen(false)}
                    >
                      Cancel
                    </Button>
                    {!saveConflict ? (
                      <DisabledReason
                        stable
                        reason={
                          pendingAction
                            ? null
                            : !saveName.trim()
                              ? "Name the view first."
                              : incompleteFilters
                                ? "Complete or remove the unfinished filter first."
                                : null
                        }
                      >
                        <Button
                          type="button"
                          disabled={incompleteFilters || !saveName.trim()}
                          pending={Boolean(pendingAction)}
                          pendingLabel={
                            renameTarget ? UPDATING_VIEW : SAVING_VIEW
                          }
                          onClick={() =>
                            void saveView(
                              renameTarget ? "update" : "create",
                              saveName,
                            )
                          }
                        >
                          {renameTarget ? "Rename view" : "Save view"}
                        </Button>
                      </DisabledReason>
                    ) : null}
                  </DialogFooter>
                </DialogFrameFooter>
              </DialogContent>
            </Dialog>

            <ConfirmDialog
              open={archiveOpen}
              title="Archive saved view?"
              description={
                <>
                  “{activeSaved?.name}” will move to your archived views. Its
                  records will not be changed.
                </>
              }
              confirmLabel="Archive view"
              tone="destructive"
              pending={pendingAction === ARCHIVING_VIEW}
              pendingLabel="Archiving…"
              locked={Boolean(pendingAction)}
              disabledReason={
                pendingAction
                  ? WAIT_FOR_ACTION
                  : !canEditSaved
                    ? "You can no longer edit this view."
                    : null
              }
              error={archiveError}
              errorReference={archiveErrorFailure?.reference}
              onCancel={() => {
                setArchiveOpen(false);
                setArchiveError("");
              }}
              onConfirm={() => confirmDraftDiscard(() => void archiveView())}
            />

            <Dialog
              open={archivedOpen}
              onOpenChange={(open) => {
                if (!pendingAction) {
                  setArchivedOpen(open);
                  setArchivedError("");
                }
              }}
            >
              <DialogContent className={dialogFrameContentClass}>
                <DialogFrameHeader
                  title={<DialogTitle>Archived views</DialogTitle>}
                  description={
                    <DialogDescription>
                      Only your archived saved views can be restored here.
                    </DialogDescription>
                  }
                  closeLabel="Close archived views"
                  closeDisabled={Boolean(pendingAction)}
                  onClose={() => setArchivedOpen(false)}
                />
                {archivedError ? (
                  <Alert
                    role="alert"
                    variant="destructive"
                    reference={archivedErrorFailure?.reference}
                  >
                    {archivedError}
                  </Alert>
                ) : null}
                {archivedNotice ? (
                  <Alert role="status">{archivedNotice}</Alert>
                ) : null}
                {archivedViews.length ? (
                  <ul className="flex max-h-[min(24rem,60vh)] flex-col gap-2 overflow-y-auto">
                    {archivedViews.map((view) => (
                      <li
                        key={view.id}
                        className="bg-popover rounded-concentric flex flex-wrap items-center justify-between gap-3 border p-3 shadow-xs [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)]"
                      >
                        <div>
                          <p className="font-medium">{view.name}</p>
                          <p className="text-muted-foreground text-xs">
                            Revision {view.revision}
                          </p>
                        </div>
                        {canManageViews && view.canEdit ? (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={Boolean(pendingAction)}
                            aria-label={`Restore ${view.name}`}
                            onClick={() =>
                              confirmDraftDiscard(() => void restoreView(view))
                            }
                          >
                            Restore {view.name}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>No archived views</EmptyTitle>
                      <EmptyDescription>
                        Your archived saved views will appear here.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
              </DialogContent>
            </Dialog>

            <ConfirmDialog
              open={pendingNavigation !== null}
              title="Discard unsaved view changes?"
              description="Your unsaved changes to this view will be lost."
              confirmLabel="Discard and continue"
              cancelLabel="Keep editing"
              tone="destructive"
              locked={Boolean(pendingAction)}
              disabledReason={pendingAction ? WAIT_FOR_ACTION : null}
              onConfirm={() => {
                const transition = pendingNavigation;
                if (!transition) return;
                if (transition.discardDraft) setDraftState(null);
                setPendingNavigation(null);
                startNavigation(transition.resume);
              }}
              onCancel={() => setPendingNavigation(null)}
            />
          </div>
        </LoadingRegion>
      </div>
    </div>
  );
}

export function OpenViewHeader() {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
      <div className="min-w-0">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          Views
        </h1>
        <p className="text-muted-foreground mt-2 max-w-2xl text-sm">
          Explore operational records, compose reusable views, and prepare
          analytics for your team.
        </p>
      </div>
    </header>
  );
}
