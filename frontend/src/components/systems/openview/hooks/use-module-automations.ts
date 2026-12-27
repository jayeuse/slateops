"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiErrorMessage,
  apiErrorReference,
  isEditionRefusal,
  type ApiErrorText,
} from "@/lib/api-errors";
import { toast } from "@/components/ui/toast";
import {
  useFeatureReady,
  useHasFeature,
} from "../../shared/adapters/license-api";
import {
  departmentModulesOptions,
  moduleGuardsOptions,
  relationshipFieldsAllOptions,
} from "../adapters/automations-queries";
import type { CalculatedField } from "../adapters/calculated-fields-api";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import type { ModuleGuard } from "../adapters/guards-api";
import {
  allFieldsOptions,
  moduleFieldKeys,
  openViewKeys,
} from "../adapters/openview-queries";
import {
  getModuleAutomationRefusal,
  updateModuleAutomation,
  type ModuleAutomation,
} from "../adapters/rules-api";
import {
  invalidateAutomationRuleQueries,
  moduleRulesOptions,
  ruleTargetsOptions,
} from "../adapters/rules-queries";
import type {
  OpenViewDataSource,
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
} from "../adapters/views-api";
import type { CalculatedFieldDeleteTarget } from "../components/calculated-field-delete-dialog";
import type { CalculatedFieldEditorField } from "../components/calculated-field-editor";
import type { BuilderDraft } from "../domain/calculated-builder";
import {
  afterCreateColumnOutcome,
  appendCalculatedColumnToDefinition,
} from "../domain/calculated-column-steps";

/** Automation successes show as a toast, so they never push the page down. */
export function announce(message: string): void {
  toast.add({ title: message, type: "success", appearance: "tinted" });
}

/**
 * A module's automations: its calculated fields, connections, checks and
 * workflows. This hook owns their reads, the open editor or dialog of each,
 * and their commands. `ModuleAutomationsPanels` draws them. The Records screen
 * keeps the record list, the saved view and the address.
 */
export function useModuleAutomations({
  moduleId,
  moduleName,
  requestedModule,
  departmentId,
  catalog,
  canManageCalculated,
  exportAccessDenied,
  automationsTab,
  automationsActive,
  otherViewActive,
  addRuleRequested,
  visibleFields,
  tableFields,
  columnFieldIds,
  isCardPresentation,
  narrowList,
  updateDefinition,
  showField,
  onColumnAdded,
  onRecordsChanged,
}: {
  moduleId: string | undefined;
  moduleName: string | undefined;
  /** The module the address names. */
  requestedModule: string | null;
  departmentId: string | null;
  catalog: readonly OpenViewDataSource[] | null;
  canManageCalculated: boolean;
  /** The server refused this person's records: no loaded data may show. */
  exportAccessDenied: boolean;
  /** The address asks for the Automations tab. */
  automationsTab: boolean;
  /** The Automations tab is on screen. */
  automationsActive: boolean;
  /** Reports, Sheets or Automations is on screen, so the record list is not. */
  otherViewActive: boolean;
  addRuleRequested: boolean;
  visibleFields: readonly OpenViewDataSourceField[];
  tableFields: readonly OpenViewDataSourceField[];
  columnFieldIds: readonly string[];
  isCardPresentation: boolean;
  narrowList: boolean;
  updateDefinition: (
    update: (current: OpenViewQueryDefinition) => OpenViewQueryDefinition,
  ) => void;
  showField: (fieldId: string) => void;
  /** The view shows a new calculated column: the records are read again. */
  onColumnAdded: () => void;
  /** A calculated value changed: the list on screen refreshes in place. */
  onRecordsChanged: () => void;
}) {
  const queryClient = useQueryClient();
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
      columnFieldIds,
      visibleFieldIds: visibleFields.map((field) => field.id),
    });
    showField(pendingCreatedField.field.id);
    onColumnAdded();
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
      onRecordsChanged();
    }
  };

  return {
    allFieldsQuery,
    allLinks,
    allModuleFields,
    automationsCount,
    automationsLinkContext,
    calculatedDeleteOpenerRef,
    calculatedEditorOpenerRef,
    calculatedFields,
    departmentModulesQuery,
    guardDeleteOpenerRef,
    guardEditorOpenerRef,
    guardsEditionRequired,
    guardsQuery,
    handleCalculatedSaved,
    handleGuardSaved,
    handleLinkSaved,
    handleRuleSaved,
    handleToggleRuleEnabled,
    linkEditorOpenerRef,
    linkedFieldsByModule,
    linksQuery,
    moduleGuards,
    moduleNamesById,
    moduleOutgoingLinks,
    moduleRules,
    openAddCalculated,
    openAddGuard,
    openAddLink,
    openAddRule,
    openDeleteCalculated,
    openDeleteGuard,
    openDeleteRule,
    openEditCalculated,
    openEditGuard,
    openEditRule,
    openRuleRuns,
    ruleDeleteOpenerRef,
    ruleEditorOpenerRef,
    ruleRunsOpenerRef,
    ruleTargetsQuery,
    rulesEditionRequired,
    rulesQuery,
    visibleGuardsCount,
    visibleRulesCount,
    calculatedDelete,
    setCalculatedDelete,
    calculatedEditor,
    setCalculatedEditor,
    guardDelete,
    setGuardDelete,
    guardEditor,
    setGuardEditor,
    linkEditor,
    setLinkEditor,
    setPendingCalculatedDraft,
    ruleDelete,
    setRuleDelete,
    ruleEditor,
    setRuleEditor,
    ruleRuns,
    setRuleRuns,
    ruleToggleErrors,
    togglingRuleIds,
  };
}

export type ModuleAutomationsState = ReturnType<typeof useModuleAutomations>;
