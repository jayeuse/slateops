import type {
  OpenViewAssignableUser,
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
  OpenViewRecord,
} from "../adapters/views-api";
import { RECORD_BATCH_LIMIT } from "../adapters/record-batch-api";
import {
  changeOptions,
  filterByOffered,
  holdsValue,
} from "./record-batch-change";

// A record's menu (N17 menu 1): the actions a person can use on one record
// or on the selected rows, in the order the ... button, right-click and the
// keyboard open the same list.

export type RecordMenuId =
  | "open"
  | "open-new-tab"
  | "change-status"
  | "assign-to"
  | "filter-by"
  | "copy-value"
  | "copy-link"
  | "delete";

export type RecordMenuValue = {
  field: OpenViewDataSourceField;
  /** The value as the table or card shows it, quoted in the item labels. */
  text: string;
  /** The stored value: an option or person id, a number, date or text. */
  raw: unknown;
};

export type RecordMenuOption = {
  value: string | boolean | null;
  label: string;
  checked: boolean;
  disabled: boolean;
};

export type RecordMenuItem = {
  id: RecordMenuId;
  label: string;
  /** Submenu options in order; undefined for a plain action. */
  options?: readonly RecordMenuOption[];
  /** Why the action cannot run now, or null when it can. */
  reason: string | null;
  /** A line separates this item from the items before it. */
  separated: boolean;
};

export type RecordMenuPeopleState = "loading" | "ready" | "error";

/** Why the menu's change actions wait while the list saves (N17). */
export const RECORD_MENU_BUSY_REASON = "Wait until the last change is saved.";

export type RecordMenuContext = {
  /** The record whose row or card opened the menu. */
  record: OpenViewRecord;
  /** Rows a change applies to: one record, or the selected rows. */
  rows: readonly OpenViewRecord[];
  /** More than one selected row was right-clicked. */
  selected: boolean;
  /** The clicked value, or the record's title value; null when empty. */
  value: RecordMenuValue | null;
  fields: readonly OpenViewDataSourceField[];
  /** Owner or Write on the module. */
  canWrite: boolean;
  people: readonly OpenViewAssignableUser[];
  peopleState: RecordMenuPeopleState;
  /** The view's conditions, for the Filter by guards. */
  definition: Pick<OpenViewQueryDefinition, "logic" | "filters">;
  /** The most filters a view can hold. */
  filterLimit: number;
  /** Why list changes cannot run now, or null when they can. */
  busyReason: string | null;
};

/** The module field a change action edits: its stored type, never a result type. */
function firstField(
  fields: readonly OpenViewDataSourceField[],
  type: "select" | "user",
): OpenViewDataSourceField | undefined {
  return fields.find((field) => field.type === type);
}

function personName(person: OpenViewAssignableUser): string {
  return person.displayName?.trim() || person.username;
}

const QUOTED_LABEL_LIMIT = 40;

/** One shortened line for the menu label; copied text and filters stay whole. */
function quoted(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  const characters = Array.from(oneLine);
  const shown =
    characters.length > QUOTED_LABEL_LIMIT
      ? `${characters.slice(0, QUOTED_LABEL_LIMIT).join("")}…`
      : oneLine;
  return `"${shown}"`;
}

function assignOptions(
  field: OpenViewDataSourceField,
  context: RecordMenuContext,
): RecordMenuOption[] {
  if (context.peopleState === "loading")
    return [
      {
        value: null,
        label: "Loading people…",
        checked: false,
        disabled: true,
      },
    ];
  if (context.peopleState === "error")
    return [
      {
        value: null,
        label: "People could not be loaded.",
        checked: false,
        disabled: true,
      },
    ];
  const options: RecordMenuOption[] = [];
  if (!field.required)
    options.push({
      value: null,
      label: "No one",
      checked: !context.selected && holdsValue(context.record, field.id, null),
      disabled: false,
    });
  for (const person of context.people) {
    options.push({
      value: person.id,
      label: personName(person),
      checked:
        !context.selected && holdsValue(context.record, field.id, person.id),
      disabled: false,
    });
  }
  if (options.length === 0)
    options.push({
      value: null,
      label: "No one can be assigned.",
      checked: false,
      disabled: true,
    });
  return options;
}

function optionList(
  options: readonly { value: string | boolean | null; label: string }[],
  record: OpenViewRecord,
  fieldId: string,
  checked: boolean,
): RecordMenuOption[] {
  return options.map((option) => ({
    value: option.value,
    label: option.label,
    checked: checked && holdsValue(record, fieldId, option.value),
    disabled: false,
  }));
}

export function recordMenu(context: RecordMenuContext): RecordMenuItem[] {
  const live = !context.record.isDeleted;
  const tooMany = context.selected && context.rows.length > RECORD_BATCH_LIMIT;
  const limitReason = `Select at most ${RECORD_BATCH_LIMIT} records.`;
  const selectField = firstField(context.fields, "select");
  const userField = firstField(context.fields, "user");
  const busyReason = context.busyReason;
  if (context.selected) {
    if (!context.canWrite || !live) return [];
    const items: RecordMenuItem[] = [];
    if (selectField)
      items.push({
        id: "change-status",
        label: "Change status",
        options: optionList(
          changeOptions(selectField),
          context.record,
          selectField.id,
          false,
        ),
        reason: tooMany ? limitReason : busyReason,
        separated: false,
      });
    if (userField)
      items.push({
        id: "assign-to",
        label: "Assign to",
        options: assignOptions(userField, context),
        reason: tooMany ? limitReason : busyReason,
        separated: false,
      });
    return items;
  }

  const items: RecordMenuItem[] = [
    { id: "open", label: "Open", reason: null, separated: false },
    {
      id: "open-new-tab",
      label: "Open in new tab",
      reason: null,
      separated: false,
    },
  ];
  const write = context.canWrite && live;
  if (write && selectField)
    items.push({
      id: "change-status",
      label: "Change status",
      options: optionList(
        changeOptions(selectField),
        context.record,
        selectField.id,
        true,
      ),
      reason: busyReason,
      separated: false,
    });
  if (write && userField)
    items.push({
      id: "assign-to",
      label: "Assign to",
      options: assignOptions(userField, context),
      reason: busyReason,
      separated: false,
    });
  if (context.value) {
    const { field, text, raw } = context.value;
    if (filterByOffered(context.definition, field, raw, context.filterLimit))
      items.push({
        id: "filter-by",
        label: `Filter by ${quoted(text)}`,
        reason: null,
        separated: false,
      });
    if (text.trim())
      items.push({
        id: "copy-value",
        label: `Copy ${quoted(text)}`,
        reason: null,
        separated: false,
      });
  }
  items.push({
    id: "copy-link",
    label: "Copy link",
    reason: null,
    separated: false,
  });
  if (write)
    items.push({
      id: "delete",
      label: "Delete",
      reason: busyReason,
      separated: true,
    });
  return items;
}
