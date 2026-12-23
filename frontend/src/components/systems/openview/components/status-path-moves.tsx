"use client";

import { useId, type RefObject } from "react";
import { Plus, Trash2 } from "lucide-react";

import { FieldErrorText } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { StatusMove, StatusMoveWho } from "../adapters/guards-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { statusPathSentenceParts } from "../domain/guard-words";
import { selectOptions } from "../domain/record-form";
import {} from "./condition-rows";
import { SentencePartsText } from "./guard-message-preview";
import { PillRowsSkeleton } from "./openview-sheet-skeletons";

export type StatusMoveDraft = {
  id: string;
  from: string | null;
  to: string | null;
  whoMode: "anyone" | "only";
  who: StatusMoveWho;
};

export function emptyStatusMoveWho(): StatusMoveWho {
  return {
    groupIds: [],
    userFieldIds: [],
    exceptUserFieldIds: [],
  };
}

export function hasWhoRestrictions(who: StatusMoveWho): boolean {
  return (
    who.groupIds.length > 0 ||
    who.userFieldIds.length > 0 ||
    who.exceptUserFieldIds.length > 0
  );
}

/** Converts a stored wire `StatusMove` into editor draft state. */
export function statusMoveDraftFromWire(
  move: StatusMove,
  id: string,
): StatusMoveDraft {
  return {
    id,
    from: move.from,
    to: move.to,
    whoMode: hasWhoRestrictions(move.who) ? "only" : "anyone",
    who: {
      groupIds: [...move.who.groupIds],
      userFieldIds: [...move.who.userFieldIds],
      exceptUserFieldIds: [...move.who.exceptUserFieldIds],
    },
  };
}

/** Converts editor `StatusMoveDraft` rows into wire-ready `StatusMove` objects. */
export function statusMovesFromDrafts(
  drafts: readonly StatusMoveDraft[],
): StatusMove[] {
  return drafts.map((move) => {
    if (move.whoMode === "anyone") {
      return {
        from: move.from,
        to: move.to,
        who: emptyStatusMoveWho(),
      };
    }
    return {
      from: move.from,
      to: move.to,
      who: {
        groupIds: [...move.who.groupIds],
        userFieldIds: move.from === null ? [] : [...move.who.userFieldIds],
        exceptUserFieldIds:
          move.from === null ? [] : [...move.who.exceptUserFieldIds],
      },
    };
  });
}

function toggleId(list: readonly string[], itemId: string): string[] {
  return list.includes(itemId)
    ? list.filter((item) => item !== itemId)
    : [...list, itemId];
}

export type StatusPathMovesProps = {
  statusFieldId: string;
  onStatusFieldChange: (nextFieldId: string) => void;
  statusFieldError: string | null;
  takenStatusFieldIds?: ReadonlySet<string>;
  moves: readonly StatusMoveDraft[];
  onMoveChange: (index: number, next: StatusMoveDraft) => void;
  onAddMove: () => void;
  onRemoveMove: (index: number) => void;
  movesError: string | null;
  rowError?: { index: number; message: string } | null;
  allFields: readonly OpenViewDataSourceField[];
  groups?: readonly { id: string; name: string }[];
  targetsLoading?: boolean;
  targetsError?: boolean;
  onRetryTargets?: () => void;
  disabled?: boolean;
  statusFieldRef?: RefObject<HTMLSelectElement | null>;
  rowFromRef?: RefObject<HTMLSelectElement | null>;
};

/** Status-path editor block mounted in `GuardEditorBody` for `kind === "status_path"` (spec 8.1). */
export function StatusPathMoves({
  statusFieldId,
  onStatusFieldChange,
  statusFieldError,
  takenStatusFieldIds,
  moves,
  onMoveChange,
  onAddMove,
  onRemoveMove,
  movesError,
  rowError = null,
  allFields,
  groups = [],
  targetsLoading = false,
  targetsError = false,
  onRetryTargets,
  disabled = false,
  statusFieldRef,
  rowFromRef,
}: StatusPathMovesProps) {
  const id = useId();
  const statusFieldSelectId = `${id}-status-field`;
  const statusFieldErrorId = `${id}-status-field-error`;
  const movesErrorId = `${id}-moves-error`;

  const selectFields = allFields.filter((field) => field.type === "select");
  const selectedStatusField = selectFields.find(
    (field) => field.id === statusFieldId,
  );
  const statusOptions = selectedStatusField
    ? selectOptions(selectedStatusField)
    : [];
  const userFields = allFields.filter((field) => field.type === "user");
  const wireMoves = statusMovesFromDrafts(moves);

  return (
    <fieldset className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <legend className="text-xs font-medium">Status path</legend>
        <p className="text-muted-foreground text-xs">
          Applies to everyone, including admins and department managers.
          Automations can make only moves open to anyone.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={statusFieldSelectId} className="text-xs font-medium">
          Status field
        </label>
        <NativeSelect
          ref={statusFieldRef}
          id={statusFieldSelectId}
          className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
          value={statusFieldId}
          disabled={disabled}
          aria-invalid={statusFieldError ? true : undefined}
          aria-describedby={statusFieldError ? statusFieldErrorId : undefined}
          onChange={(event) => onStatusFieldChange(event.target.value)}
        >
          <NativeSelectOption value="">
            Select a status field
          </NativeSelectOption>
          {statusFieldId && !selectedStatusField ? (
            <NativeSelectOption value={statusFieldId} disabled>
              Removed field
            </NativeSelectOption>
          ) : null}
          {selectFields.map((field) => {
            const taken = takenStatusFieldIds?.has(field.id) ?? false;
            return (
              <NativeSelectOption
                key={field.id}
                value={field.id}
                disabled={taken}
              >
                {taken ? `${field.name} (has a status path)` : field.name}
              </NativeSelectOption>
            );
          })}
        </NativeSelect>
        {statusFieldError ? (
          <FieldErrorText id={statusFieldErrorId}>
            {statusFieldError}
          </FieldErrorText>
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        {moves.map((move, index) => {
          const fromSelectId = `${id}-move-${move.id}-from`;
          const toSelectId = `${id}-move-${move.id}-to`;
          const rowErrorId = `${id}-move-${move.id}-error`;
          const hasRowError = rowError?.index === index;
          const isFromEmpty = move.from === null;

          const missingGroupIds = move.who.groupIds.filter(
            (gid) =>
              !groups.some(
                (group) => group.id.toLowerCase() === gid.toLowerCase(),
              ),
          );
          const missingUserFieldIds = move.who.userFieldIds.filter(
            (fid) =>
              !userFields.some(
                (field) => field.id.toLowerCase() === fid.toLowerCase(),
              ),
          );
          const missingExceptIds = move.who.exceptUserFieldIds.filter(
            (fid) =>
              !userFields.some(
                (field) => field.id.toLowerCase() === fid.toLowerCase(),
              ),
          );

          return (
            <div
              key={move.id}
              role="group"
              aria-label={`Move ${index + 1}`}
              className="bg-popover rounded-container flex flex-col gap-3 border p-3 shadow-xs"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={fromSelectId}
                    className="text-muted-foreground text-xs"
                  >
                    From
                  </label>
                  <NativeSelect
                    ref={hasRowError ? rowFromRef : undefined}
                    id={fromSelectId}
                    className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                    value={move.from ?? ""}
                    disabled={disabled}
                    aria-invalid={hasRowError ? true : undefined}
                    aria-describedby={hasRowError ? rowErrorId : undefined}
                    onChange={(event) => {
                      const nextFrom = event.target.value || null;
                      onMoveChange(index, {
                        ...move,
                        from: nextFrom,
                        who:
                          nextFrom === null
                            ? {
                                ...move.who,
                                userFieldIds: [],
                                exceptUserFieldIds: [],
                              }
                            : move.who,
                      });
                    }}
                  >
                    <NativeSelectOption value="">(empty)</NativeSelectOption>
                    {move.from !== null &&
                    !statusOptions.some((opt) => opt.id === move.from) ? (
                      <NativeSelectOption value={move.from} disabled>
                        (removed option)
                      </NativeSelectOption>
                    ) : null}
                    {statusOptions.map((option) => (
                      <NativeSelectOption key={option.id} value={option.id}>
                        {option.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={toSelectId}
                    className="text-muted-foreground text-xs"
                  >
                    To
                  </label>
                  <NativeSelect
                    id={toSelectId}
                    className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                    value={move.to ?? ""}
                    disabled={disabled}
                    onChange={(event) =>
                      onMoveChange(index, {
                        ...move,
                        to: event.target.value || null,
                      })
                    }
                  >
                    <NativeSelectOption value="">(empty)</NativeSelectOption>
                    {move.to !== null &&
                    !statusOptions.some((opt) => opt.id === move.to) ? (
                      <NativeSelectOption value={move.to} disabled>
                        (removed option)
                      </NativeSelectOption>
                    ) : null}
                    {statusOptions.map((option) => (
                      <NativeSelectOption key={option.id} value={option.id}>
                        {option.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>

                {moves.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-9"
                    aria-label={`Remove move ${index + 1}`}
                    disabled={disabled}
                    onClick={() => onRemoveMove(index)}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
              </div>

              <fieldset className="flex flex-col gap-2">
                <legend className="text-muted-foreground text-xs">Who</legend>
                <RadioGroup
                  value={move.whoMode}
                  disabled={disabled}
                  className="gap-1"
                  onValueChange={(value) => {
                    const nextMode = value as "anyone" | "only";
                    onMoveChange(index, {
                      ...move,
                      whoMode: nextMode,
                      who:
                        nextMode === "anyone" ? emptyStatusMoveWho() : move.who,
                    });
                  }}
                >
                  <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-3 rounded-sm px-2 text-sm xl:min-h-8">
                    <RadioGroupItem value="anyone" />
                    <span>Anyone who can edit records</span>
                  </label>
                  <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-3 rounded-sm px-2 text-sm xl:min-h-8">
                    <RadioGroupItem value="only" />
                    <span>Only</span>
                  </label>
                </RadioGroup>

                {move.whoMode === "only" ? (
                  <div className="flex flex-col gap-2 pl-1">
                    {targetsError ? (
                      <div className="text-danger-text flex flex-wrap items-center gap-2 text-xs">
                        <span>Groups could not load.</span>
                        {onRetryTargets ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="min-h-11 xl:min-h-7"
                            onClick={onRetryTargets}
                          >
                            Try again
                          </Button>
                        ) : null}
                      </div>
                    ) : targetsLoading && groups.length === 0 ? (
                      <PillRowsSkeleton />
                    ) : null}

                    {groups.length > 0 ||
                    missingGroupIds.length > 0 ||
                    (!isFromEmpty &&
                      (userFields.length > 0 ||
                        missingUserFieldIds.length > 0)) ? (
                      <div
                        role="group"
                        aria-label={`Allowed for move ${index + 1}`}
                        className="flex flex-wrap gap-2"
                      >
                        {groups.map((group) => {
                          const selected = move.who.groupIds.includes(group.id);
                          return (
                            <Button
                              key={group.id}
                              type="button"
                              variant={selected ? "default" : "outline"}
                              size="sm"
                              aria-pressed={selected}
                              disabled={disabled}
                              className="h-auto min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                              onClick={() =>
                                onMoveChange(index, {
                                  ...move,
                                  who: {
                                    ...move.who,
                                    groupIds: toggleId(
                                      move.who.groupIds,
                                      group.id,
                                    ),
                                  },
                                })
                              }
                            >
                              {group.name}
                            </Button>
                          );
                        })}
                        {missingGroupIds.map((gid) => (
                          <Button
                            key={gid}
                            type="button"
                            variant="default"
                            size="sm"
                            aria-pressed={true}
                            disabled={disabled}
                            className="h-auto min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                            onClick={() =>
                              onMoveChange(index, {
                                ...move,
                                who: {
                                  ...move.who,
                                  groupIds: toggleId(move.who.groupIds, gid),
                                },
                              })
                            }
                          >
                            Removed group
                          </Button>
                        ))}
                        {!isFromEmpty
                          ? userFields.map((field) => {
                              const selected = move.who.userFieldIds.includes(
                                field.id,
                              );
                              return (
                                <Button
                                  key={field.id}
                                  type="button"
                                  variant={selected ? "default" : "outline"}
                                  size="sm"
                                  aria-pressed={selected}
                                  disabled={disabled}
                                  className="h-auto min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                                  onClick={() =>
                                    onMoveChange(index, {
                                      ...move,
                                      who: {
                                        ...move.who,
                                        userFieldIds: toggleId(
                                          move.who.userFieldIds,
                                          field.id,
                                        ),
                                      },
                                    })
                                  }
                                >
                                  the person in {field.name}
                                </Button>
                              );
                            })
                          : null}
                        {!isFromEmpty
                          ? missingUserFieldIds.map((fid) => (
                              <Button
                                key={fid}
                                type="button"
                                variant="default"
                                size="sm"
                                aria-pressed={true}
                                disabled={disabled}
                                className="h-auto min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                                onClick={() =>
                                  onMoveChange(index, {
                                    ...move,
                                    who: {
                                      ...move.who,
                                      userFieldIds: toggleId(
                                        move.who.userFieldIds,
                                        fid,
                                      ),
                                    },
                                  })
                                }
                              >
                                the person in Removed field
                              </Button>
                            ))
                          : null}
                      </div>
                    ) : null}

                    {!isFromEmpty &&
                    (userFields.length > 0 || missingExceptIds.length > 0) ? (
                      <div
                        role="group"
                        aria-label={`Excluded for move ${index + 1}`}
                        className="flex flex-wrap gap-2"
                      >
                        {userFields.map((field) => {
                          const selected = move.who.exceptUserFieldIds.includes(
                            field.id,
                          );
                          return (
                            <Button
                              key={field.id}
                              type="button"
                              variant={selected ? "destructive" : "outline"}
                              size="sm"
                              aria-pressed={selected}
                              disabled={disabled}
                              className="h-auto min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                              onClick={() =>
                                onMoveChange(index, {
                                  ...move,
                                  who: {
                                    ...move.who,
                                    exceptUserFieldIds: toggleId(
                                      move.who.exceptUserFieldIds,
                                      field.id,
                                    ),
                                  },
                                })
                              }
                            >
                              Never the person in {field.name}
                            </Button>
                          );
                        })}
                        {missingExceptIds.map((fid) => (
                          <Button
                            key={fid}
                            type="button"
                            variant="destructive"
                            size="sm"
                            aria-pressed={true}
                            disabled={disabled}
                            className="h-auto min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                            onClick={() =>
                              onMoveChange(index, {
                                ...move,
                                who: {
                                  ...move.who,
                                  exceptUserFieldIds: toggleId(
                                    move.who.exceptUserFieldIds,
                                    fid,
                                  ),
                                },
                              })
                            }
                          >
                            Never the person in Removed field
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </fieldset>

              {hasRowError ? (
                <FieldErrorText id={rowErrorId}>
                  {rowError.message}
                </FieldErrorText>
              ) : null}
            </div>
          );
        })}
      </div>

      {moves.length < 50 ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start xl:h-8 xl:min-h-8"
          disabled={disabled}
          onClick={onAddMove}
        >
          <Plus aria-hidden="true" />
          Add move
        </Button>
      ) : null}

      {movesError ? (
        <FieldErrorText id={movesErrorId}>{movesError}</FieldErrorText>
      ) : null}

      <div className="bg-muted shadow-well rounded-lg border px-3 py-2">
        <SentencePartsText
          parts={statusPathSentenceParts(
            { statusFieldId, moves: wireMoves },
            allFields,
            groups,
          )}
          className="text-xs leading-relaxed"
        />
      </div>
    </fieldset>
  );
}
