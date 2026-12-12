"use client";

import type { ReactNode } from "react";
import { ChevronDown, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AutomationTargets } from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { defaultGuardLiteralForField } from "../domain/guard-presets";
import { isGuardRequiredTargetField } from "../domain/guard-words";
import type {
  AutomationActionDraft,
  AutomationRuleDraft,
  TemplateChipItem,
  TemplateValidationResult,
} from "../domain/rule-words";
import {
  RuleActionEditors,
  type ActionFieldErrors,
} from "./rule-action-editors";

export const ACTION_MENU_ITEMS: readonly {
  kind: AutomationActionDraft["kind"];
  label: string;
}[] = [
  { kind: "set_field", label: "Set a field" },
  { kind: "create_record", label: "Create a linked record" },
  { kind: "notify", label: "Notify people" },
  { kind: "post", label: "Post in a channel" },
  { kind: "board_card", label: "Add a Board card" },
];

export function defaultActionForKind(
  kind: AutomationActionDraft["kind"],
  allFields: readonly OpenViewDataSourceField[],
  targets?: AutomationTargets,
): AutomationActionDraft {
  const firstWritable = allFields.filter(isGuardRequiredTargetField)[0];
  switch (kind) {
    case "set_field":
      return {
        kind: "set_field",
        fieldId: firstWritable?.id ?? "",
        valueMode: "literal",
        literal: defaultGuardLiteralForField(firstWritable),
        copyFieldId: "",
        expression: "",
      };
    case "create_record": {
      const firstMod = targets?.modules.find(
        (mod) => mod.linksToThis.length > 0,
      );
      return {
        kind: "create_record",
        moduleId: firstMod?.id ?? "",
        linkFieldId: firstMod?.linksToThis[0]?.id ?? "",
        values: [],
      };
    }
    case "notify":
      return {
        kind: "notify",
        userIds: [],
        groupIds: [],
        userFieldIds: [],
        message: "",
      };
    case "post":
      return {
        kind: "post",
        conversationId: targets?.channels[0]?.id ?? "",
        message: "",
      };
    case "board_card":
      return {
        kind: "board_card",
        title: "",
        description: "",
        stageId: targets?.board?.stages[0]?.id ?? "",
      };
  }
}

/**
 * The Then part of a rule: its actions, with the menu that adds another. Shared
 * by the full form (a labelled group) and the plain Workflow builder (inside
 * its Then block, `legend={false}`).
 */
export function RuleActionsBlock({
  moduleName,
  departmentId,
  draft,
  onDraftChange,
  allFields,
  targets,
  targetsLoading,
  targetsError,
  onRetryTargets,
  ownTemplateChips,
  linkedTemplateChips,
  validateTemplate,
  actionErrors,
  disabled,
  isSchedule,
  firstActionRef,
  legend = true,
}: {
  moduleName: string;
  /** The module's own department; marks target modules of other departments (A1). */
  departmentId?: string;
  draft: AutomationRuleDraft;
  onDraftChange: (next: AutomationRuleDraft) => void;
  allFields: readonly OpenViewDataSourceField[];
  targets?: AutomationTargets;
  targetsLoading: boolean;
  targetsError: boolean;
  onRetryTargets?: () => void;
  ownTemplateChips: readonly TemplateChipItem[];
  linkedTemplateChips: readonly TemplateChipItem[];
  validateTemplate: (text: string) => TemplateValidationResult;
  actionErrors: Readonly<Record<number, ActionFieldErrors>>;
  disabled: boolean;
  isSchedule: boolean;
  firstActionRef?: (node: HTMLElement | null) => void;
  legend?: boolean;
}): ReactNode {
  const availableActionMenuItems = isSchedule
    ? ACTION_MENU_ITEMS.filter((item) => item.kind !== "set_field")
    : ACTION_MENU_ITEMS;
  const Wrapper = legend ? "fieldset" : "div";
  return (
    <Wrapper className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {legend ? (
          <legend className="text-xs font-medium">Then</legend>
        ) : (
          <span />
        )}
        {draft.actions.length < 10 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={disabled}
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 xl:min-h-8"
                />
              }
            >
              <Plus aria-hidden="true" />
              Add action
              <ChevronDown
                aria-hidden="true"
                className="text-muted-foreground"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="slim-ui min-w-52">
              {availableActionMenuItems.map((item) => (
                <DropdownMenuItem
                  key={item.kind}
                  className="min-h-11 xl:min-h-8"
                  onClick={() =>
                    onDraftChange({
                      ...draft,
                      actions: [
                        ...draft.actions,
                        defaultActionForKind(item.kind, allFields, targets),
                      ],
                    })
                  }
                >
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <RuleActionEditors
        moduleName={moduleName}
        departmentId={departmentId}
        actions={draft.actions}
        allFields={allFields}
        targets={targets}
        targetsLoading={targetsLoading}
        targetsError={targetsError}
        onRetryTargets={onRetryTargets}
        ownTemplateChips={ownTemplateChips}
        linkedTemplateChips={linkedTemplateChips}
        validateTemplate={validateTemplate}
        actionErrors={actionErrors}
        disabled={disabled}
        recordless={isSchedule}
        firstActionRef={firstActionRef}
        onChangeAction={(index, nextAction) =>
          onDraftChange({
            ...draft,
            actions: draft.actions.map((item, idx) =>
              idx === index ? nextAction : item,
            ),
          })
        }
        onMoveAction={(index, direction) => {
          const targetIdx = direction === "up" ? index - 1 : index + 1;
          if (targetIdx < 0 || targetIdx >= draft.actions.length) return;
          const nextActions = [...draft.actions];
          const [moved] = nextActions.splice(index, 1);
          nextActions.splice(targetIdx, 0, moved!);
          onDraftChange({ ...draft, actions: nextActions });
        }}
        onRemoveAction={(index) => {
          if (draft.actions.length <= 1) return;
          onDraftChange({
            ...draft,
            actions: draft.actions.filter((_, idx) => idx !== index),
          });
        }}
      />
    </Wrapper>
  );
}
