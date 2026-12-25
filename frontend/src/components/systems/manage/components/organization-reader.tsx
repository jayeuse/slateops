"use client";

import type { OrganizationTheme } from "@/lib/appearance-preferences";
import { cn } from "@/lib/utils";

import {
  SkeletonMark,
  SkeletonText,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { WorkspaceLogo } from "../../shared/runtime/workspace-logo";
import {
  organizationLocaleLabel,
  type ManageWorkspaceProfile,
  type WorkspaceProfileFormFields,
} from "../adapters/workspace-api";
import type { ManageSettings } from "../state/model";
import { readableTimezone } from "@/lib/timezone-options";
import { currencyLabel } from "./organization-editor";
import { OrganizationLookTile } from "./organization-look";
import {
  ReaderRow,
  ReaderRows,
  SettingsColumns,
  SettingsGroup,
} from "./organization-rows";
import type { OrganizationLogoProps } from "./organization-panel";

/**
 * Organization for someone who cannot change it (MD5): one header card with
 * the logo, name, and any saved profile or allowed contact details (no empty
 * lines, no contact details or hints for guests), followed by Region and Look.
 */
export function OrganizationReader({
  saved,
  workspace,
  loading,
  theme,
  profile,
  contactsVisible,
  logo,
  organizationName,
}: {
  saved: ManageSettings;
  workspace: ManageWorkspaceProfile | undefined;
  /** The settings read is running and nothing is cached yet. */
  loading: boolean;
  theme: OrganizationTheme;
  profile: WorkspaceProfileFormFields | undefined;
  contactsVisible: boolean;
  logo: OrganizationLogoProps;
  organizationName: string;
}) {
  if (!workspace)
    return loading ? (
      <LoadingReader />
    ) : (
      <p role="status" className="text-muted-foreground py-5 text-sm">
        The organization settings are unavailable.
      </p>
    );

  const legalName = profile?.legalName?.trim() ?? "";
  const description = profile?.description?.trim() ?? "";
  const contacts =
    contactsVisible && profile
      ? (
          [
            ["Email", profile.contactEmail?.trim() ?? ""],
            ["Phone", profile.contactPhone?.trim() ?? ""],
            ["Address", profile.postalAddress?.trim() ?? ""],
          ] as const
        ).filter(([, value]) => Boolean(value))
      : [];

  return (
    <div className="min-w-0">
      <div
        role="group"
        aria-label="Organization profile"
        className={cn(
          "border-border grid min-w-0 gap-4 border-b py-6 @min-[36rem]/org:grid-cols-[7rem_minmax(0,1fr)] @min-[36rem]/org:gap-x-7",
          contacts.length > 0 &&
            "@min-[46rem]/org:grid-cols-[7rem_minmax(0,1.25fr)_minmax(0,1fr)]",
        )}
      >
        <WorkspaceLogo
          blob={logo.blob}
          name={organizationName}
          mark={saved.logo}
          hidden={logo.concealed}
          className="size-[5.5rem] rounded-[var(--radius-container)] text-[1.625rem] @min-[36rem]/org:size-28 @min-[36rem]/org:text-[2rem]"
        />
        <div className="min-w-0">
          <h2 className="text-[1.375rem] leading-7 font-semibold tracking-tight break-words">
            {saved.name.trim() || organizationName}
          </h2>
          {legalName ? (
            <p className="text-muted-foreground mt-1 text-sm break-words">
              {legalName}
            </p>
          ) : null}
          {description ? (
            <p className="text-foreground/90 mt-3 max-w-[68ch] text-sm break-words whitespace-pre-line">
              {description}
            </p>
          ) : null}
        </div>
        {contacts.length > 0 ? (
          <dl className="@min-[46rem]/org:border-border grid content-start gap-2 @min-[36rem]/org:col-start-2 @min-[46rem]/org:col-start-3 @min-[46rem]/org:border-l @min-[46rem]/org:pl-7">
            {contacts.map(([label, value]) => (
              <div
                key={label}
                className="grid min-w-0 grid-cols-1 gap-1 text-sm @min-[28rem]/org:grid-cols-[5.5rem_minmax(0,1fr)] @min-[28rem]/org:gap-3"
              >
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words whitespace-pre-line">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>

      <SettingsColumns
        ruled={false}
        left={
          <SettingsGroup title="Region">
            <ReaderRows>
              <ReaderRow label="Format">
                {organizationLocaleLabel(saved.locale)}
              </ReaderRow>
              <ReaderRow label="Timezone">
                {readableTimezone(saved.timezone)}
              </ReaderRow>
              <ReaderRow label="Currency">
                {currencyLabel(saved.currency)}
              </ReaderRow>
              <ReaderRow label="Week starts">{saved.week}</ReaderRow>
              <ReaderRow label="Business hours">{saved.hours}</ReaderRow>
            </ReaderRows>
          </SettingsGroup>
        }
        right={
          <SettingsGroup
            title="Look"
            hint="Words and layout stay the same; each person still picks light or dark."
            className="border-b-0"
          >
            <OrganizationLookTile theme={theme} />
          </SettingsGroup>
        }
      />
    </div>
  );
}

/**
 * The reader before its first read: the header card silhouette above the
 * Region and Look columns with real labels and shimmer values.
 */
function LoadingReader() {
  const rows = (labels: readonly string[], seed: number) => (
    <ReaderRows>
      {labels.map((label, index) => (
        <ReaderRow key={label} label={label}>
          <SkeletonText
            size="label"
            seed={seed}
            width={skeletonWidth(seed, index, 35, 70)}
          />
        </ReaderRow>
      ))}
    </ReaderRows>
  );
  return (
    <div aria-hidden="true" className="min-w-0">
      <div className="border-border grid min-w-0 gap-4 border-b py-6 @min-[36rem]/org:grid-cols-[7rem_minmax(0,1fr)] @min-[36rem]/org:gap-x-7">
        <SkeletonMark
          size={96}
          className="size-[5.5rem] rounded-[var(--radius-container)] @min-[36rem]/org:size-28"
        />
        <div className="grid min-w-0 content-start gap-2">
          <SkeletonText size="title" width="50%" />
          <SkeletonText size="label" width="35%" />
          <SkeletonText size="label" lines={2} seed={305} />
        </div>
      </div>
      <SettingsColumns
        ruled={false}
        left={
          <SettingsGroup title="Region">
            {rows(
              [
                "Format",
                "Timezone",
                "Currency",
                "Week starts",
                "Business hours",
              ],
              311,
            )}
          </SettingsGroup>
        }
        right={
          <SettingsGroup
            title="Look"
            hint="Words and layout stay the same; each person still picks light or dark."
            className="border-b-0"
          >
            {rows(["Look"], 321)}
          </SettingsGroup>
        }
      />
    </div>
  );
}
