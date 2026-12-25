"use client";

import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { FieldGroup } from "@/components/ui/field";
import { SettingsRow } from "@/components/ui/settings-row";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message";
import {
  Attachment,
  AttachmentContent,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { PersonAvatar } from "@/components/person-avatar";
import { Slider } from "@/components/ui/slider";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { SettingsSwitchRow } from "./settings-fields";
import type { Channel } from "../domain/view-model";
import {
  DEFAULT_COMMS_PREFERENCES,
  type CommsPreferences,
} from "../domain/configuration";
import { changed } from "./settings-draft";

export type PersonalFieldsProps = {
  preferences: CommsPreferences;
  baseline: CommsPreferences;
  setPreferences: (
    action: (value: CommsPreferences) => CommsPreferences,
  ) => void;
  section: string;
  search: string;
  modifiedOnly: boolean;
  channels: Channel[];
  tier?: "common" | "advanced" | "all";
};

export const PERSONAL_ADVANCED_KEYS: Record<
  string,
  (keyof CommsPreferences)[]
> = {
  appearance: ["timestamps", "groupMessages", "avatars", "previews"],
  navigation: ["channelWidth", "memberWidth", "threadWidth"],
  shortcuts: ["shortcuts"],
};

export function PersonalFields({
  preferences,
  baseline,
  setPreferences,
  section,
  search,
  modifiedOnly,
  channels,
  tier = "all",
}: PersonalFieldsProps) {
  const controls: {
    key: keyof CommsPreferences;
    label: string;
    section: string;
    options?: [string, string][];
  }[] = [
    {
      key: "density",
      label: "Message density",
      section: "appearance",
      options: [
        ["comfortable", "Comfortable"],
        ["compact", "Compact"],
      ],
    },
    {
      key: "textSize",
      label: "Text size",
      section: "appearance",
      options: [
        ["small", "Small"],
        ["medium", "Medium"],
        ["large", "Large"],
      ],
    },
    {
      key: "timestamps",
      label: "Timestamps",
      section: "appearance",
      options: [
        ["time", "Time only"],
        ["full", "Date and time"],
        ["none", "Hidden"],
      ],
    },
    {
      key: "groupMessages",
      label: "Group consecutive messages",
      section: "appearance",
    },
    { key: "avatars", label: "Show avatars", section: "appearance" },
    { key: "previews", label: "Show message previews", section: "appearance" },
    {
      key: "sendShortcut",
      label: "Send shortcut",
      section: "shortcuts",
      options: [
        ["enter", "Enter to send"],
        ["ctrl-enter", "Ctrl/⌘ + Enter to send"],
      ],
    },
    {
      key: "channelWidth",
      label: "Channel panel width (pixels)",
      section: "navigation",
    },
    {
      key: "memberWidth",
      label: "Member panel width (pixels)",
      section: "navigation",
    },
    {
      key: "threadWidth",
      label: "Thread panel width (pixels)",
      section: "navigation",
    },
  ];
  const idPrefix = useId();
  return (
    <FieldGroup className="gap-2">
      {section === "appearance" && tier === "advanced" && (
        <Card
          aria-label="Appearance preview"
          className="bg-popover w-full shadow-xs"
        >
          <CardHeader className="px-3 py-2">
            <CardTitle className="text-sm">Appearance preview</CardTitle>
          </CardHeader>
          <CardContent className="px-3 pt-0 pb-3">
            <Message
              style={{
                fontSize:
                  preferences.textSize === "small"
                    ? 12
                    : preferences.textSize === "large"
                      ? 16
                      : 14,
                paddingBlock: preferences.density === "compact" ? 0 : 4,
              }}
            >
              {preferences.avatars && (
                <MessageAvatar className="self-start">
                  <PersonAvatar
                    id="sample-mara"
                    name="Mara Santos"
                    avatarUrl={null}
                    size={32}
                  />
                </MessageAvatar>
              )}
              <MessageContent
                style={{ gap: preferences.density === "compact" ? 0 : 4 }}
              >
                <MessageHeader className="gap-2 px-0">
                  <strong>Mara Santos</strong>
                  {preferences.timestamps !== "none" && (
                    <span>
                      {preferences.timestamps === "full"
                        ? "Sep 11 · 10:42"
                        : "10:42"}
                    </span>
                  )}
                </MessageHeader>
                <p>The inspection is ready for review.</p>
                {!preferences.groupMessages && (
                  <MessageHeader className="px-0">Mara Santos</MessageHeader>
                )}
                <p>I attached the latest checklist.</p>
                {preferences.previews && (
                  <Attachment size="sm">
                    <AttachmentContent>
                      <AttachmentTitle>
                        Checklist · linked record preview
                      </AttachmentTitle>
                    </AttachmentContent>
                  </Attachment>
                )}
              </MessageContent>
            </Message>
          </CardContent>
        </Card>
      )}
      {section === "navigation" && tier === "advanced" && (
        <Card
          aria-label="Panel layout preview"
          className="bg-popover w-full shadow-xs"
        >
          <CardHeader className="px-3 py-2">
            <CardTitle className="text-sm">Panel layout preview</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 px-3 pt-0 pb-3">
            <div className="flex h-8 gap-1" aria-hidden="true">
              <div
                className="bg-muted shadow-well rounded-sm"
                style={{ flex: preferences.channelWidth }}
              />
              <div
                className="bg-background rounded-sm border"
                style={{ flex: 360 }}
              />
              <div
                className="bg-muted shadow-well rounded-sm"
                style={{ flex: preferences.threadWidth }}
              />
            </div>
            <p className="text-muted-foreground text-xs">
              Channels: {preferences.channelWidth}px · Members:{" "}
              {preferences.memberWidth}px · Thread: {preferences.threadWidth}px
            </p>
            <p className="text-muted-foreground text-xs">
              Saved widths are preferred desktop sizes. Panels shrink on
              narrower screens; mobile uses one panel at a time.
            </p>
          </CardContent>
        </Card>
      )}
      {controls
        .filter(
          (control) =>
            (tier === "all" ||
              (PERSONAL_ADVANCED_KEYS[control.section]?.includes(control.key) ??
                false) ===
                (tier === "advanced")) &&
            (section === "all" || control.section === section) &&
            (!search || control.label.toLowerCase().includes(search)) &&
            (!modifiedOnly ||
              changed(
                preferences[control.key],
                DEFAULT_COMMS_PREFERENCES[control.key],
              )),
        )
        .map((control) => {
          const value = preferences[control.key];
          const controlId = `${idPrefix}-${control.key}`;
          if (control.options)
            return (
              <SettingsRow
                key={control.key}
                label={control.label}
                htmlFor={controlId}
              >
                <NativeSelect
                  id={controlId}
                  className="w-full"
                  value={String(value)}
                  onChange={(event) =>
                    setPreferences((current) => ({
                      ...current,
                      [control.key]: event.target.value,
                    }))
                  }
                >
                  {control.options.map(([id, label]) => (
                    <NativeSelectOption key={id} value={id}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </SettingsRow>
            );
          if (typeof value === "boolean")
            return (
              <SettingsSwitchRow
                key={control.key}
                label={control.label}
                checked={value}
                onCheckedChange={(checked) =>
                  setPreferences((current) => ({
                    ...current,
                    [control.key]: checked,
                  }))
                }
              />
            );
          const min = control.key === "threadWidth" ? 320 : 200;
          const max = control.key === "threadWidth" ? 560 : 360;
          return (
            <SettingsRow key={control.key} label={control.label}>
              {(labelId) => (
                <>
                  <div className="flex items-center gap-3">
                    <Slider
                      aria-labelledby={labelId}
                      className="my-2 flex-1"
                      min={min}
                      max={max}
                      step={10}
                      value={[Number(value)]}
                      onValueChange={(next) =>
                        setPreferences((current) => ({
                          ...current,
                          [control.key]: Array.isArray(next) ? next[0] : next,
                        }))
                      }
                    />
                    <span className="text-muted-foreground w-14 shrink-0 text-right text-xs tabular-nums">
                      {String(value)} px
                    </span>
                  </div>
                  <div className="text-muted-foreground flex justify-between text-xs">
                    <span>{min} px</span>
                    <span>{max} px</span>
                  </div>
                </>
              )}
            </SettingsRow>
          );
        })}
      {tier !== "advanced" &&
        (section === "navigation" ||
          (section === "all" && /favorite|hidden|channel/.test(search))) && (
          <div className="bg-popover rounded-container overflow-hidden border shadow-xs">
            <table className="w-full table-fixed border-collapse text-sm">
              <thead>
                <tr className="text-muted-foreground border-b text-xs font-medium">
                  <th scope="col" className="h-8 px-3 text-left font-medium">
                    Channel
                  </th>
                  <th
                    scope="col"
                    className="h-8 w-20 px-2 text-center font-medium"
                  >
                    Favorite
                  </th>
                  <th
                    scope="col"
                    className="h-8 w-20 px-2 text-center font-medium"
                  >
                    Hidden
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {channels.map((channel) => (
                  <tr key={channel.id}>
                    <th
                      scope="row"
                      className="truncate px-3 text-left text-sm font-normal"
                    >
                      #{channel.name}
                    </th>
                    {(["favorites", "hiddenChannels"] as const).map((key) => {
                      const label = key === "favorites" ? "Favorite" : "Hidden";
                      return (
                        <td key={key} className="p-0">
                          <label className="flex min-h-11 w-full cursor-pointer items-center justify-center xl:min-h-8">
                            <Checkbox
                              aria-label={`${label}: #${channel.name}`}
                              checked={preferences[key].includes(channel.id)}
                              onCheckedChange={(checked) =>
                                setPreferences((current) => ({
                                  ...current,
                                  [key]: checked
                                    ? [...current[key], channel.id]
                                    : current[key].filter(
                                        (id) => id !== channel.id,
                                      ),
                                }))
                              }
                            />
                          </label>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {tier !== "common" &&
        (section === "shortcuts" ||
          (section === "all" &&
            /shortcut|search|new message/.test(search))) && (
          <>
            {Object.entries(preferences.shortcuts).map(([key, value]) => {
              const shortcutId = `${idPrefix}-shortcut-${key}`;
              const label =
                key === "search"
                  ? "Search shortcut"
                  : key === "newMessage"
                    ? "New message shortcut"
                    : key;
              return (
                <SettingsRow key={key} label={label} htmlFor={shortcutId}>
                  <Input
                    id={shortcutId}
                    value={value}
                    onChange={(event) =>
                      setPreferences((current) => ({
                        ...current,
                        shortcuts: {
                          ...current.shortcuts,
                          [key]: event.target.value,
                        },
                      }))
                    }
                  />
                </SettingsRow>
              );
            })}
            <p className="text-muted-foreground text-xs md:pl-[calc(var(--row-label,10rem)+1rem)]">
              Use combinations such as Ctrl+K, Alt+N, or Meta+K. Leave empty to
              disable a shortcut.
            </p>
          </>
        )}
      {section === "all" && !search && !changed(baseline, preferences) && (
        <p className="text-muted-foreground text-xs">
          Your saved preferences are shown.
        </p>
      )}
    </FieldGroup>
  );
}
