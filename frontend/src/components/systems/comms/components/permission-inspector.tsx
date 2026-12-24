"use client";
import { useId, useState } from "react";
import { ReadError } from "@/components/ui/read-error";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Alert } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { FieldGroup } from "@/components/ui/field";
import { SettingsRow } from "@/components/ui/settings-row";
import { cn } from "@/lib/utils";
import type { Person } from "../../shared/data/sample-people";
import { Action } from "../../shared/components/ui";
import { ConfigurationFrame } from "./configuration-frame";
import { SettingsSwitchRow } from "./settings-fields";
import type { Channel } from "../domain/view-model";
import type * as C from "../contract/types";
import {
  capabilitySchema,
  capabilityDefaults,
  capabilityGroupScopes,
  everyoneCapabilitySchema,
  lockableCapabilitySchema,
} from "../contract/schemas";
import { useCommsClient } from "../state/client-context";
import { useCommsRead } from "../state/runtime";

export const PERMISSION_LABELS: Record<C.Capability, string> = {
  react: "Add reactions",
  reply: "Reply to messages",
  createThread: "Create threads",
  attachFiles: "Attach files",
  linkRecords: "Link records",
  mentionChannel: "Mention channel and here",
  pin: "Pin messages",
  manageThreads: "Manage threads",
  deleteOthersMessages: "Delete other people’s messages",
  moderate: "Moderate conversations",
  manageChannel: "Manage channel",
  createChannel: "Create channels",
  manageWorkspace: "Manage workspace",
};
export function PermissionFields({
  value,
  scope,
  locked,
  search,
  modifiedOnly,
  onChange,
  onLock,
}: {
  value: C.CapabilityConfiguration;
  scope: C.SettingsScope;
  locked: C.Capability[];
  search: string;
  modifiedOnly: boolean;
  onChange: (value: C.CapabilityConfiguration) => void;
  onLock: (key: C.Capability, value: boolean) => void;
}) {
  const { groups } = useCommsClient();
  const [subject, setSubject] = useState("everyone");
  const idPrefix = useId();
  const subjectId = `${idPrefix}-subject`;
  const capabilities = capabilitySchema.options.filter(
    (key) =>
      PERMISSION_LABELS[key].toLowerCase().includes(search.toLowerCase()) &&
      (!modifiedOnly || subject === "everyone"
        ? !modifiedOnly || Object.hasOwn(value.everyone, key)
        : value.group_grants.some(
            (row) => row.group_id === subject && row.capability === key,
          )),
  );
  return (
    <FieldGroup className="gap-2">
      <p className="text-muted-foreground max-w-md text-xs">
        Groups add capabilities. There are no person grants or deny rules.
        Guests remain read-only.
      </p>
      <SettingsRow label="Capabilities for" htmlFor={subjectId}>
        <NativeSelect
          id={subjectId}
          className="w-full"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        >
          <NativeSelectOption value="everyone">Everyone</NativeSelectOption>
          {groups.map((group) => (
            <NativeSelectOption key={group.id} value={group.id}>
              {group.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </SettingsRow>
      {!capabilities.length && (
        <p className="text-muted-foreground text-sm">
          No matching capabilities for{" "}
          {groups.find((group) => group.id === subject)?.name ?? "Everyone"}.
        </p>
      )}
      {capabilities.map((capability) => {
        const everyone = everyoneCapabilitySchema.safeParse(capability);
        const grantable = capabilityGroupScopes[capability].includes(
          scope.kind,
        );
        const disabled =
          scope.kind !== "workspace" && locked.includes(capability);
        const controlId = `${idPrefix}-${capability}`;
        return (
          <div key={capability} className="flex flex-col gap-1">
            {subject === "everyone" && everyone.success ? (
              <SettingsRow
                label={PERMISSION_LABELS[capability]}
                htmlFor={controlId}
                className={cn(disabled && "opacity-60")}
              >
                <NativeSelect
                  id={controlId}
                  className="w-full"
                  disabled={disabled}
                  value={
                    value.everyone[everyone.data] === undefined
                      ? "inherit"
                      : value.everyone[everyone.data]
                        ? "enabled"
                        : "disabled"
                  }
                  onChange={(event) => {
                    const next = { ...value.everyone };
                    if (event.target.value === "inherit")
                      delete next[everyone.data];
                    else next[everyone.data] = event.target.value === "enabled";
                    onChange({ ...value, everyone: next });
                  }}
                >
                  <NativeSelectOption value="inherit">
                    Inherit
                  </NativeSelectOption>
                  <NativeSelectOption value="enabled">
                    Enabled
                  </NativeSelectOption>
                  <NativeSelectOption value="disabled">
                    Disabled
                  </NativeSelectOption>
                </NativeSelect>
                {disabled && (
                  <p className="text-muted-foreground text-xs">
                    Locked by workspace
                  </p>
                )}
              </SettingsRow>
            ) : subject !== "everyone" && grantable ? (
              <div className="flex flex-col">
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm xl:min-h-8">
                  <Checkbox
                    checked={value.group_grants.some(
                      (row) =>
                        row.group_id === subject &&
                        row.capability === capability,
                    )}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      onChange({
                        ...value,
                        group_grants: [
                          ...value.group_grants.filter(
                            (row) =>
                              row.group_id !== subject ||
                              row.capability !== capability,
                          ),
                          ...(checked
                            ? [{ group_id: subject, capability }]
                            : []),
                        ],
                      })
                    }
                  />
                  <span>{PERMISSION_LABELS[capability]}</span>
                </label>
                {disabled && (
                  <p className="text-muted-foreground text-xs">
                    Locked by workspace
                  </p>
                )}
              </div>
            ) : (
              <SettingsRow
                label={PERMISSION_LABELS[capability]}
                className={cn(disabled && "opacity-60")}
              >
                <p className="text-muted-foreground flex min-h-11 items-center text-xs xl:min-h-8">
                  Default: {capabilityDefaults[capability].replaceAll("_", " ")}
                  . Not grantable here.
                </p>
                {disabled && (
                  <p className="text-muted-foreground text-xs">
                    Locked by workspace
                  </p>
                )}
              </SettingsRow>
            )}
            {scope.kind === "workspace" &&
              lockableCapabilitySchema.safeParse(capability).success && (
                <SettingsSwitchRow
                  label={`Lock ${PERMISSION_LABELS[capability]} for categories and channels`}
                  checked={locked.includes(capability)}
                  onCheckedChange={(checked) => onLock(capability, checked)}
                />
              )}
          </div>
        );
      })}
    </FieldGroup>
  );
}

export function PermissionInspector({
  channel,
  channels,
  people,
  opener,
  onBack,
}: {
  channel?: Channel;
  channels: Channel[];
  people: Person[];
  opener: HTMLElement | null;
  onBack: () => void;
}) {
  const { client } = useCommsClient();
  const [personId, setPersonId] = useState(client?.context.user_id ?? "");
  const [channelId, setChannelId] = useState(
    channel?.id ?? channels[0]?.id ?? "",
  );
  const personFieldId = useId();
  const channelFieldId = useId();
  const resource = useCommsRead(
    `inspect:${channelId}:${personId}`,
    (client, signal) => client.checkPerson(channelId, personId, { signal }),
  );
  return (
    <ConfigurationFrame
      title="Effective access"
      description="Check saved access for one person. Unsaved changes do not change their permissions."
      closeLabel="Back to settings"
      opener={opener}
      onClose={onBack}
      className="h-[min(640px,90dvh)] max-w-[860px] [--row-label:176px]"
      footer={
        <Action type="button" onClick={onBack}>
          Back to settings
        </Action>
      }
    >
      <FieldGroup className="gap-3 p-5 sm:p-6">
        <SettingsRow label="Check access for" htmlFor={personFieldId}>
          <NativeSelect
            id={personFieldId}
            className="w-full"
            value={personId}
            onChange={(event) => setPersonId(event.target.value)}
          >
            {people.map((person) => (
              <NativeSelectOption key={person.id} value={person.id}>
                {person.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingsRow>
        {!channel && (
          <SettingsRow label="Inspect channel" htmlFor={channelFieldId}>
            <NativeSelect
              id={channelFieldId}
              className="w-full"
              value={channelId}
              onChange={(event) => setChannelId(event.target.value)}
            >
              {channels.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  #{item.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </SettingsRow>
        )}
        {resource.error && (
          <ReadError
            message="Access could not be checked."
            reference={resource.reference}
            onRetry={resource.reload}
          />
        )}
        {resource.data && (
          <>
            <Alert className="py-2">
              Conversation access: {resource.data.conversation_level}.
              Membership: {resource.data.membership_role}.
            </Alert>
            <ul
              aria-label="Effective permissions"
              className="bg-popover rounded-container divide-y overflow-hidden border shadow-xs"
            >
              {capabilitySchema.options.map((capability) => {
                const decision = resource.data!.capabilities[capability];
                const source = decision.source;
                const scopePlace =
                  source.kind === "group_grant" || source.kind === "everyone"
                    ? source.scope.kind === "workspace"
                      ? "the workspace"
                      : source.scope.kind === "category"
                        ? "the category"
                        : "this channel"
                    : "";
                const reason =
                  source.kind === "guest_cap"
                    ? "Guests are read-only; group grants cannot enable writing."
                    : source.kind === "admin"
                      ? "Organization administrators manage settings in this organization."
                      : source.kind === "manager"
                        ? `Conversation manager: ${source.reason.replaceAll("_", " ")}.`
                        : source.kind === "default"
                          ? `Default for ${source.basis.replaceAll("_", " ")}.`
                          : source.kind === "group_grant"
                            ? `${source.group_name} · Turned on by a group grant in ${scopePlace}.`
                            : source.kind === "workspace_lock"
                              ? "The workspace lock fixes the inherited capability value."
                              : source.kind === "everyone"
                                ? `Everyone setting in ${scopePlace} sets this to ${source.enabled ? "allowed" : "denied"}.`
                                : source.kind === "department_manager"
                                  ? "Department management grants this for that department's channels."
                                  : source.reason.replaceAll("_", " ");
                return (
                  <li
                    key={capability}
                    className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 xl:flex xl:min-h-8 xl:flex-nowrap xl:py-1"
                  >
                    <span className="min-w-0 text-sm font-medium xl:w-60 xl:shrink-0">
                      {PERMISSION_LABELS[capability]}
                    </span>
                    <Badge
                      variant={decision.allowed ? "secondary" : "outline"}
                      className={cn(
                        "shrink-0 justify-self-end xl:order-last",
                        decision.allowed && "bg-accent",
                      )}
                    >
                      {decision.allowed ? "Allowed" : "Denied"}
                    </Badge>
                    <span className="text-muted-foreground col-span-2 min-w-0 text-xs xl:flex-1">
                      {reason}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </FieldGroup>
    </ConfigurationFrame>
  );
}
