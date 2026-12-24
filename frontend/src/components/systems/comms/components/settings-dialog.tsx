"use client";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { useNotificationPermission } from "../state/use-notification-permission";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FieldGroup } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Alert } from "@/components/ui/alert";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import type { Person, Role } from "../../shared/data/sample-people";
import { useVerifiedWorkspaceUserId } from "../../shared/runtime/workspace-identity";
import { Action } from "../../shared/components/ui";
import type { Category, Channel } from "../domain/view-model";
import type * as C from "../contract/types";
import {
  capabilitySchema,
  lockableCapabilitySchema,
} from "../contract/schemas";
import { ConfigurationFrame } from "./configuration-frame";
import { useCommsConfiguration } from "../state/configuration-state";
import { useConversationDetail } from "../state/use-conversation-detail";
import { useVisiblePeople } from "../state/use-visible-people";
import { useCommsClient } from "../state/client-context";
import {
  wirePreferences,
  wireScope,
  wireSettingKey,
  wireSettings,
} from "../state/settings-wire";
import {
  DEFAULT_COMMS_PREFERENCES,
  getCommsScope,
  resolveCommsSettings,
  type CommsScope,
  type CommsSettingKey,
  type CommsSettings,
} from "../domain/configuration";
import {
  PersonalFields,
  PERSONAL_ADVANCED_KEYS,
} from "./settings-personal-fields";
import { SettingsAdvanced } from "./settings-advanced";
import { MembershipPreview, NotificationPreview } from "./settings-previews";
import { changed, cleanSettings, settingsError } from "./settings-draft";
import {
  SettingsFields,
  SettingsLocks,
  SETTINGS_LABELS,
  SETTINGS_SECTIONS,
} from "./settings-fields";
import {
  PERMISSION_LABELS,
  PermissionFields,
  PermissionInspector,
} from "./permission-inspector";
import { AccessSummary } from "./channel-scope";
import { AccessGrantsEditor } from "./access-grants";
import {
  ConfirmActionDialog,
  type ConfirmActionRequest,
} from "./confirm-action-dialog";
import {
  CommsAccessSkeleton,
  CommsAppearanceSkeleton,
} from "./comms-loading-panels";
import {
  messageFromCommsError,
  useCommsCommands,
  useCommsRead,
} from "../state/runtime";
import { useErrorText } from "@/lib/use-error-text";
import { apiErrorReference } from "@/lib/api-errors";

export interface CommsSettingsDialogProps {
  scope: CommsScope | "personal";
  channels: Channel[];
  categories: Category[];
  /** Defaults to everyone in the viewer's conversations, read on open. */
  people?: Person[];
  roles: Role[];
  opener: HTMLElement | null;
  onClose: () => void;
  title?: string;
  overview?: ReactNode;
  overviewAdvanced?: ReactNode;
  advancedMetadataCount?: number;
  additionalDirty?: boolean;
  onBeforeSave?: () => boolean | Promise<boolean>;
  onSaveMetadata?: (
    accepted: (scope: CommsScope) => void,
  ) => Promise<CommsScope>;
  onAfterSave?: () => void;
  saveLabel?: string;
  /** A channel draft that does not exist yet: nothing to list or check. */
  unsavedChannel?: boolean;
  initialSubject?: string;
  initialTab?: string;
}

/**
 * What the settings dialog shows while admission, locks or the baseline are
 * still read: the real frame (title, search, section tabs) with every
 * control inert, and data-shaped placeholders only where fetched values or
 * rows will land. The editor draft renders for real but inert: its labels
 * are static and its values are the local draft.
 */
const SETTINGS_DIALOG_CLASS =
  "h-[min(640px,90dvh)] max-w-[860px] [--row-label:176px]";
const CREATE_DIALOG_CLASS =
  "h-auto max-h-[90dvh] max-w-[560px] [--row-label:176px]";

function SettingsLoadingPanel({
  personal,
  initialTab,
  overview,
}: {
  personal: boolean;
  initialTab?: string;
  overview?: ReactNode;
}) {
  const searchId = useId();
  const selectId = useId();
  const sections = personal
    ? [
        { id: "appearance", label: "Appearance" },
        { id: "notifications", label: "Notifications" },
        { id: "navigation", label: "Navigation & panels" },
        { id: "shortcuts", label: "Shortcuts" },
      ]
    : [...SETTINGS_SECTIONS, { id: "permissions", label: "Access" }];
  const section =
    initialTab === "permissions"
      ? "permissions"
      : (initialTab ?? (personal ? "appearance" : "overview"));
  const current = SETTINGS_SECTIONS.find((item) => item.id === section);
  return (
    <>
      <span role="status" className="sr-only">
        Loading settings data…
      </span>
      <Tabs
        value={section}
        onValueChange={() => undefined}
        className="min-h-0 flex-1 gap-0 md:grid md:grid-cols-[200px_minmax(0,1fr)] md:overflow-hidden"
      >
        <div className="flex shrink-0 flex-col gap-2 border-b p-3 md:min-h-0 md:overflow-y-auto md:border-r md:border-b-0">
          <div className="min-w-0">
            <label htmlFor={searchId} className="sr-only">
              Search settings
            </label>
            <Input
              id={searchId}
              type="search"
              value=""
              placeholder="Find a setting…"
              disabled
              onChange={() => undefined}
            />
          </div>
          <div className="flex items-center gap-3 md:hidden">
            <div className="min-w-0 flex-1">
              <label htmlFor={selectId} className="sr-only">
                Settings section
              </label>
              <NativeSelect
                id={selectId}
                className="w-full"
                value={section}
                disabled
                onChange={() => undefined}
              >
                {sections.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    {item.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <label className="text-muted-foreground flex min-h-11 shrink-0 items-center gap-2 text-sm">
              <Checkbox checked={false} disabled />
              <span>Modified only</span>
            </label>
          </div>
          <TabsList
            aria-label="Settings sections"
            className="hidden w-full max-w-full flex-col items-stretch justify-start bg-transparent p-0 shadow-none md:flex"
          >
            {sections.map((item) => (
              <TabsTrigger
                key={item.id}
                value={item.id}
                disabled
                className="w-full shrink-0 justify-start whitespace-nowrap md:whitespace-normal"
              >
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <label className="text-muted-foreground mt-auto hidden min-h-11 items-center gap-2 pt-2 text-sm md:flex xl:min-h-8">
            <Checkbox checked={false} disabled />
            <span>Modified only</span>
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
          {overview ? (
            <div inert>{overview}</div>
          ) : section === "permissions" && !personal ? (
            <CommsAccessSkeleton />
          ) : section === "appearance" && personal ? (
            <>
              <h3 className="text-sm font-semibold">Appearance</h3>
              <div className="mt-3">
                <CommsAppearanceSkeleton />
              </div>
            </>
          ) : (
            <>
              <h3 className="text-sm font-semibold">
                {sections.find((item) => item.id === section)?.label ??
                  "Settings"}
              </h3>
              {current && (
                <p className="text-muted-foreground mt-1 text-xs">
                  {current.description}
                </p>
              )}
            </>
          )}
        </div>
      </Tabs>
    </>
  );
}

export function CommsSettingsDialog(props: CommsSettingsDialogProps) {
  const { requestCatalog, retryCatalog, catalogStatus, catalogReference } =
    useCommsClient();
  const personal = props.scope === "personal";
  const target: CommsScope =
    props.scope === "personal"
      ? { kind: "workspace", id: "workspace" }
      : props.scope;
  const [initialLocks, setInitialLocks] = useState<C.Capability[] | null>(null);
  // People pickers (restricted people, roles, the permission inspector) read
  // everyone in the viewer's conversations only once this dialog opens.
  const visiblePeople = useVisiblePeople(!personal && !props.people);
  // A channel's baseline is its own settings, read here when the channel is
  // not open; an empty baseline could reset settings it never showed.
  const existingChannel =
    !personal && target.kind === "channel" && !props.unsavedChannel;
  const detail = useConversationDetail(existingChannel ? target.id : undefined);
  const [loadedConfig] = useCommsConfiguration();
  const baselineReady = !existingChannel || !!loadedConfig.channels[target.id];
  const admission = useCommsRead(
    `settings-admission:${personal ? "personal" : `${target.kind}:${target.id}`}`,
    async (client, signal) => {
      if (personal || props.onSaveMetadata || target.kind === "category")
        return true;
      return target.kind === "channel"
        ? (await client.getCapabilities(target.id, { signal })).capabilities
            .manageChannel.allowed
        : (
            await client.getChannelCreationCheck(
              { kind: "workspace" },
              { signal },
            )
          ).membership_role === "admin";
    },
  );
  const locks = useCommsRead(
    "capability-locks",
    (client, signal) => client.getCapabilityLocks({ signal }),
    !personal && admission.data === true && initialLocks === null,
  );
  useEffect(() => {
    if (!personal && admission.data && initialLocks === null)
      requestCatalog?.();
  }, [personal, admission.data, initialLocks, requestCatalog]);
  useLayoutEffect(() => {
    if (initialLocks !== null || !admission.data) return;
    if (personal) setInitialLocks([]);
    else if (
      locks.data &&
      (catalogStatus === undefined || catalogStatus === "ready")
    )
      setInitialLocks(locks.data.data.capabilities);
  }, [initialLocks, admission.data, personal, locks.data, catalogStatus]);
  if (initialLocks === null || !baselineReady) {
    const error =
      admission.error ||
      locks.error ||
      catalogStatus === "error" ||
      (existingChannel && detail.isError);
    const errorReference = admission.error
      ? admission.reference
      : locks.error
        ? locks.reference
        : catalogStatus === "error"
          ? catalogReference
          : existingChannel && detail.isError
            ? apiErrorReference(detail.error)
            : undefined;
    const basicLoading = Boolean(props.unsavedChannel && props.overview);
    return (
      <ConfigurationFrame
        title={
          props.title ??
          (personal
            ? "My preferences"
            : target.kind === "workspace"
              ? "Workspace settings"
              : `${target.kind === "channel" ? "Channel" : "Category"} settings`)
        }
        opener={props.opener}
        onClose={props.onClose}
        scroll={basicLoading || Boolean(error) || admission.data === false}
        className={basicLoading ? CREATE_DIALOG_CLASS : SETTINGS_DIALOG_CLASS}
      >
        {error || admission.data === false ? (
          <div className="p-5">
            <Alert
              role="alert"
              variant="destructive"
              reference={error ? errorReference : undefined}
            >
              {error
                ? "Settings data could not be loaded. Try again."
                : "You cannot manage these settings."}
            </Alert>
            {error && (
              <Action
                onClick={() => {
                  admission.reload();
                  if (detail.isError) void detail.refetch();
                  if (!personal && admission.data) {
                    if (locks.error) locks.reload();
                    if (catalogStatus === "error") retryCatalog?.();
                  }
                }}
              >
                Try again
              </Action>
            )}
          </div>
        ) : props.overview && props.unsavedChannel ? (
          <div className="px-5 py-4 sm:px-6">
            <span role="status" className="sr-only">
              Loading settings data…
            </span>
            <div inert>{props.overview}</div>
          </div>
        ) : (
          <SettingsLoadingPanel
            personal={personal}
            initialTab={props.initialTab}
            overview={props.overview}
          />
        )}
      </ConfigurationFrame>
    );
  }
  return (
    <LoadedCommsSettingsDialog
      {...props}
      people={props.people ?? visiblePeople}
      admission={admission}
      initialCapabilityLocks={initialLocks}
    />
  );
}

function LoadedCommsSettingsDialog({
  scope,
  channels,
  categories,
  people,
  opener,
  onClose,
  title,
  overview,
  overviewAdvanced,
  advancedMetadataCount = 0,
  additionalDirty = false,
  onBeforeSave,
  onSaveMetadata,
  onAfterSave,
  saveLabel,
  unsavedChannel,
  initialTab,
  admission,
  initialCapabilityLocks,
}: CommsSettingsDialogProps & {
  admission: ReturnType<typeof useCommsRead<boolean>>;
  initialCapabilityLocks: C.Capability[];
  people: Person[];
}) {
  const userId = useVerifiedWorkspaceUserId();
  const region = useWorkspaceDisplayRegion();
  const browserPermission = useNotificationPermission();
  const { client, live } = useCommsClient();
  const { run } = useCommsCommands();
  const [config] = useCommsConfiguration();
  const personal = scope === "personal";
  const target: CommsScope = personal
    ? { kind: "workspace", id: "workspace" }
    : scope;
  const [baseline] = useState(() =>
    structuredClone(getCommsScope(config, target)),
  );
  const [draft, setDraft] = useState(baseline);
  const [initialPreferences] = useState(() =>
    structuredClone(config.preferences[userId] ?? DEFAULT_COMMS_PREFERENCES),
  );
  const [preferences, setPreferences] = useState(initialPreferences);
  const [initialLocks] = useState({
    settings: config.lockedSettings,
    capabilities: initialCapabilityLocks,
  });
  const [lockedSettings, setLockedSettings] = useState(initialLocks.settings);
  const [lockedCapabilities, setLockedCapabilities] = useState(
    initialLocks.capabilities,
  );
  const confirmed = useRef(structuredClone(baseline));
  const confirmedPersonal = useRef(structuredClone(initialPreferences));
  const confirmedLocks = useRef(structuredClone(initialLocks));
  const savedTarget = useRef(target);
  const savedAnything = useRef(false);
  const [query, setQuery] = useState("");
  const [section, setSection] = useState(
    initialTab === "permissions"
      ? "permissions"
      : (initialTab ?? (personal ? "appearance" : "overview")),
  );
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [inspect, setInspect] = useState(false);
  const [notificationPreview, setNotificationPreview] = useState(false);
  const [confirmReset, setConfirmReset] = useState<ConfirmActionRequest | null>(
    null,
  );
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [memberRoles, setMemberRoles] = useState<
    Record<string, "member" | "manager">
  >({});
  const confirmedRoles = useRef<Record<string, "member" | "manager">>({});
  const [verticalTabs, setVerticalTabs] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const searchInputId = useId();
  const sectionSelectId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    if (showMore) searchInputRef.current?.focus();
  }, [showMore]);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setVerticalTabs(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const channel =
    target.kind === "channel"
      ? channels.find((item) => item.id === target.id)
      : undefined;
  const category =
    target.kind === "category"
      ? categories.find((item) => item.id === target.id)
      : undefined;
  // D45: only department channels and department categories take grants.
  const accessTarget =
    channel?.scope === "department" && channel.departmentId
      ? {
          kind: "channel" as const,
          departmentId: channel.departmentId,
          categoryName: categories.find(
            (item) => item.id === channel.categoryId,
          )?.name,
        }
      : category?.departmentId
        ? {
            kind: "category" as const,
            departmentId: category.departmentId,
            categoryName: undefined,
          }
        : null;
  const resolved =
    target.kind === "category"
      ? (config.resolved[`category:${target.id}`] ??
        resolveCommsSettings(config))
      : resolveCommsSettings(config, channel);
  const overrides = personal ? preferences.settings : draft.settings;
  const values = {
    ...resolved.values,
    ...Object.fromEntries(
      Object.entries(overrides).filter(
        ([key]) =>
          (target.kind === "workspace" && !personal) ||
          !lockedSettings.includes(key as CommsSettingKey),
      ),
    ),
  };
  const dirty =
    additionalDirty ||
    Object.keys(memberRoles).length > 0 ||
    (personal
      ? changed(initialPreferences, preferences)
      : changed(baseline, draft) ||
        changed(initialLocks.settings, lockedSettings) ||
        changed(initialLocks.capabilities, lockedCapabilities));
  const currentLabel = personal
    ? "My preferences"
    : target.kind === "workspace"
      ? "Workspace settings"
      : `${target.kind === "channel" ? "Channel" : "Category"} settings`;
  function changeSetting<K extends CommsSettingKey>(
    key: K,
    value: CommsSettings[K],
  ) {
    if (personal && key === "desktopNotifications" && value === true)
      void browserPermission.request();
    if (personal)
      setPreferences((current) => ({
        ...current,
        settings: { ...current.settings, [key]: value },
      }));
    else
      setDraft((current) => ({
        ...current,
        settings: { ...current.settings, [key]: value },
      }));
  }
  function resetDefaults() {
    setError("");
    if (personal) setPreferences(structuredClone(DEFAULT_COMMS_PREFERENCES));
    else {
      setDraft({
        settings: {},
        capabilities: {
          scope: wireScope(target),
          everyone: {},
          group_grants: [],
        },
      });
      if (target.kind === "workspace") {
        setLockedSettings([]);
        setLockedCapabilities([]);
      }
    }
  }
  async function save() {
    const cleaned = cleanSettings(overrides);
    const invalid = settingsError({ ...values, ...cleaned });
    if (invalid) {
      setError(invalid);
      return false;
    }
    if (personal) {
      const shortcuts = Object.values(preferences.shortcuts)
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      if (new Set(shortcuts).size !== shortcuts.length) {
        setError("Each keyboard shortcut must be unique.");
        setSection("shortcuts");
        return false;
      }
    }
    if (onBeforeSave && !(await onBeforeSave())) {
      setSection("overview");
      setQuery("");
      return false;
    }
    if (!client) {
      setError("Your organization must be verified before saving.");
      return false;
    }
    try {
      await run(
        "settings:save",
        async () => {
          if (onSaveMetadata)
            savedTarget.current = await onSaveMetadata((accepted) => {
              savedTarget.current = accepted;
              savedAnything.current = true;
            });
          if (personal) {
            const desired = { ...preferences, settings: cleaned };
            if (
              changed(
                wirePreferences(confirmedPersonal.current),
                wirePreferences(desired),
              )
            ) {
              const current = await client.getPersonalPreferences();
              await client.setPersonalPreferences(wirePreferences(desired), {
                if_match: current.etag,
              });
              confirmedPersonal.current = {
                ...desired,
                favorites: confirmedPersonal.current.favorites,
                hiddenChannels: confirmedPersonal.current.hiddenChannels,
              };
              savedAnything.current = true;
            }
            for (const id of new Set([
              ...confirmedPersonal.current.favorites,
              ...preferences.favorites,
              ...confirmedPersonal.current.hiddenChannels,
              ...preferences.hiddenChannels,
            ])) {
              const starred = preferences.favorites.includes(id),
                hidden = preferences.hiddenChannels.includes(id);
              if (
                confirmedPersonal.current.favorites.includes(id) === starred &&
                confirmedPersonal.current.hiddenChannels.includes(id) === hidden
              )
                continue;
              const current = await client.getMemberPreferences(id);
              await client.updateMemberPreferences(
                id,
                { starred, hidden },
                { if_match: current.etag },
              );
              for (const [key, enabled] of [
                ["favorites", starred],
                ["hiddenChannels", hidden],
              ] as const)
                confirmedPersonal.current[key] = enabled
                  ? [...new Set([...confirmedPersonal.current[key], id])]
                  : confirmedPersonal.current[key].filter(
                      (item) => item !== id,
                    );
              savedAnything.current = true;
            }
          } else {
            const actualScope = wireScope(savedTarget.current);
            if (actualScope.kind === "channel")
              for (const [userId, role] of Object.entries(memberRoles)) {
                if (confirmedRoles.current[userId] === role) continue;
                const current = await client.getConversation(actualScope.id);
                await client.setMemberRole(
                  actualScope.id,
                  userId,
                  { role },
                  { if_match: current.etag },
                );
                confirmedRoles.current[userId] = role;
                savedAnything.current = true;
              }
            const removed = Object.keys(confirmed.current.settings).filter(
              (key) => key !== "dmRule" && !Object.hasOwn(cleaned, key),
            );
            let current = await client.getSettings(actualScope);
            if (removed.length) {
              current = await client.resetSettings(
                actualScope,
                { keys: removed.map(wireSettingKey) },
                { if_match: current.etag },
              );
              for (const key of removed)
                delete confirmed.current.settings[key as CommsSettingKey];
              savedAnything.current = true;
            }
            const remaining = Object.fromEntries(
              Object.entries(cleaned).filter(
                ([key, value]) =>
                  key !== "dmRule" &&
                  changed(
                    value,
                    confirmed.current.settings[key as CommsSettingKey],
                  ),
              ),
            );
            if (Object.keys(remaining).length) {
              await client.updateSettings(
                actualScope,
                wireSettings(remaining),
                {
                  if_match: current.etag,
                },
              );
              confirmed.current.settings = {
                ...confirmed.current.settings,
                ...remaining,
              };
              savedAnything.current = true;
            }
            if (
              actualScope.kind === "workspace" &&
              changed(confirmed.current.settings.dmRule, cleaned.dmRule)
            ) {
              const policy = await client.getDirectPolicy();
              await client.setDirectPolicy(
                { dm_rule: cleaned.dmRule ?? "everyone" },
                { if_match: policy.etag },
              );
              confirmed.current.settings.dmRule = cleaned.dmRule;
              savedAnything.current = true;
            }
            const before = confirmed.current.capabilities,
              wanted = draft.capabilities;
            if (
              changed(before.everyone, wanted.everyone) ||
              changed(before.group_grants, wanted.group_grants)
            ) {
              const current =
                await client.getCapabilityConfiguration(actualScope);
              const everyone = { ...current.data.everyone };
              for (const key of new Set([
                ...Object.keys(before.everyone),
                ...Object.keys(wanted.everyone),
              ]) as Set<keyof C.CapabilityConfiguration["everyone"]>) {
                if (!changed(before.everyone[key], wanted.everyone[key]))
                  continue;
                if (Object.hasOwn(wanted.everyone, key))
                  everyone[key] = wanted.everyone[key];
                else delete everyone[key];
              }
              const identity = (
                row: C.CapabilityConfiguration["group_grants"][number],
              ) => `${row.group_id}:${row.capability}`;
              const removed = new Set(
                before.group_grants
                  .filter(
                    (row) =>
                      !wanted.group_grants.some(
                        (next) => identity(next) === identity(row),
                      ),
                  )
                  .map(identity),
              );
              const grants = current.data.group_grants.filter(
                (row) => !removed.has(identity(row)),
              );
              for (const row of wanted.group_grants)
                if (
                  !before.group_grants.some(
                    (old) => identity(old) === identity(row),
                  ) &&
                  !grants.some((old) => identity(old) === identity(row))
                )
                  grants.push(row);
              await client.setCapabilityConfiguration(
                { scope: actualScope, everyone, group_grants: grants },
                { if_match: current.etag },
              );
              confirmed.current.capabilities = structuredClone(wanted);
              savedAnything.current = true;
            }
            if (
              actualScope.kind === "workspace" &&
              changed(confirmedLocks.current.settings, lockedSettings)
            ) {
              const current = await client.getSettings(actualScope);
              await client.setSettingsLocks(
                { keys: lockedSettings.map(wireSettingKey) },
                { if_match: current.etag },
              );
              confirmedLocks.current.settings = [...lockedSettings];
              savedAnything.current = true;
            }
            if (
              actualScope.kind === "workspace" &&
              changed(confirmedLocks.current.capabilities, lockedCapabilities)
            ) {
              const current = await client.getCapabilityLocks();
              await client.setCapabilityLocks(
                {
                  capabilities: lockableCapabilitySchema
                    .array()
                    .parse(lockedCapabilities),
                },
                { if_match: current.etag },
              );
              confirmedLocks.current.capabilities = [...lockedCapabilities];
              savedAnything.current = true;
            }
          }
        },
        { hold: true },
      );
    } catch (failure) {
      try {
        if (personal) await client.getPersonalPreferences();
        else {
          await client.getSettings(wireScope(savedTarget.current));
          await client.getCapabilityConfiguration(
            wireScope(savedTarget.current),
          );
        }
      } catch {
        /* Readback failure retains the draft and never replays a write. */
      }
      setError(
        savedAnything.current
          ? "Some changes were saved. Your unsaved changes are still here. Review them and try again."
          : messageFromCommsError(failure, "Changes could not be saved."),
        failure,
      );
      return false;
    }
    // A created channel opens at once from the seeded bootstrap; the
    // follow-up read replaces the seed in the background.
    if (unsavedChannel) {
      onAfterSave?.();
      onClose();
      return true;
    }
    // Join the follow-up read that run() started, so the next dialog opens on
    // the saved locks instead of the previous read model. Joining never asks
    // for a second read.
    await live?.settled().catch(() => {});
    onAfterSave?.();
    onClose();
    return true;
  }
  if (inspect)
    return (
      <PermissionInspector
        channel={channel}
        channels={channels}
        people={people}
        opener={opener}
        onBack={() => setInspect(false)}
      />
    );
  const sections = personal
    ? [
        { id: "appearance", label: "Appearance" },
        { id: "notifications", label: "Notifications" },
        { id: "navigation", label: "Navigation & panels" },
        { id: "shortcuts", label: "Shortcuts" },
      ]
    : [...SETTINGS_SECTIONS, { id: "permissions", label: "Access" }];
  const search = query.trim().toLowerCase();
  function visibleKeys(keys: CommsSettingKey[]) {
    return keys.filter(
      (key) =>
        (key !== "dmRule" || (!personal && target.kind === "workspace")) &&
        (!search ||
          `${SETTINGS_LABELS[key]} ${key}`.toLowerCase().includes(search)) &&
        (!modifiedOnly ||
          Object.hasOwn(overrides, key) ||
          lockedSettings.includes(key)),
    );
  }
  function fields(keys: CommsSettingKey[]) {
    const visible = visibleKeys(keys);
    return visible.length ? (
      <SettingsFields
        keys={visible}
        values={values}
        overrides={overrides}
        locked={lockedSettings}
        workspace={!personal && target.kind === "workspace"}
        people={people}
        onChange={changeSetting}
      />
    ) : null;
  }
  const capabilities = (query: string) => (
    <PermissionFields
      value={draft.capabilities}
      scope={wireScope(target)}
      locked={lockedCapabilities}
      search={query}
      modifiedOnly={modifiedOnly}
      onChange={(capabilities) =>
        setDraft((current) => ({ ...current, capabilities }))
      }
      onLock={(capability, locked) =>
        setLockedCapabilities((current) =>
          locked
            ? [...new Set([...current, capability])]
            : current.filter((item) => item !== capability),
        )
      }
    />
  );
  if (!admission.data)
    return (
      <ConfigurationFrame
        title={title ?? currentLabel}
        opener={opener}
        onClose={onClose}
        className={SETTINGS_DIALOG_CLASS}
      >
        <div className="p-5">
          <Alert role={admission.status === "loading" ? "status" : "alert"}>
            {admission.status === "loading"
              ? "Checking settings access…"
              : "You cannot manage these settings."}
          </Alert>
          {admission.error && (
            <Action onClick={admission.reload}>Try again</Action>
          )}
        </div>
      </ConfigurationFrame>
    );
  const currentSection = SETTINGS_SECTIONS.find((item) => item.id === section);
  const searchableSections = personal
    ? SETTINGS_SECTIONS.filter((item) => item.id === "notifications")
    : SETTINGS_SECTIONS;
  const sectionKeys = search
    ? searchableSections.flatMap((item) => item.keys)
    : (currentSection?.keys ?? []);
  const commonKeys = search
    ? searchableSections.flatMap((item) => item.common)
    : (currentSection?.common ?? []);
  const advancedKeys = sectionKeys.filter((key) => !commonKeys.includes(key));
  const showPersonalFields =
    personal && (!!search || section !== "notifications");
  const advancedCount = showPersonalFields
    ? (search
        ? Object.values(PERSONAL_ADVANCED_KEYS).flat()
        : (PERSONAL_ADVANCED_KEYS[section] ?? [])
      ).filter((key) =>
        changed(preferences[key], DEFAULT_COMMS_PREFERENCES[key]),
      ).length +
      (search
        ? advancedKeys.filter((key) => Object.hasOwn(overrides, key)).length
        : 0)
    : new Set([
        ...advancedKeys.filter((key) => Object.hasOwn(overrides, key)),
        ...(!personal && target.kind === "workspace"
          ? sectionKeys.filter((key) => lockedSettings.includes(key))
          : []),
      ]).size;
  const capabilityCount = new Set([
    ...Object.keys(draft.capabilities.everyone),
    ...draft.capabilities.group_grants.map((grant) => grant.capability),
    ...lockedCapabilities,
  ]).size;
  const advanced = (children: ReactNode) => (
    <SettingsAdvanced
      searching={!!search}
      key={`${personal ? "personal" : target.kind}:${search ? "search" : section}`}
      storageKey={`slateops:comms:advanced:${client?.context.org_id}:${userId}:${personal ? "personal" : target.kind}:${search ? "search" : section}`}
      count={
        advancedCount +
        (!personal && (section === "permissions" || search)
          ? capabilityCount
          : 0) +
        (section === "overview" ? advancedMetadataCount : 0)
      }
    >
      {children}
    </SettingsAdvanced>
  );
  const basic = Boolean(unsavedChannel && !showMore);
  const sectionHasCommon =
    !!search ||
    personal ||
    (section === "overview"
      ? Boolean(overview)
      : section === "members"
        ? Boolean(channel)
        : section === "permissions"
          ? true
          : commonKeys.length > 0);
  const hasWorkspaceLocks =
    !personal &&
    target.kind === "workspace" &&
    visibleKeys(sectionKeys).some((key) => key !== "dmRule");
  const matchingCapabilities =
    !personal &&
    capabilitySchema.options.some(
      (key) =>
        PERMISSION_LABELS[key].toLowerCase().includes(search) &&
        (!modifiedOnly ||
          Object.hasOwn(draft.capabilities.everyone, key) ||
          draft.capabilities.group_grants.some(
            (grant) => grant.capability === key,
          )),
    );
  const hasAdvancedContent = search
    ? personal ||
      visibleKeys(advancedKeys).length > 0 ||
      hasWorkspaceLocks ||
      matchingCapabilities
    : personal
      ? true
      : section === "overview"
        ? Boolean(overviewAdvanced) || visibleKeys(advancedKeys).length > 0
        : section === "permissions"
          ? true
          : visibleKeys(advancedKeys).length > 0 || hasWorkspaceLocks;
  const advancedContent = (
    <>
      {showPersonalFields ? (
        <PersonalFields
          preferences={preferences}
          baseline={initialPreferences}
          setPreferences={setPreferences}
          section={search ? "all" : section}
          search={search}
          modifiedOnly={modifiedOnly}
          channels={channels}
          tier="advanced"
        />
      ) : (
        fields(advancedKeys)
      )}
      {personal && search && fields(advancedKeys)}
      {hasWorkspaceLocks && (
        <SettingsLocks
          keys={visibleKeys(sectionKeys)}
          locked={lockedSettings}
          onLock={(key, locked) =>
            setLockedSettings((current) =>
              locked
                ? [...new Set([...current, key])]
                : current.filter((item) => item !== key),
            )
          }
        />
      )}
      {!personal &&
        (search ? matchingCapabilities : section === "permissions") &&
        capabilities(search)}
      {!search && !personal && section === "overview" && overviewAdvanced}
    </>
  );
  return (
    <ConfigurationFrame
      title={title ?? currentLabel}
      description={
        personal
          ? "Make OpenComms comfortable for you. Shared rules still apply."
          : target.kind === "workspace"
            ? "Defaults for every category and channel. Categories and channels can change them unless you lock a setting."
            : target.kind === "category"
              ? "Defaults for the channels in this category."
              : channel?.name
                ? `Settings for #${channel.name} only.`
                : undefined
      }
      opener={opener}
      dirty={dirty}
      onClose={onClose}
      onSave={save}
      saveLabel={saveLabel}
      scroll={basic}
      className={basic ? CREATE_DIALOG_CLASS : SETTINGS_DIALOG_CLASS}
      footer={
        basic ? (
          <Action
            key="more-settings"
            type="button"
            className="mr-auto"
            onClick={() => setShowMore(true)}
          >
            More settings
          </Action>
        ) : (
          <Action
            key="reset-to-default"
            type="button"
            className="mr-auto"
            onClick={(event) =>
              setConfirmReset({
                title: `Reset ${personal ? "preferences" : `${target.kind} settings`}?`,
                description: `This clears every section of this dialog back to its default. Nothing is saved until you select ${saveLabel ?? "Save changes"}.`,
                confirmLabel: "Reset to default",
                onConfirm: resetDefaults,
                opener: event.currentTarget,
              })
            }
          >
            Reset to default
          </Action>
        )
      }
    >
      {basic ? (
        <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
          {error && (
            <div ref={errorRef} tabIndex={-1} className="outline-none">
              <Alert
                role="alert"
                variant="destructive"
                reference={errorFailure?.reference}
              >
                {error}
              </Alert>
            </div>
          )}
          {overview}
        </div>
      ) : (
        <Tabs
          orientation={verticalTabs ? "vertical" : "horizontal"}
          value={search ? "search" : section}
          onValueChange={(value) => setSection(String(value))}
          className="min-h-0 flex-1 gap-0 md:grid md:grid-cols-[200px_minmax(0,1fr)] md:overflow-hidden"
        >
          <div className="flex shrink-0 flex-col gap-2 border-b p-3 md:min-h-0 md:overflow-y-auto md:border-r md:border-b-0">
            <div className="min-w-0">
              <label htmlFor={searchInputId} className="sr-only">
                Search settings
              </label>
              <Input
                ref={searchInputRef}
                id={searchInputId}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a setting…"
              />
            </div>
            {!verticalTabs ? (
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <label htmlFor={sectionSelectId} className="sr-only">
                    Settings section
                  </label>
                  <NativeSelect
                    id={sectionSelectId}
                    className="w-full"
                    value={section}
                    onChange={(event) => {
                      setSection(event.target.value);
                      setQuery("");
                    }}
                  >
                    {sections.map((item) => (
                      <NativeSelectOption key={item.id} value={item.id}>
                        {item.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
                <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={modifiedOnly}
                    onCheckedChange={setModifiedOnly}
                  />
                  <span>Modified only</span>
                </label>
              </div>
            ) : (
              <>
                <TabsList
                  aria-label="Settings sections"
                  className="flex w-full max-w-full flex-col items-stretch justify-start bg-transparent p-0 shadow-none"
                >
                  {sections.map((item) => (
                    <TabsTrigger
                      key={item.id}
                      value={item.id}
                      type="button"
                      onClick={() => setQuery("")}
                      className="w-full shrink-0 justify-start whitespace-nowrap md:whitespace-normal"
                    >
                      {item.label}
                    </TabsTrigger>
                  ))}
                  {search && (
                    <TabsTrigger value="search" className="sr-only">
                      Search results
                    </TabsTrigger>
                  )}
                </TabsList>
                <label className="mt-auto flex min-h-11 cursor-pointer items-center gap-2 pt-2 text-sm xl:min-h-8">
                  <Checkbox
                    checked={modifiedOnly}
                    onCheckedChange={setModifiedOnly}
                  />
                  <span>Modified only</span>
                </label>
              </>
            )}
          </div>
          <ScrollArea className="min-h-0 flex-1 overflow-hidden [&_[data-slot=scroll-area-viewport]]:[scrollbar-gutter:stable] [&_[data-slot=scroll-area-viewport]]:overscroll-contain">
            <div className="flex min-w-0 flex-col gap-3 px-5 py-4 sm:px-6">
              {error && (
                <div ref={errorRef} tabIndex={-1} className="outline-none">
                  <Alert
                    role="alert"
                    variant="destructive"
                    reference={errorFailure?.reference}
                  >
                    {error}
                  </Alert>
                </div>
              )}
              <TabsContent value={search ? "search" : section}>
                <FieldGroup className="gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold">
                        {search
                          ? "Search results"
                          : sections.find((item) => item.id === section)?.label}
                      </h3>
                      {!search &&
                        (currentSection || section === "permissions") && (
                          <p className="text-muted-foreground mt-1 text-xs">
                            {currentSection?.description ??
                              "See who can use it and what people can do."}
                          </p>
                        )}
                    </div>
                    {!personal && (section === "permissions" || search) && (
                      <Action
                        className="shrink-0"
                        onClick={() => setInspect(true)}
                      >
                        Check one person
                      </Action>
                    )}
                  </div>
                  {!search && !personal && section === "overview" && overview}
                  {!search && !personal && section === "members" && channel && (
                    <MembershipPreview
                      channel={channel}
                      saved={!unsavedChannel}
                      roles={memberRoles}
                      onRoleChange={(id, role) =>
                        setMemberRoles((current) => ({
                          ...current,
                          [id]: role,
                        }))
                      }
                    />
                  )}
                  {!search && !personal && section === "permissions" && (
                    <AccessSummary
                      scope={target.kind}
                      channel={channel}
                      category={category}
                      onNavigate={(event) => {
                        if (dirty) {
                          event.preventDefault();
                          setError(
                            "Save or cancel your changes before opening Access.",
                          );
                        }
                      }}
                    />
                  )}
                  {!search &&
                    !personal &&
                    section === "permissions" &&
                    !unsavedChannel &&
                    accessTarget && (
                      // Organization channels already admit everyone (D45).
                      <AccessGrantsEditor
                        target={{ kind: accessTarget.kind, id: target.id }}
                        departmentId={accessTarget.departmentId}
                        categoryName={accessTarget.categoryName}
                      />
                    )}
                  {showPersonalFields ? (
                    <PersonalFields
                      preferences={preferences}
                      baseline={initialPreferences}
                      setPreferences={setPreferences}
                      section={search ? "all" : section}
                      search={search}
                      modifiedOnly={modifiedOnly}
                      channels={channels}
                      tier="common"
                    />
                  ) : (
                    fields(commonKeys)
                  )}
                  {personal && search && fields(commonKeys)}
                  {search &&
                    !visibleKeys(sectionKeys).length &&
                    !matchingCapabilities &&
                    !personal && (
                      <Empty>
                        <EmptyHeader>
                          <EmptyTitle>
                            No settings match these filters.
                          </EmptyTitle>
                          <EmptyDescription>
                            Try another search or turn off Modified only.
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    )}
                  {hasAdvancedContent &&
                    (sectionHasCommon
                      ? advanced(advancedContent)
                      : advancedContent)}
                  {personal && (
                    <>
                      {(section === "notifications" ||
                        (!!search &&
                          visibleKeys(["desktopNotifications"]).length >
                            0)) && (
                        <section
                          aria-label="Browser notification permission"
                          className="flex flex-col gap-2"
                        >
                          <p className="text-muted-foreground text-xs">
                            Quiet hours use{" "}
                            {region?.timezone ??
                              "your regional time zone (loading…)"}
                            . Preferences belong to this organization; browser
                            permission applies to this site. One open tab shows
                            desktop alerts and plays sounds.
                          </p>
                          <p role="status" className="text-xs">
                            {browserPermission.message}
                          </p>
                          {values.desktopNotifications &&
                            browserPermission.permission === "default" && (
                              <Action
                                type="button"
                                className="self-start"
                                disabled={browserPermission.pending}
                                onClick={() => void browserPermission.request()}
                              >
                                Enable browser permission
                              </Action>
                            )}
                        </section>
                      )}
                      {section === "appearance" && (
                        <Link
                          href="/platform?section=account"
                          onClick={(event) => {
                            if (dirty) {
                              event.preventDefault();
                              setError(
                                "Save or cancel your changes before opening global settings.",
                              );
                            }
                          }}
                          className="text-sm underline underline-offset-4"
                        >
                          Global theme and presence settings
                        </Link>
                      )}
                      {section === "notifications" && (
                        <>
                          <Action
                            type="button"
                            className="self-start"
                            onClick={() =>
                              setNotificationPreview(!notificationPreview)
                            }
                          >
                            Preview notification
                          </Action>
                          {notificationPreview && (
                            <NotificationPreview settings={values} />
                          )}
                          <Link
                            href="/platform?section=notifications"
                            onClick={(event) => {
                              if (dirty) {
                                event.preventDefault();
                                setError(
                                  "Save or cancel your changes before opening the notification center.",
                                );
                              }
                            }}
                            className="text-sm underline underline-offset-4"
                          >
                            Open notification center
                          </Link>
                        </>
                      )}
                    </>
                  )}
                </FieldGroup>
              </TabsContent>
            </div>
          </ScrollArea>
        </Tabs>
      )}
      <ConfirmActionDialog
        request={confirmReset}
        onClose={() => setConfirmReset(null)}
      />
    </ConfigurationFrame>
  );
}
