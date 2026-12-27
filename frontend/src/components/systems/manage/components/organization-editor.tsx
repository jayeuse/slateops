"use client";

import { TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import { Input } from "@/components/ui/input";
import { LoadingRegion } from "@/components/ui/loading-region";
import { SearchSelect } from "@/components/ui/search-select";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RowError, RowNote, SettingsRow } from "@/components/ui/settings-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonMark } from "@/components/ui/skeleton-parts";
import { Textarea } from "@/components/ui/textarea";
import type { OrganizationTheme } from "@/lib/appearance-preferences";
import { timezoneCatalog, timezoneOption } from "@/lib/timezone-options";
import { cn } from "@/lib/utils";

import { SETUP_ITEMS } from "../../sandbox/domain/department-setup";

import { WorkspaceLogo } from "../../shared/runtime/workspace-logo";
import {
  organizationLocaleLabel,
  organizationLocaleTags,
  type DepartmentSetupDefaults,
  type ManageWorkspaceProfile,
  type WorkspaceProfileField,
  type WorkspaceProfileFormFields,
} from "../adapters/workspace-api";
import { activeCurrencies } from "../state/currency-options";
import type { ManageSettings } from "../state/model";
import { OrganizationLook } from "./organization-look";
import { SettingsColumns, SettingsGroup } from "./organization-rows";
import type {
  OrganizationLogoProps,
  OrganizationPreviewField,
} from "./organization-panel";

/** The row label names the field; the control keeps its full name. */
const hiddenFieldLabel = "[&_[data-slot=field-label]]:sr-only";

export function currencyLabel(code: string): string {
  const known = activeCurrencies.find((currency) => currency.code === code);
  return `${code} · ${known ? known.name : "Current saved currency"}`;
}

const describedBy = (...ids: (string | false | undefined)[]) =>
  ids.filter(Boolean).join(" ") || undefined;

/**
 * Beside the logo, a label-left row leaves too little room for a long name:
 * the labels sit above their fields until the panel is 62rem wide. The rows
 * are found by their label, so a loading row takes the same height.
 */
const STACKED_ROWS =
  "@min-[46rem]/org:@max-[62rem]/org:[&_label]:min-h-0 @min-[46rem]/org:@max-[62rem]/org:[&_div:has(>label)]:grid-cols-1 @min-[46rem]/org:@max-[62rem]/org:[&_div:has(>label)]:gap-y-1";

/**
 * The administrator's settings (MD4): an open Organization profile block at
 * the top (logo, actions, and mark; name, legal name, and description; contact
 * details when visible), followed by Region beside Look and New departments.
 * The pinned footer that saves them belongs to the panel.
 */
export function OrganizationEditor({
  current,
  errors,
  changeSetting,
  workspace,
  workspaceLoading,
  editDisabled,
  theme,
  onThemeChange,
  profile,
  profileErrors,
  onProfileChange,
  contactsVisible,
  logo,
  organizationName,
  setupDefaults,
  onSetupDefaultChange,
  onFieldFocus,
  onFieldBlur,
}: {
  current: ManageSettings;
  errors: Partial<Record<keyof ManageSettings, string>>;
  changeSetting: (key: keyof ManageSettings, value: string) => void;
  workspace: ManageWorkspaceProfile | undefined;
  workspaceLoading: boolean;
  editDisabled: boolean;
  theme: OrganizationTheme;
  onThemeChange: (theme: OrganizationTheme) => void;
  profile: WorkspaceProfileFormFields | undefined;
  profileErrors: Partial<Record<WorkspaceProfileField, string>>;
  onProfileChange: (key: WorkspaceProfileField, value: string) => void;
  contactsVisible: boolean;
  logo: OrganizationLogoProps;
  organizationName: string;
  /** The "New departments" boxes as drafted; none when the read has none. */
  setupDefaults: DepartmentSetupDefaults | undefined;
  onSetupDefaultChange: (
    item: keyof DepartmentSetupDefaults,
    on: boolean,
  ) => void;
  onFieldFocus?: (field: OrganizationPreviewField) => void;
  onFieldBlur?: (field: OrganizationPreviewField) => void;
}) {
  const localeOptions: string[] = [...organizationLocaleTags];
  if (current.locale && !localeOptions.includes(current.locale))
    localeOptions.push(current.locale);
  // Keep one current instant/list while a draft changes. Offset labels describe
  // this visit; choosing a zone still saves its original IANA identifier.
  const [zones] = useState(() => {
    const reference = new Date();
    return {
      reference,
      options: timezoneCatalog(reference),
    };
  });
  const timezoneOptions = [...zones.options];
  if (
    current.timezone &&
    !timezoneOptions.some((option) => option.value === current.timezone)
  )
    timezoneOptions.push(timezoneOption(current.timezone, zones.reference));
  const currencyOptions = activeCurrencies.map(({ code, name }) => ({
    value: code,
    label: `${code} · ${name}`,
  }));
  if (
    current.currency &&
    !currencyOptions.some((option) => option.value === current.currency)
  )
    currencyOptions.push({
      value: current.currency,
      label: currencyLabel(current.currency),
    });
  const ready = workspace !== undefined;
  const loading = !ready && workspaceLoading;
  // An account that edits also reads the contacts, so their place is known.
  const showContacts = loading || (Boolean(profile) && contactsVisible);
  const focusHandlers = (field: OrganizationPreviewField) => ({
    onFocus: () => onFieldFocus?.(field),
    onBlur: () => onFieldBlur?.(field),
  });
  const hasLogoNotices =
    logo.selection.kind === "removed" ||
    logo.waiting ||
    Boolean(logo.error) ||
    Boolean(logo.notice) ||
    logo.cleanupPending;

  return (
    <fieldset
      disabled={editDisabled}
      className="min-w-0 @min-[46rem]/org:[--row-label:7.5rem]"
    >
      <SettingsGroup title="Organization profile" className="pb-6">
        <div
          className={cn(
            "grid min-w-0 gap-y-4",
            "@min-[36rem]/org:grid-cols-[8.25rem_minmax(0,1fr)] @min-[36rem]/org:gap-x-4",
            showContacts &&
              "@min-[46rem]/org:grid-cols-[8.25rem_minmax(0,1.25fr)_minmax(0,1fr)]",
          )}
        >
          <div className="grid min-w-0 grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-4 gap-y-2 @min-[36rem]/org:flex @min-[36rem]/org:flex-col @min-[36rem]/org:items-stretch">
            {/* The preview names the logo; this copy is only visual. */}
            <span
              aria-hidden="true"
              className="row-span-2 self-start @min-[36rem]/org:row-span-1"
            >
              {ready ? (
                <WorkspaceLogo
                  blob={logo.blob}
                  name={organizationName}
                  mark={current.logo}
                  hidden={logo.concealed}
                  className="size-[5.5rem] rounded-[var(--radius-container)] text-[1.625rem] @min-[36rem]/org:size-28 @min-[36rem]/org:text-[2rem]"
                />
              ) : (
                <LoadingRegion
                  loading={workspaceLoading}
                  label="Loading logo…"
                  skeleton={
                    <SkeletonMark
                      size={96}
                      className="size-[5.5rem] rounded-[var(--radius-container)] @min-[36rem]/org:size-28"
                    />
                  }
                >
                  <span className="bg-muted border-border block size-[5.5rem] rounded-[var(--radius-container)] border @min-[36rem]/org:size-28" />
                </LoadingRegion>
              )}
            </span>

            {ready ? (
              <>
                <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[36rem]/org:flex-col @min-[36rem]/org:items-stretch">
                  <FilePickerButton
                    id="organization-logo-file"
                    aria-label="Organization logo"
                    accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                    selectedName={
                      logo.selection.kind === "selected"
                        ? logo.selection.name
                        : null
                    }
                    aria-describedby={describedBy(
                      logo.error && "organization-logo-error-file",
                    )}
                    aria-invalid={Boolean(logo.error)}
                    className="@min-[36rem]/org:w-full [&>button]:px-2 [&>button]:whitespace-nowrap @min-[36rem]/org:[&>button]:w-full"
                    onFiles={(files, event) => {
                      const file = files[0];
                      if (file) logo.onSelect(file);
                      event.currentTarget.value = "";
                    }}
                  >
                    Choose logo
                  </FilePickerButton>
                  {workspace.logo_file_id ||
                  logo.selection.kind === "selected" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={logo.onRemove}
                      className="@min-[36rem]/org:w-full"
                    >
                      Remove logo
                    </Button>
                  ) : null}
                  {logo.onCheckUpload ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={logo.onCheckUpload}
                      className="@min-[36rem]/org:w-full"
                    >
                      Check upload
                    </Button>
                  ) : null}
                </div>
                <div className="grid min-w-0 gap-1 @min-[36rem]/org:mt-1">
                  <label
                    htmlFor="organization-logo"
                    className="text-muted-foreground text-xs font-medium"
                  >
                    Mark
                  </label>
                  <Input
                    id="organization-logo"
                    aria-label="Organization mark"
                    maxLength={3}
                    value={current.logo}
                    aria-invalid={Boolean(errors.logo)}
                    aria-describedby={describedBy(
                      "organization-logo-description",
                      errors.logo && "organization-logo-error",
                    )}
                    onChange={(event) =>
                      changeSetting("logo", event.target.value)
                    }
                    {...focusHandlers("mark")}
                  />
                  <RowNote id="organization-logo-description">
                    Up to 3 letters or numbers.
                  </RowNote>
                  <RowError id="organization-logo-error">
                    {errors.logo}
                  </RowError>
                </div>
              </>
            ) : (
              <>
                <LoadingRegion
                  loading={workspaceLoading}
                  label="Loading logo…"
                  skeleton={
                    <FilePickerButton
                      id="organization-logo-file"
                      aria-label="Organization logo, loading"
                      accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                      disabled
                      className="@min-[36rem]/org:w-full [&>button]:px-2 [&>button]:whitespace-nowrap @min-[36rem]/org:[&>button]:w-full"
                      onFiles={() => undefined}
                    >
                      Choose logo
                    </FilePickerButton>
                  }
                >
                  <p
                    id="organization-logo-file"
                    role="status"
                    className="text-muted-foreground flex min-h-10 items-center text-sm"
                  >
                    Logo unavailable
                  </p>
                </LoadingRegion>
                <div className="grid min-w-0 gap-1 @min-[36rem]/org:mt-1">
                  <label
                    htmlFor="organization-logo"
                    className="text-muted-foreground text-xs font-medium"
                  >
                    Mark
                  </label>
                  <LoadingRegion
                    loading={workspaceLoading}
                    label="Loading mark…"
                    skeleton={<LoadingInput id="organization-logo" />}
                  >
                    <p
                      id="organization-logo"
                      role="status"
                      className="text-muted-foreground flex min-h-10 items-center text-sm"
                    >
                      Unavailable
                    </p>
                  </LoadingRegion>
                  <RowNote id="organization-logo-description">
                    Up to 3 letters or numbers.
                  </RowNote>
                </div>
              </>
            )}
          </div>

          {/* Full width below the block: the logo column is too narrow. */}
          {ready && hasLogoNotices ? (
            <div className="grid min-w-0 gap-2 @min-[36rem]/org:order-last @min-[36rem]/org:col-span-full">
              {logo.selection.kind === "removed" ? (
                <p role="status" className="text-muted-foreground text-sm">
                  Save settings to remove the logo and use the mark.
                </p>
              ) : null}
              {logo.waiting ? (
                <p role="status" className="text-muted-foreground text-sm">
                  Waiting for the server…
                </p>
              ) : null}
              <RowError id="organization-logo-error-file">
                {logo.error}
              </RowError>
              {logo.notice ? (
                <p role="status" className="text-muted-foreground text-sm">
                  {logo.notice}
                </p>
              ) : null}
              {logo.cleanupPending ? (
                <div
                  role="status"
                  className="bg-popover rounded-concentric flex flex-wrap items-center justify-between gap-3 border p-3 text-sm shadow-xs"
                >
                  <p className="min-w-0 flex-1">
                    Logo saved. The old logo will be removed shortly.
                  </p>
                  {logo.onRetryCleanup ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={logo.onRetryCleanup}
                    >
                      Retry cleanup
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div
            className={cn(
              "grid min-w-0 content-start @min-[62rem]/org:[--row-label:5.25rem]",
              STACKED_ROWS,
            )}
          >
            {ready ? (
              <SettingsRow label="Name" htmlFor="organization-name">
                <Input
                  id="organization-name"
                  aria-label="Organization name"
                  required
                  maxLength={200}
                  value={current.name}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={describedBy(
                    errors.name && "organization-name-error",
                  )}
                  onChange={(event) =>
                    changeSetting("name", event.target.value)
                  }
                  className="text-xl font-semibold tracking-tight md:text-[1.375rem]"
                  {...focusHandlers("name")}
                />
                <RowError id="organization-name-error">{errors.name}</RowError>
              </SettingsRow>
            ) : (
              <PlaceholderRow
                id="organization-name"
                label="Name"
                loading={workspaceLoading}
                control={<LoadingInput id="organization-name" />}
              />
            )}
            {loading ? (
              <>
                <PlaceholderRow
                  id="organization-legal-name"
                  label="Legal name"
                  loading
                  control={<LoadingInput id="organization-legal-name" />}
                />
                <PlaceholderRow
                  id="organization-description"
                  label="Description"
                  loading
                  control={
                    <LoadingInput id="organization-description" multiline />
                  }
                />
              </>
            ) : null}
            {ready && profile ? (
              <>
                <SettingsRow
                  label="Legal name"
                  htmlFor="organization-legal-name"
                >
                  <Input
                    id="organization-legal-name"
                    value={profile.legalName ?? ""}
                    maxLength={profileLimits.legalName}
                    aria-invalid={Boolean(profileErrors.legalName)}
                    aria-describedby={describedBy(
                      profileErrors.legalName &&
                        "organization-legal-name-error",
                    )}
                    onChange={(event) =>
                      onProfileChange("legalName", event.target.value)
                    }
                    {...focusHandlers("legalName")}
                  />
                  <RowError id="organization-legal-name-error">
                    {profileErrors.legalName}
                  </RowError>
                </SettingsRow>
                <SettingsRow
                  label="Description"
                  htmlFor="organization-description"
                >
                  <Textarea
                    id="organization-description"
                    value={profile.description ?? ""}
                    maxLength={profileLimits.description}
                    aria-invalid={Boolean(profileErrors.description)}
                    aria-describedby={describedBy(
                      profileErrors.description &&
                        "organization-description-error",
                    )}
                    onChange={(event) =>
                      onProfileChange("description", event.target.value)
                    }
                    {...focusHandlers("description")}
                  />
                  <RowError id="organization-description-error">
                    {profileErrors.description}
                  </RowError>
                </SettingsRow>
              </>
            ) : null}
          </div>

          {showContacts ? (
            <div
              className={cn(
                "border-border mt-2 grid min-w-0 content-start border-t pt-4 @min-[36rem]/org:col-start-2 @min-[46rem]/org:col-start-3 @min-[46rem]/org:mt-0 @min-[46rem]/org:border-t-0 @min-[46rem]/org:border-l @min-[46rem]/org:pt-0 @min-[46rem]/org:pl-4 @min-[62rem]/org:[--row-label:6.25rem]",
                STACKED_ROWS,
              )}
            >
              <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 className="text-sm font-semibold">Contact</h3>
                <p className="text-muted-foreground text-xs">
                  People see the email and phone in Help.
                </p>
              </div>
              {profile ? (
                <>
                  <SettingsRow
                    label="Contact email"
                    htmlFor="organization-contact-email"
                  >
                    <Input
                      id="organization-contact-email"
                      value={profile.contactEmail ?? ""}
                      maxLength={profileLimits.contactEmail}
                      aria-invalid={Boolean(profileErrors.contactEmail)}
                      aria-describedby={describedBy(
                        profileErrors.contactEmail &&
                          "organization-contact-email-error",
                      )}
                      onChange={(event) =>
                        onProfileChange("contactEmail", event.target.value)
                      }
                      {...focusHandlers("contactEmail")}
                    />
                    <RowError id="organization-contact-email-error">
                      {profileErrors.contactEmail}
                    </RowError>
                  </SettingsRow>
                  <SettingsRow
                    label="Contact phone"
                    htmlFor="organization-contact-phone"
                  >
                    <Input
                      id="organization-contact-phone"
                      value={profile.contactPhone ?? ""}
                      maxLength={profileLimits.contactPhone}
                      aria-invalid={Boolean(profileErrors.contactPhone)}
                      aria-describedby={describedBy(
                        profileErrors.contactPhone &&
                          "organization-contact-phone-error",
                      )}
                      onChange={(event) =>
                        onProfileChange("contactPhone", event.target.value)
                      }
                      {...focusHandlers("contactPhone")}
                    />
                    <RowError id="organization-contact-phone-error">
                      {profileErrors.contactPhone}
                    </RowError>
                  </SettingsRow>
                  <SettingsRow
                    label="Postal address"
                    htmlFor="organization-postal-address"
                  >
                    <Textarea
                      id="organization-postal-address"
                      value={profile.postalAddress ?? ""}
                      maxLength={profileLimits.postalAddress}
                      aria-invalid={Boolean(profileErrors.postalAddress)}
                      aria-describedby={describedBy(
                        profileErrors.postalAddress &&
                          "organization-postal-address-error",
                      )}
                      onChange={(event) =>
                        onProfileChange("postalAddress", event.target.value)
                      }
                      {...focusHandlers("postalAddress")}
                    />
                    <RowError id="organization-postal-address-error">
                      {profileErrors.postalAddress}
                    </RowError>
                  </SettingsRow>
                </>
              ) : (
                CONTACT_ROWS.map(({ id, label, multiline }) => (
                  <PlaceholderRow
                    key={id}
                    id={id}
                    label={label}
                    loading
                    control={<LoadingInput id={id} multiline={multiline} />}
                  />
                ))
              )}
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      <SettingsColumns
        ruled={false}
        left={
          <SettingsGroup title="Region">
            {ready ? (
              <>
                <SettingsRow label="Format" htmlFor="locale">
                  <div className={hiddenFieldLabel}>
                    <SearchSelect
                      id="locale"
                      popupClassName="slim-ui"
                      label="Regional format"
                      value={current.locale}
                      disabled={editDisabled}
                      options={localeOptions.map((tag) => ({
                        value: tag,
                        label: organizationLocaleLabel(tag),
                      }))}
                      onValueChange={(value) => changeSetting("locale", value)}
                    />
                  </div>
                </SettingsRow>
                <SettingsRow label="Timezone" htmlFor="timezone">
                  <div className={hiddenFieldLabel}>
                    <SearchSelect
                      id="timezone"
                      popupClassName="slim-ui"
                      label="Timezone"
                      value={current.timezone}
                      disabled={editDisabled}
                      options={timezoneOptions}
                      onValueChange={(value) =>
                        changeSetting("timezone", value)
                      }
                    />
                  </div>
                </SettingsRow>
                <SettingsRow label="Currency" htmlFor="currency">
                  <div className={hiddenFieldLabel}>
                    <SearchSelect
                      id="currency"
                      popupClassName="slim-ui"
                      label="Currency"
                      value={current.currency}
                      disabled={editDisabled}
                      options={currencyOptions}
                      onValueChange={(value) =>
                        changeSetting("currency", value)
                      }
                    />
                  </div>
                </SettingsRow>
                <SettingsRow label="Week starts" htmlFor="week-start">
                  <div className="min-w-0 md:max-w-48">
                    <NativeSelect
                      id="week-start"
                      className="w-full"
                      aria-label="Week starts on"
                      value={
                        current.week === "Monday" || current.week === "Sunday"
                          ? current.week
                          : ""
                      }
                      placeholder={
                        current.week === "Monday" || current.week === "Sunday"
                          ? undefined
                          : "Choose a valid option"
                      }
                      aria-invalid={Boolean(errors.week)}
                      aria-describedby={describedBy(
                        errors.week && "week-start-error",
                      )}
                      onChange={(event) =>
                        changeSetting("week", event.target.value)
                      }
                    >
                      <NativeSelectOption value="Monday">
                        Monday
                      </NativeSelectOption>
                      <NativeSelectOption value="Sunday">
                        Sunday
                      </NativeSelectOption>
                    </NativeSelect>
                  </div>
                  <RowError id="week-start-error">{errors.week}</RowError>
                </SettingsRow>
                <SettingsRow label="Business hours" htmlFor="business-hours">
                  <Input
                    id="business-hours"
                    maxLength={200}
                    value={current.hours}
                    aria-invalid={Boolean(errors.hours)}
                    aria-describedby={describedBy(
                      "business-hours-description",
                      errors.hours && "business-hours-error",
                    )}
                    onChange={(event) =>
                      changeSetting("hours", event.target.value)
                    }
                    className="md:max-w-48"
                  />
                  <RowNote id="business-hours-description">
                    Use 24-hour time and a dash, for example 09:00–18:00.
                  </RowNote>
                  <RowError id="business-hours-error">{errors.hours}</RowError>
                </SettingsRow>
              </>
            ) : (
              <>
                <PlaceholderRow
                  id="locale"
                  label="Format"
                  loading={workspaceLoading}
                  control={
                    <div className={hiddenFieldLabel}>
                      <SearchSelect
                        id="locale"
                        popupClassName="slim-ui"
                        label="Regional format"
                        value=""
                        disabled
                        options={localeOptions.map((tag) => ({
                          value: tag,
                          label: organizationLocaleLabel(tag),
                        }))}
                        onValueChange={() => undefined}
                      />
                    </div>
                  }
                />
                <PlaceholderRow
                  id="timezone"
                  label="Timezone"
                  loading={workspaceLoading}
                  control={
                    <div className={hiddenFieldLabel}>
                      <SearchSelect
                        id="timezone"
                        popupClassName="slim-ui"
                        label="Timezone"
                        value=""
                        disabled
                        options={timezoneOptions}
                        onValueChange={() => undefined}
                      />
                    </div>
                  }
                />
                <PlaceholderRow
                  id="currency"
                  label="Currency"
                  loading={workspaceLoading}
                  control={
                    <div className={hiddenFieldLabel}>
                      <SearchSelect
                        id="currency"
                        popupClassName="slim-ui"
                        label="Currency"
                        value=""
                        disabled
                        options={currencyOptions}
                        onValueChange={() => undefined}
                      />
                    </div>
                  }
                />
                <PlaceholderRow
                  id="week-start"
                  label="Week starts"
                  loading={workspaceLoading}
                  control={
                    <div className="min-w-0 md:max-w-48">
                      <NativeSelect
                        id="week-start"
                        className="w-full"
                        aria-label="Week starts on"
                        value=""
                        placeholder="Choose a valid option"
                        disabled
                        onChange={() => undefined}
                      >
                        <NativeSelectOption value="Monday">
                          Monday
                        </NativeSelectOption>
                        <NativeSelectOption value="Sunday">
                          Sunday
                        </NativeSelectOption>
                      </NativeSelect>
                    </div>
                  }
                />
                <PlaceholderRow
                  id="business-hours"
                  label="Business hours"
                  loading={workspaceLoading}
                  control={<LoadingInput id="business-hours" />}
                />
              </>
            )}
          </SettingsGroup>
        }
        right={
          <>
            <SettingsGroup
              title="Look"
              hint="Words and layout stay the same; each person still picks light or dark."
            >
              <OrganizationLook
                theme={theme}
                onChange={onThemeChange}
                disabled={editDisabled}
              />
            </SettingsGroup>

            <SettingsGroup
              title="New departments"
              hint="Each department added in the Sandbox from now on starts with these."
              className="border-b-0"
            >
              {ready && setupDefaults ? (
                <SetupDefaultsRow
                  value={setupDefaults}
                  onChange={onSetupDefaultChange}
                />
              ) : (
                <SetupDefaultsRow
                  value={NO_SETUP_DEFAULTS}
                  onChange={() => undefined}
                />
              )}
            </SettingsGroup>
          </>
        }
      />
    </fieldset>
  );
}

/** The "New departments" boxes before the read: real labels, no choice yet. */
const NO_SETUP_DEFAULTS: DepartmentSetupDefaults = {
  groups: false,
  dashboard: false,
  category: false,
  channel: false,
};

/** The Contact fields before the read. */
const CONTACT_ROWS = [
  { id: "organization-contact-email", label: "Contact email" },
  { id: "organization-contact-phone", label: "Contact phone" },
  {
    id: "organization-postal-address",
    label: "Postal address",
    multiline: true,
  },
];

const profileLimits: Record<WorkspaceProfileField, number> = {
  legalName: 200,
  description: 2000,
  contactEmail: 254,
  contactPhone: 50,
  postalAddress: 2000,
};

/**
 * "Created at publish" (plan 11.2, SD2, BE-SD6): the Setup popover's four
 * checkboxes in its order and words (B9), then the Board as text. With
 * Category off, the SD14 line shows under it. Rows are 44px below 1280px,
 * label included, and 32px from it.
 */
function SetupDefaultsRow({
  value,
  onChange,
}: {
  value: DepartmentSetupDefaults;
  onChange: (item: keyof DepartmentSetupDefaults, on: boolean) => void;
}) {
  const id = useId();
  return (
    <SettingsRow label="Created at publish">
      {/* One child keeps the group's rows tight, as the old group div did. */}
      <div className="grid min-w-0">
        {SETUP_ITEMS.map(({ item, label, detail }) => {
          const itemId = `${id}-${item}`;
          const noteId = `${itemId}-note`;
          // SD14: a cleared category puts the channel in no category.
          const note =
            item === "category" && !value.category
              ? "The channel goes in no category."
              : null;
          return (
            <div key={item} className="grid min-w-0">
              <div className="flex min-h-11 min-w-0 items-center gap-2 xl:min-h-8">
                <Checkbox
                  id={itemId}
                  checked={value[item]}
                  aria-describedby={note ? noteId : undefined}
                  onCheckedChange={(checked) =>
                    onChange(item, checked === true)
                  }
                />
                <label
                  htmlFor={itemId}
                  className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-2 text-sm xl:min-h-8"
                >
                  {label}
                  {detail ? (
                    <span className="text-muted-foreground text-xs">
                      · {detail}
                    </span>
                  ) : null}
                </label>
              </div>
              {note ? (
                <p
                  id={noteId}
                  className="text-warn-text -mt-1 ml-6 flex items-start gap-2 pb-1 text-xs"
                >
                  <TriangleAlert
                    aria-hidden="true"
                    className="mt-px size-3.5 shrink-0"
                  />
                  {note}
                </p>
              ) : null}
            </div>
          );
        })}
        <p className="text-muted-foreground flex min-h-11 items-center pl-6 text-sm xl:min-h-8">
          Board · always created
        </p>
      </div>
    </SettingsRow>
  );
}

function PlaceholderRow({
  id,
  label,
  loading,
  control,
}: {
  id: string;
  label: string;
  loading: boolean;
  /** The real disabled shell; only the fetched value is a shimmer. */
  control: ReactNode;
}) {
  return (
    <LoadingRegion
      loading={loading}
      label={`Loading ${label.toLowerCase()}…`}
      skeleton={
        <SettingsRow label={label} htmlFor={id}>
          {control}
        </SettingsRow>
      }
    >
      <SettingsRow label={label} htmlFor={id}>
        <p
          id={id}
          role="status"
          className="text-muted-foreground flex min-h-10 items-center text-sm"
        >
          Unavailable
        </p>
      </SettingsRow>
    </LoadingRegion>
  );
}

/**
 * A text field that waits for data: the real labelled, disabled input with a
 * short shimmer where the value will be — never a bar the size of the whole
 * control.
 */
function LoadingInput({
  id,
  multiline = false,
}: {
  id: string;
  multiline?: boolean;
}) {
  const Field = multiline ? Textarea : Input;
  return (
    <div className="relative min-w-0">
      <Field id={id} disabled value="" aria-hidden="true" tabIndex={-1} />
      <div className="pointer-events-none absolute top-0 left-3 flex h-11 items-center xl:h-8">
        <Skeleton height={8} width="40%" className="rounded-full" />
      </div>
    </div>
  );
}
