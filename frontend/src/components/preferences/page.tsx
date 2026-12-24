"use client";

import { useCallback, useState } from "react";
import { useUserPreferences } from "@/components/theme-provider";
import { useWorkspaceNavigationGuard } from "@/components/workspace-navigation-guard";
import { useBeforeUnload } from "@/components/use-before-unload";
import { AppearanceSection } from "@/components/settings/components/appearance";
import { PreferenceStatus } from "@/components/settings/components/preference-status";
import { RegionalSection } from "@/components/settings/components/regional";
import { SettingsFrame } from "@/components/settings/components/rows";
import { useSettingsRegion } from "@/components/settings/hooks/use-settings-region";
import { PreferencesPreview } from "./preview";

/**
 * Preferences (`/preferences`): personal Appearance and Regional settings
 * that save at once, beside a Preview pane showing formats and a sample
 * record. From 1280px both panes fill the viewport and scroll alone.
 */
export default function Preferences() {
  const region = useSettingsRegion();
  const preference = useUserPreferences();
  // One preference status mounts beside the group changed last (PD43).
  const [statusGroup, setStatusGroup] = useState<"look" | "regional">("look");
  const [preferenceChanged, setPreferenceChanged] = useState(false);
  useWorkspaceNavigationGuard(
    useCallback(
      (href) => {
        if (href.startsWith("/preferences#") || !preference.saving) return true;
        return false;
      },
      [preference.saving],
    ),
  );
  useBeforeUnload(preference.saving);
  const status = <PreferenceStatus changed={preferenceChanged} />;
  return (
    <SettingsFrame>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          Preferences
        </h1>
      </header>
      <div className="grid min-w-0 gap-4 min-[1440px]:grid-cols-[minmax(0,1fr)_21.25rem] xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_18.75rem] xl:grid-rows-[minmax(0,1fr)]">
        <section
          aria-label="Preferences"
          data-slot="card"
          className="slim-ui bg-card shadow-card border-border rounded-container flex min-w-0 flex-col border [--row-label:8rem] md:[--row-label:9.5rem] xl:min-h-0 xl:overflow-hidden"
        >
          <div className="relative min-w-0 px-4 pb-3 text-sm xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
            <AppearanceSection
              status={statusGroup === "look" ? status : null}
              onChange={() => {
                setStatusGroup("look");
                setPreferenceChanged(true);
              }}
            />
            <RegionalSection
              status={statusGroup === "regional" ? status : null}
              organizationZone={region.organizationZone}
              onChange={() => {
                setStatusGroup("regional");
                setPreferenceChanged(true);
              }}
            />
          </div>
        </section>
        <PreferencesPreview region={region} />
      </div>
    </SettingsFrame>
  );
}
