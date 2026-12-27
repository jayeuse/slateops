"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { WorkspaceRegion } from "@/lib/date-time-display";
import { getModuleAutomation } from "../adapters/rules-api";
import { invalidateAutomationRuleQueries } from "../adapters/rules-queries";
import { moduleFieldKeys, openViewKeys } from "../adapters/openview-queries";
import type {
  OpenViewDataSource,
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";
import { createPostLinkTotalDraft } from "../domain/calculated-builder";
import {
  announce,
  type ModuleAutomationsState,
} from "../hooks/use-module-automations";
import { CalculatedFieldDeleteDialog } from "./calculated-field-delete-dialog";
import { CalculatedFieldEditor } from "./calculated-field-editor";
import { CalculatedLinkEditor } from "./calculated-link-editor";
import { GuardDeleteDialog, GuardEditor } from "./guard-editor";
import { ModuleAutomations } from "./module-automations";
import { RuleDeleteDialog } from "./module-rules-section";
import { RuleEditor } from "./rule-editor";
import { RuleRunsPanel } from "./rule-runs-panel";

/**
 * The Automations tab, and the editors, delete dialogs and runs panel of a
 * module's automations. The calculated field editors also open from a column
 * of the record list, so they show on each tab.
 */
export function ModuleAutomationsPanels({
  automations,
  automationsActive,
  moduleId,
  moduleName,
  departmentId,
  departmentName,
  catalog,
  canManageCalculated,
  canManageDepartment,
  fields,
  rows,
  primaryFieldId,
  region,
  onOpenAutomations,
  onRecordsChanged,
}: {
  automations: ModuleAutomationsState;
  automationsActive: boolean;
  moduleId: string | undefined;
  moduleName: string | undefined;
  departmentId: string | null;
  departmentName: string | undefined;
  catalog: readonly OpenViewDataSource[] | null;
  canManageCalculated: boolean;
  canManageDepartment: (departmentId: string) => boolean;
  /** The fields of the view on screen. */
  fields: readonly OpenViewDataSourceField[];
  rows: readonly OpenViewRecord[];
  primaryFieldId: string | null;
  region: WorkspaceRegion | undefined;
  /** Opens the Automations tab of another module. */
  onOpenAutomations: (moduleId: string) => void;
  onRecordsChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const {
    allFieldsQuery,
    allLinks,
    allModuleFields,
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
  } = automations;
  return (
    <>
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
          region={region}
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
          rows={rows}
          primaryFieldId={primaryFieldId}
          region={region}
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
            return canManageDepartment(targetDeptId);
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
            onOpenAutomations(targetId);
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
          onRecordsChanged();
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
                onOpenAutomations(modId);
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
          primaryFieldId={primaryFieldId}
          region={region}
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
          region={region}
          onClose={() => setRuleRuns(null)}
          returnFocus={ruleRunsOpenerRef}
        />
      ) : null}
    </>
  );
}
