"use client";

import { useId, type ReactNode } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { useUserPreferences } from "@/components/theme-provider";
import type { DeviceTextSize, PageDensity } from "@/lib/appearance-preferences";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/lib/use-media-query";
import { MovingPill } from "@/components/ui/moving-pill";
import { pillOptionHeightClass, pillRailClass } from "@/components/ui/pill";
import { PillLabel } from "@/components/ui/pill-label";
import { useQuery } from "@tanstack/react-query";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { accessNavigationFor } from "@/components/workspace-navigation";
import { startPageOptions } from "../domain/start-page";
import { RowNote, SettingsRow } from "@/components/ui/settings-row";
import { SettingsSection } from "./rows";

const modes = [
  ["light", "Light", Sun],
  ["dark", "Dark", Moon],
  ["system", "System", Monitor],
] as const;

const narrowSelect = "min-w-0 md:max-w-70";

/**
 * Appearance (PD14): Color as a segmented radio group, Text size and Page
 * spacing (device choices), Motion and Keyboard shortcuts as switch rows
 * whose whole row is a 44px target on phones, and Start page. Each choice
 * saves at once.
 */
export function AppearanceSection({
  status,
  onChange,
}: {
  /** The shared preference status, when this group was changed last. */
  status: ReactNode;
  onChange: () => void;
}) {
  const preference = useUserPreferences();
  const pillId = useId();
  const saved = preference.regional?.start_page;
  // Start page lists what the sidebar shows this person (PD62).
  const identity = useQuery(authMeOptions());
  const access = accessNavigationFor(identity.data);
  const deviceReducesMotion = useMediaQuery(
    "(prefers-reduced-motion: reduce)",
    false,
  );
  return (
    <SettingsSection id="look" title="Appearance" end={status}>
      <SettingsRow label="Color">
        <RadioGroup
          aria-label="Color mode"
          value={preference.mode ?? ""}
          disabled={preference.disabled}
          onValueChange={(value) => {
            if (value === "light" || value === "dark" || value === "system") {
              onChange();
              preference.setMode(value);
            }
          }}
          data-pill-rail=""
          className={cn(
            "isolate flex w-fit max-w-full gap-1 max-sm:w-full",
            pillRailClass,
          )}
        >
          {modes.map(([id, label, Icon]) => (
            <RadioGroupItem
              key={id}
              value={id}
              data-pill-option=""
              className={cn(
                "text-muted-foreground hover:text-foreground relative size-auto gap-2 rounded-sm border-0 px-3 text-sm font-medium whitespace-nowrap max-sm:flex-1 max-sm:justify-center max-sm:px-2",
                pillOptionHeightClass,
                "data-checked:text-action-text data-checked:font-semibold",
              )}
            >
              {preference.mode === id ? <MovingPill id={pillId} /> : null}
              <Icon aria-hidden="true" className="size-3.5" />
              <PillLabel>{label}</PillLabel>
            </RadioGroupItem>
          ))}
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="Text size" htmlFor="profile-text-size">
        <div className={narrowSelect}>
          <NativeSelect
            id="profile-text-size"
            className="w-full"
            value={preference.device.textSize}
            onChange={(event) => {
              const value = event.target.value;
              onChange();
              preference.setDevice({ textSize: value as DeviceTextSize });
            }}
          >
            <NativeSelectOption value="100">Default (100%)</NativeSelectOption>
            <NativeSelectOption value="112.5">
              Large (112.5%)
            </NativeSelectOption>
            <NativeSelectOption value="125">Larger (125%)</NativeSelectOption>
          </NativeSelect>
        </div>
      </SettingsRow>
      <SettingsRow label="Page spacing" htmlFor="profile-density">
        <div className={narrowSelect}>
          <NativeSelect
            id="profile-density"
            className="w-full"
            aria-describedby="profile-density-note"
            value={preference.device.density}
            onChange={(event) => {
              const value = event.target.value;
              onChange();
              preference.setDevice({ density: value as PageDensity });
            }}
          >
            <NativeSelectOption value="default">Default</NativeSelectOption>
            <NativeSelectOption value="compact">Compact</NativeSelectOption>
            <NativeSelectOption value="spacious">Spacious</NativeSelectOption>
          </NativeSelect>
        </div>
        <RowNote id="profile-density-note">
          Text size and spacing apply to this device only. Compact applies on
          wide screens with a mouse.
        </RowNote>
        {!preference.deviceStorageAvailable && (
          <p role="status" className="text-muted-foreground text-xs">
            Applied to this page only: this browser cannot keep it.
          </p>
        )}
      </SettingsRow>
      <SwitchRow
        id="profile-motion"
        row="Motion"
        label="Reduce motion"
        note={
          deviceReducesMotion ? "Your device already reduces motion." : null
        }
        checked={preference.motion === "reduce"}
        disabled={preference.disabled}
        onCheckedChange={(checked) => {
          onChange();
          preference.setMotion(checked ? "reduce" : "system");
        }}
      />
      <SwitchRow
        id="profile-shortcuts"
        row="Keyboard shortcuts"
        label="Use shortcuts"
        note={null}
        checked={preference.keyboardShortcuts === true}
        disabled={preference.disabled}
        onCheckedChange={(checked) => {
          onChange();
          preference.setKeyboardShortcuts(checked);
        }}
      />
      <SettingsRow label="Start page" htmlFor="profile-start-page">
        <div className={narrowSelect}>
          <NativeSelect
            id="profile-start-page"
            className="w-full"
            aria-label="Start page after sign-in"
            disabled={preference.disabled}
            value={saved ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              onChange();
              preference.setRegional({
                start_page: value as NonNullable<
                  typeof preference.regional
                >["start_page"],
              });
            }}
          >
            {saved === undefined ? (
              <NativeSelectOption value="" disabled>
                Unavailable
              </NativeSelectOption>
            ) : null}
            {startPageOptions(access, saved).map((option) => (
              <NativeSelectOption
                key={option.value}
                value={option.value}
                disabled={option.disabled}
              >
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

/** A switch with its label beside it; on phones the label row is 44px tall. */
function SwitchRow({
  id,
  row,
  label,
  note,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string;
  row: string;
  label: string;
  note: string | null;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <SettingsRow label={row}>
      <div className="flex min-w-0 items-center gap-2">
        <Switch
          id={id}
          aria-labelledby={`${id}-label`}
          aria-describedby={note ? `${id}-note` : undefined}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
        <label
          id={`${id}-label`}
          htmlFor={id}
          className="flex min-h-11 flex-1 cursor-pointer items-center text-sm xl:min-h-8"
        >
          {label}
        </label>
      </div>
      {note ? <RowNote id={`${id}-note`}>{note}</RowNote> : null}
    </SettingsRow>
  );
}
