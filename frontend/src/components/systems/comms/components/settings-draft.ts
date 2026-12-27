import {
  type CommsSettingKey,
  type CommsSettings,
} from "../domain/configuration";
import { SETTINGS_LABELS } from "./settings-fields";

export function changed(a: unknown, b: unknown) {
  return JSON.stringify(a) !== JSON.stringify(b);
}

export function cleanSettings(
  settings: Partial<CommsSettings>,
): Partial<CommsSettings> {
  return Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [
      key,
      Array.isArray(value)
        ? [...new Set(value.map((item) => item.trim()).filter(Boolean))]
        : value,
    ]),
  );
}

export function settingsError(settings: Partial<CommsSettings>): string {
  for (const [key, value] of Object.entries(settings))
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) || value < 0 || !Number.isInteger(value))
    )
      return `${SETTINGS_LABELS[key as CommsSettingKey]} must be a whole number of zero or more.`;
  if (Boolean(settings.quietHoursStart) !== Boolean(settings.quietHoursEnd))
    return "Choose both the start and end of quiet hours.";
  return "";
}
