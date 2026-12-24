"use client";
import { useId } from "react";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldGroup, FieldSet, FieldLegend } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SettingsRow } from "@/components/ui/settings-row";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { Person } from "../../shared/data/sample-people";
import { useCommsClient } from "../state/client-context";
import { useCommsRead } from "../state/runtime";
import { complete } from "../state/workspace-view";
import type { CommsSettingKey, CommsSettings } from "../domain/configuration";

export const SETTINGS_SECTIONS: {
  id: string;
  label: string;
  description: string;
  keys: CommsSettingKey[];
  common: CommsSettingKey[];
}[] = [
  {
    id: "overview",
    label: "Overview",
    description: "Set the tone and defaults for conversations.",
    keys: [],
    common: [],
  },
  {
    id: "messaging",
    label: "Messaging",
    description: "Control composition and message changes.",
    keys: [
      "mode",
      "slowModeSeconds",
      "formatting",
      "linkPreviews",
      "allowedReactions",
      "mentionLimit",
    ],
    common: ["mode"],
  },
  {
    id: "threads",
    label: "Threads",
    description: "Choose how conversations branch and stay visible.",
    keys: ["autoArchiveDays", "defaultThreadSubscription", "threadBranches"],
    common: [],
  },
  {
    id: "members",
    label: "Members",
    description: "See who can take part and who manages each conversation.",
    keys: ["dmRule"],
    common: [],
  },
  {
    id: "notifications",
    label: "Notifications",
    description:
      "Shared notification defaults. Personal choices can reduce interruptions.",
    keys: [
      "notificationMode",
      "keywords",
      "notifyFollowedThreads",
      "quietHoursStart",
      "quietHoursEnd",
      "notificationSound",
      "notificationBadges",
      "notificationPreview",
      "desktopNotifications",
    ],
    common: ["notificationMode"],
  },
  {
    id: "files",
    label: "Files and records",
    description: "Choose permitted attachments and record card information.",
    keys: [
      "allowedFileTypes",
      "maxFileSizeMb",
      "filePreviews",
      "fileDownloads",
      "allowedRecordModules",
      "requireRecordLink",
      "recordCardFields",
      "pinnedRecordId",
    ],
    common: ["allowedFileTypes", "maxFileSizeMb"],
  },
  {
    id: "moderation",
    label: "Posting and history",
    description:
      "Lock the channel, limit who can post, and set how long messages are kept.",
    keys: [
      "editWindowMinutes",
      "deleteWindowMinutes",
      "locked",
      "restrictedPersonIds",
      "restrictionUntil",
      "allowExport",
    ],
    common: ["editWindowMinutes", "deleteWindowMinutes"],
  },
];
export const SETTINGS_LABELS: Record<CommsSettingKey, string> = {
  mode: "Channel mode",
  editWindowMinutes: "Edit window (minutes)",
  deleteWindowMinutes: "Delete window (minutes)",
  slowModeSeconds: "Slow mode (seconds)",
  formatting: "Allow message formatting",
  linkPreviews: "Show link previews",
  allowedReactions: "Allowed reactions",
  mentionLimit: "Mentions per message",
  autoArchiveDays: "Auto-archive after (days)",
  defaultThreadSubscription: "Follow threads by default",
  threadBranches: "Thread branches in sidebar",
  dmRule: "Direct message access",
  notificationMode: "Notify me about",
  keywords: "Notification keywords",
  notifyFollowedThreads: "Notify followed threads",
  quietHoursStart: "Quiet hours start",
  quietHoursEnd: "Quiet hours end",
  notificationSound: "Notification sound",
  notificationBadges: "Notification badges",
  notificationPreview: "Message notification previews",
  desktopNotifications: "Desktop notifications",
  allowedFileTypes: "Allowed file types",
  maxFileSizeMb: "Maximum file size (MB)",
  filePreviews: "File previews",
  fileDownloads: "Allow file downloads",
  allowedRecordModules: "Allowed record modules",
  requireRecordLink: "Require a linked record",
  recordCardFields: "Record card fields",
  locked: "Lock channel posting",
  restrictedPersonIds: "Restricted people",
  restrictionUntil: "Posting restriction ends",
  allowExport: "Allow history export",
  pinnedRecordId: "Pinned record",
};
const hints: Partial<Record<CommsSettingKey, string>> = {
  mode: "Announcements reserve new messages for managers. Thread-first channels guide replies into threads.",
  editWindowMinutes: "0 means no time limit; this is the default.",
  deleteWindowMinutes: "0 means no time limit.",
  slowModeSeconds:
    "0 turns slow mode off. Applies to new messages and thread replies.",
  mentionLimit: "0 means no limit. Mention permissions still apply.",
  allowedReactions:
    "Separate emoji with commas. Leave empty to disable reactions.",
  autoArchiveDays:
    "0 disables auto-archive. Review the impact before applying the setting.",
  allowedFileTypes:
    "Comma-separated extensions: pdf, png, jpg, jpeg, docx, xlsx, pptx. Empty uses the platform allowlist.",
  maxFileSizeMb: "At most 10 MB. Zero uses the platform's 10 MB limit.",
  allowedRecordModules:
    "Choose allowed record modules. Empty permits every module you can read.",
  recordCardFields: "Choose which details appear on linked record cards.",
  pinnedRecordId: "Keep one record within reach of everyone in this channel.",
  restrictionUntil:
    "Leave empty for no expiry. Applies to the selected restricted people.",
  keywords: "Separate words or phrases with commas.",
};
const choices: Partial<Record<CommsSettingKey, [string, string][]>> = {
  mode: [
    ["normal", "Normal conversation"],
    ["announcements", "Announcements"],
    ["thread-first", "Thread-first"],
  ],
  threadBranches: [
    ["all", "All threads"],
    ["followed", "Followed threads"],
    ["none", "Hide thread branches"],
  ],
  dmRule: [
    ["everyone", "Everyone"],
    ["shared-channel", "People sharing a channel"],
    ["none", "No new direct messages"],
  ],
  notificationMode: [
    ["all", "All messages"],
    ["mentions", "Mentions only"],
    ["none", "No notifications"],
  ],
};
export function SettingsSwitchRow({
  label,
  checked,
  disabled = false,
  hint,
  statusNote,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  statusNote?: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  const controlId = useId();
  const hintId = useId();
  return (
    <div
      data-disabled={disabled || undefined}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-1 data-disabled:opacity-60 md:grid-cols-[var(--row-label,10rem)_minmax(0,1fr)] md:items-start md:gap-x-4"
    >
      <label
        htmlFor={controlId}
        className="md:text-muted-foreground flex min-h-11 cursor-pointer items-center text-sm xl:min-h-8"
      >
        {label}
      </label>
      <div className="flex min-h-11 flex-wrap items-center justify-end gap-2 md:justify-start xl:min-h-8">
        <Switch
          id={controlId}
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onCheckedChange={onCheckedChange}
        />
        {statusNote && (
          <span className="text-muted-foreground hidden text-xs md:inline">
            {statusNote}
          </span>
        )}
      </div>
      {(hint || statusNote) && (
        <div className="col-span-2 flex flex-col gap-1 md:col-span-1 md:col-start-2">
          {statusNote && (
            <span className="text-muted-foreground text-xs md:hidden">
              {statusNote}
            </span>
          )}
          {hint && (
            <p id={hintId} className="text-muted-foreground text-xs">
              {hint}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SettingFieldRow({
  settingKey,
  value,
  label,
  hint,
  statusNote,
  disabled,
  people,
  records,
  onChange,
}: {
  settingKey: CommsSettingKey;
  value: CommsSettings[CommsSettingKey];
  label: string;
  hint?: string;
  statusNote?: string;
  disabled: boolean;
  people: Person[];
  records: { record_id: string; title: string }[];
  onChange: <K extends CommsSettingKey>(
    key: K,
    value: CommsSettings[K],
  ) => void;
}) {
  const { catalog } = useCommsClient();
  const controlId = useId();
  const hintId = useId();
  const selectedValues: readonly string[] = Array.isArray(value) ? value : [];
  if (typeof value === "boolean")
    return (
      <SettingsSwitchRow
        label={label}
        checked={value}
        disabled={disabled}
        hint={hint}
        statusNote={statusNote}
        onCheckedChange={(checked) => onChange(settingKey, checked)}
      />
    );
  const note = (
    <>
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
      {statusNote && (
        <span className="text-muted-foreground text-xs">{statusNote}</span>
      )}
    </>
  );
  if (
    settingKey === "recordCardFields" ||
    settingKey === "allowedRecordModules" ||
    settingKey === "restrictedPersonIds"
  ) {
    const options =
      settingKey === "recordCardFields"
        ? catalog.fields.map((field) => [field.id, field.label] as const)
        : settingKey === "allowedRecordModules"
          ? catalog.modules.map((module) => [module.id, module.name] as const)
          : people.map(
              (person) =>
                [
                  person.id,
                  `${person.name}${person.active ? "" : " (inactive)"}`,
                ] as const,
            );
    return (
      <SettingsRow label={label} className={cn(disabled && "opacity-60")}>
        <FieldSet
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          className="bg-popover rounded-container gap-0 border px-3 py-1 shadow-xs"
        >
          <FieldLegend className="sr-only">{label}</FieldLegend>
          {options.map(([optionId, name]) => (
            <label
              key={optionId}
              className="flex min-h-11 cursor-pointer items-center gap-2 text-sm xl:min-h-8"
            >
              <Checkbox
                checked={selectedValues.includes(optionId)}
                onCheckedChange={(checked) =>
                  onChange(
                    settingKey,
                    checked
                      ? [...selectedValues, optionId]
                      : selectedValues.filter((item) => item !== optionId),
                  )
                }
              />
              <span>{name}</span>
            </label>
          ))}
        </FieldSet>
        {note}
      </SettingsRow>
    );
  }
  if (settingKey === "pinnedRecordId")
    return (
      <SettingsRow
        label={label}
        htmlFor={controlId}
        className={cn(disabled && "opacity-60")}
      >
        <NativeSelect
          id={controlId}
          className="w-full"
          value={String(value)}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange(settingKey, event.target.value)}
        >
          <NativeSelectOption value="">No pinned record</NativeSelectOption>
          {records.map((record) => (
            <NativeSelectOption key={record.record_id} value={record.record_id}>
              {record.title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {note}
      </SettingsRow>
    );
  if (choices[settingKey])
    return (
      <SettingsRow
        label={label}
        htmlFor={controlId}
        className={cn(disabled && "opacity-60")}
      >
        <NativeSelect
          id={controlId}
          className="w-full"
          value={String(value)}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) =>
            onChange(
              settingKey,
              event.target.value as CommsSettings[typeof settingKey],
            )
          }
        >
          {choices[settingKey]?.map(([id, name]) => (
            <NativeSelectOption key={id} value={id}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {note}
      </SettingsRow>
    );
  if (settingKey === "restrictionUntil")
    return (
      <SettingsRow
        label={label}
        htmlFor={controlId}
        className={cn(disabled && "opacity-60")}
      >
        <Input
          id={controlId}
          type="datetime-local"
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          className="max-w-[220px]"
          value={
            value
              ? new Date(
                  Number(value) -
                    new Date(Number(value)).getTimezoneOffset() * 60000,
                )
                  .toISOString()
                  .slice(0, 16)
              : ""
          }
          onChange={(event) =>
            onChange(
              settingKey,
              event.target.value ? new Date(event.target.value).getTime() : 0,
            )
          }
        />
        {note}
      </SettingsRow>
    );
  const isNumber = typeof value === "number";
  const isTime =
    settingKey === "quietHoursStart" || settingKey === "quietHoursEnd";
  return (
    <SettingsRow
      label={label}
      htmlFor={controlId}
      className={cn(disabled && "opacity-60")}
    >
      <Input
        id={controlId}
        disabled={disabled}
        aria-describedby={hint ? hintId : undefined}
        type={isNumber ? "number" : isTime ? "time" : "text"}
        min={isNumber ? 0 : undefined}
        step={isNumber ? 1 : undefined}
        className={cn(isNumber && "max-w-[120px]", isTime && "max-w-[220px]")}
        value={Array.isArray(value) ? value.join(",") : String(value)}
        onChange={(event) =>
          onChange(
            settingKey,
            isNumber
              ? Number(event.target.value)
              : Array.isArray(value)
                ? event.target.value.split(",")
                : event.target.value,
          )
        }
      />
      {note}
    </SettingsRow>
  );
}

export function SettingsFields({
  keys,
  values,
  overrides,
  locked,
  workspace,
  people,
  onChange,
}: {
  keys: CommsSettingKey[];
  values: CommsSettings;
  overrides: Partial<CommsSettings>;
  locked: CommsSettingKey[];
  workspace: boolean;
  people: Person[];
  onChange: <K extends CommsSettingKey>(
    key: K,
    value: CommsSettings[K],
  ) => void;
}) {
  const linked = useCommsRead("settings-records", (client, signal) =>
    complete((offset) =>
      client.listLinkedRecords({ limit: 100, offset }, { signal }),
    ),
  );
  const records = [
    ...new Map(
      (linked.data ?? [])
        .filter((record) => record.state === "available")
        .map((record) => [record.record_id, record]),
    ).values(),
  ];
  return (
    <FieldGroup className="gap-2">
      {keys.map((key) => {
        const disabled = !workspace && locked.includes(key);
        const override = Object.hasOwn(overrides, key);
        const statusNote = disabled
          ? "Locked by workspace"
          : override
            ? "Customized here"
            : undefined;
        return (
          <SettingFieldRow
            key={key}
            settingKey={key}
            value={values[key]}
            label={SETTINGS_LABELS[key]}
            hint={hints[key]}
            statusNote={statusNote}
            disabled={disabled}
            people={people}
            records={records}
            onChange={onChange}
          />
        );
      })}
    </FieldGroup>
  );
}

export function SettingsLocks({
  keys,
  locked,
  onLock,
}: {
  keys: CommsSettingKey[];
  locked: CommsSettingKey[];
  onLock: (key: CommsSettingKey, value: boolean) => void;
}) {
  return (
    <FieldSet className="gap-1">
      <FieldLegend className="text-muted-foreground mb-1 text-xs font-medium">
        Workspace locks
      </FieldLegend>
      {keys
        .filter((key) => key !== "dmRule")
        .map((key) => (
          <SettingsSwitchRow
            key={key}
            label={`Lock ${SETTINGS_LABELS[key].replace(/^Lock /, "")} for categories and channels`}
            checked={locked.includes(key)}
            onCheckedChange={(value) => onLock(key, value)}
          />
        ))}
    </FieldSet>
  );
}
