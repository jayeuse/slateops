"use client";

import { ArrowRight, Layers, UserRound } from "lucide-react";
import { useState } from "react";

import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { Alert } from "@/components/ui/alert";
import { ReadError } from "@/components/ui/read-error";
import { SaveFooter } from "@/components/ui/save-footer";
import { Button } from "@/components/ui/button";
import { SkeletonText } from "@/components/ui/skeleton-parts";
import type { OrganizationTheme } from "@/lib/appearance-preferences";
import { cn } from "@/lib/utils";
import { WorkspaceLogo } from "../../shared/runtime/workspace-logo";
import {
  organizationLocaleLabel,
  type DepartmentSetupDefaults,
  type ManageWorkspaceProfile,
  type WorkspaceProfileFormFields,
  type WorkspaceProfileField,
} from "../adapters/workspace-api";
import { readableTimezone } from "@/lib/timezone-options";
import { OrganizationEditor } from "./organization-editor";
import { LookSwatch } from "./organization-look";
import { OrganizationReader } from "./organization-reader";
import type { SettingsPanelForm } from "./panel-ui";

export type OrganizationPreviewField = "name" | "mark" | WorkspaceProfileField;

export type OrganizationLogoProps = {
  blob: Blob | null | undefined;
  concealed: boolean;
  selection: { kind: "none" | "removed" } | { kind: "selected"; name: string };
  error: string;
  notice: string;
  /** The logo upload waits for file capacity on the server. */
  waiting?: boolean;
  /** Settings saved, but the replaced logo file is not removed yet. */
  cleanupPending: boolean;
  onSelect: (file: File) => void;
  onRemove: () => void;
  onCheckUpload?: () => void;
  onRetryCleanup?: () => void;
  onRetryImage?: () => void;
};

type OrganizationPanelProps = {
  form: SettingsPanelForm;
  /** Changes in the draft, for the footer chip. */
  unsavedCount: number;
  /** A save landed but its readback failed; the draft waits for a fresh read. */
  checkingSaved: boolean;
  /** A save or load error for the footer; the page shows it otherwise. */
  saveError: string;
  saveErrorReference?: string;
  regionalDate: string;
  regionalCurrency: string;
  workspace: ManageWorkspaceProfile | undefined;
  workspaceLoading: boolean;
  workspaceLoadFailed: boolean;
  /** The failed settings read's request ID, shown as its error reference. */
  workspaceLoadReference?: string;
  onRetryWorkspace: () => void;
  staleRevision: boolean;
  theme: OrganizationTheme;
  onThemeChange: (theme: OrganizationTheme) => void;
  /** A verified account that cannot change the settings (MD5). */
  readOnly: boolean;
  editDisabled: boolean;
  /** A save is running: Save reads "Saving…" and keeps focus. */
  saving: boolean;
  profile: WorkspaceProfileFormFields | undefined;
  profileErrors: Partial<Record<WorkspaceProfileField, string>>;
  onProfileChange: (key: WorkspaceProfileField, value: string) => void;
  contactsVisible: boolean;
  /** Access People and the Sandbox open only for an administrator (MD3). */
  relatedAreasVisible: boolean;
  logo: OrganizationLogoProps;
  /** The editor's "New departments" boxes; the reader does not show them. */
  setupDefaults: DepartmentSetupDefaults | undefined;
  onSetupDefaultChange: (
    item: keyof DepartmentSetupDefaults,
    on: boolean,
  ) => void;
};

/**
 * Manage › Organization (MD4): the settings panel and the preview. From
 * 1280px the page stays still; the settings fill two columns above their
 * pinned footer once the panel is wide enough (container `org`), so a usual
 * desktop shows every group without scrolling, and the body scrolls only
 * when it must (open Profile, errors, a short window). The preview scrolls
 * on its own. Below 1280px the page scrolls and the preview follows the
 * settings.
 */
export function OrganizationPanel({
  form,
  unsavedCount,
  checkingSaved,
  saveError,
  saveErrorReference,
  regionalDate,
  regionalCurrency,
  workspace,
  workspaceLoading,
  workspaceLoadFailed,
  workspaceLoadReference,
  onRetryWorkspace,
  staleRevision,
  theme,
  onThemeChange,
  readOnly,
  editDisabled,
  saving,
  profile,
  profileErrors,
  onProfileChange,
  contactsVisible,
  relatedAreasVisible,
  logo,
  setupDefaults,
  onSetupDefaultChange,
}: OrganizationPanelProps) {
  const { saveSection, current, changeSetting, errors, clearDraft } = form;
  const [focusedField, setFocusedField] =
    useState<OrganizationPreviewField | null>(null);
  // A field that turns off while it has the focus sends no blur.
  if (focusedField && (readOnly || editDisabled)) setFocusedField(null);
  const organizationName =
    !logo.concealed && workspace
      ? current.name.trim() || "Unnamed organization"
      : "Organization details unavailable";

  return (
    <div className="flex min-w-0 flex-col gap-4 xl:min-h-0 xl:flex-1">
      {workspaceLoadFailed ? (
        <ReadError
          message={
            <>
              The organization settings could not be loaded.
              {workspace ? (
                <span className="text-muted-foreground block">
                  Your last loaded settings are still shown.
                </span>
              ) : null}
            </>
          }
          reference={workspaceLoadReference}
          onRetry={onRetryWorkspace}
        />
      ) : null}
      {staleRevision ? (
        <Alert variant="destructive">
          Organization settings changed. The latest values are loaded. Review
          your changes and save again.
        </Alert>
      ) : null}
      <div className="grid min-w-0 gap-4 xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_21.25rem] xl:grid-rows-[minmax(0,1fr)]">
        <section
          aria-label="Organization settings"
          className="bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col border xl:min-h-0"
        >
          {readOnly ? (
            <div className="@container/org relative min-w-0 px-4 pb-2 sm:px-6 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
              <OrganizationReader
                saved={current}
                workspace={workspace}
                loading={workspaceLoading && !workspace}
                theme={theme}
                profile={profile}
                contactsVisible={contactsVisible}
                logo={logo}
                organizationName={organizationName}
              />
            </div>
          ) : (
            <form
              className="flex min-w-0 flex-1 flex-col xl:min-h-0"
              onSubmit={(event) => {
                event.preventDefault();
                void saveSection("organization");
              }}
            >
              <div className="@container/org relative min-w-0 px-4 pb-2 sm:px-6 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
                <OrganizationEditor
                  current={current}
                  errors={errors}
                  changeSetting={(key, value) =>
                    changeSetting("organization", key, value)
                  }
                  workspace={workspace}
                  workspaceLoading={workspaceLoading}
                  editDisabled={editDisabled}
                  theme={theme}
                  onThemeChange={onThemeChange}
                  profile={profile}
                  profileErrors={profileErrors}
                  onProfileChange={onProfileChange}
                  contactsVisible={contactsVisible}
                  logo={logo}
                  organizationName={organizationName}
                  setupDefaults={setupDefaults}
                  onSetupDefaultChange={onSetupDefaultChange}
                  onFieldFocus={setFocusedField}
                  onFieldBlur={(field) =>
                    setFocusedField((active) =>
                      active === field ? null : active,
                    )
                  }
                />
              </div>
              {workspaceLoading && !workspace ? (
                // No state chip or Save before the settings are known: the
                // footer keeps its frame and height only.
                <div
                  aria-hidden="true"
                  className="bg-card border-border sticky bottom-0 z-10 rounded-b-[var(--radius-container)] border-t px-4 py-3 sm:px-6"
                >
                  <span className="block min-h-11" />
                </div>
              ) : (
                <SaveFooter
                  ariaLabel="Organization actions"
                  unsavedCount={unsavedCount}
                  specialStateLabel={
                    checkingSaved ? "Checking saved changes…" : undefined
                  }
                  savedLabel="Saved"
                  saveLabel={staleRevision ? "Save again" : "Save settings"}
                  error={saveError}
                  errorReference={saveErrorReference}
                  saving={saving}
                  disabled={editDisabled}
                  waitReason={
                    checkingSaved
                      ? "Checking the saved changes first."
                      : editDisabled
                        ? "Wait for the settings to load."
                        : undefined
                  }
                  onDiscard={() => clearDraft("organization")}
                  className="bg-card rounded-b-[var(--radius-container)]"
                />
              )}
            </form>
          )}
        </section>

        <aside className="min-w-0 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain">
          <OrganizationPreview
            workspace={workspace}
            loading={workspaceLoading && !workspace}
            organizationName={organizationName}
            current={current}
            regionalDate={regionalDate}
            regionalCurrency={regionalCurrency}
            logo={logo}
            relatedAreasVisible={relatedAreasVisible}
            live={!readOnly}
            theme={theme}
            profile={readOnly ? undefined : profile}
            contactsVisible={readOnly ? false : contactsVisible}
            focusedField={focusedField}
          />
        </aside>
      </div>
    </div>
  );
}

function previewHighlight(active: boolean) {
  return cn(
    "rounded-[var(--radius-min)] transition-[background-color,box-shadow] duration-(--motion-fast) ease-(--ease-out) motion-reduce:transition-none",
    active && "bg-action-tint shadow-[0_0_0_4px_var(--action-tint)]",
  );
}

/** The live preview: the mark, the name, profile details, and Help contacts. */
function OrganizationPreview({
  workspace,
  loading,
  organizationName,
  current,
  regionalDate,
  regionalCurrency,
  logo,
  relatedAreasVisible,
  live,
  theme,
  profile,
  contactsVisible,
  focusedField,
}: {
  workspace: ManageWorkspaceProfile | undefined;
  /** The settings read is running and nothing is cached yet. */
  loading: boolean;
  organizationName: string;
  current: SettingsPanelForm["current"];
  regionalDate: string;
  regionalCurrency: string;
  logo: OrganizationLogoProps;
  relatedAreasVisible: boolean;
  /** An editor's preview follows the draft; a reader's shows the saved look. */
  live: boolean;
  /** The look, drawn on a piece of the Sandbox canvas. */
  theme: OrganizationTheme;
  profile: WorkspaceProfileFormFields | undefined;
  contactsVisible: boolean;
  focusedField: OrganizationPreviewField | null;
}) {
  const legalName = live && profile ? (profile.legalName?.trim() ?? "") : "";
  const description =
    live && profile ? (profile.description?.trim() ?? "") : "";
  const postalAddress =
    live && profile && contactsVisible
      ? (profile.postalAddress?.trim() ?? "")
      : "";
  const hasProfileText = Boolean(legalName || description || postalAddress);
  const contactEmail =
    live && profile && contactsVisible
      ? (profile.contactEmail?.trim() ?? "")
      : "";
  const contactPhone =
    live && profile && contactsVisible
      ? (profile.contactPhone?.trim() ?? "")
      : "";
  const hasContacts = Boolean(contactEmail || contactPhone);

  return (
    <div
      role="region"
      aria-labelledby="manage-organization-preview-title"
      className="bg-card border-card-edge shadow-card rounded-container min-w-0 border"
    >
      <div className="border-border flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b px-4 py-3">
        <h2
          id="manage-organization-preview-title"
          className="text-base font-semibold"
        >
          Preview
        </h2>
        {live ? (
          <p className="text-muted-foreground text-xs">Updates as you edit</p>
        ) : null}
      </div>
      <div className="grid gap-3 p-4">
        <div className="flex min-w-0 items-center gap-3">
          <span
            data-preview-field="mark"
            data-highlighted={focusedField === "mark" || undefined}
            className={cn(
              "shrink-0",
              previewHighlight(focusedField === "mark"),
            )}
          >
            <WorkspaceLogo
              blob={logo.blob}
              name={organizationName}
              mark={current.logo}
              hidden={logo.concealed}
              className="size-10 rounded-[var(--radius)] text-sm"
            />
          </span>
          <div className="min-w-0">
            {loading && !workspace ? (
              <>
                <SkeletonText size="body" width="70%" />
                <SkeletonText size="label" width="85%" />
              </>
            ) : (
              <>
                <h3
                  data-preview-field="name"
                  data-highlighted={focusedField === "name" || undefined}
                  className={cn(
                    "font-semibold break-words",
                    previewHighlight(focusedField === "name"),
                  )}
                >
                  {workspace
                    ? organizationName
                    : "Organization details unavailable"}
                </h3>
                <p className="text-muted-foreground text-sm break-words">
                  {workspace
                    ? `${organizationLocaleLabel(current.locale)} · ${readableTimezone(current.timezone)}`
                    : "Load the organization settings to preview them here."}
                </p>
              </>
            )}
          </div>
        </div>
        {workspace && hasProfileText ? (
          <div className="grid min-w-0 gap-2 break-words">
            {legalName ? (
              <p
                data-preview-field="legalName"
                data-highlighted={focusedField === "legalName" || undefined}
                className={cn(
                  "text-muted-foreground text-sm break-words",
                  previewHighlight(focusedField === "legalName"),
                )}
              >
                {legalName}
              </p>
            ) : null}
            {description ? (
              <p
                data-preview-field="description"
                data-highlighted={focusedField === "description" || undefined}
                className={cn(
                  "text-foreground/90 text-sm break-words whitespace-pre-line",
                  previewHighlight(focusedField === "description"),
                )}
              >
                {description}
              </p>
            ) : null}
            {postalAddress ? (
              <p
                data-preview-field="postalAddress"
                data-highlighted={focusedField === "postalAddress" || undefined}
                className={cn(
                  "text-muted-foreground text-sm break-words whitespace-pre-line",
                  previewHighlight(focusedField === "postalAddress"),
                )}
              >
                {postalAddress}
              </p>
            ) : null}
          </div>
        ) : null}
        {logo.onRetryImage ? (
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            onClick={logo.onRetryImage}
            aria-label="Try again: logo"
          >
            Try again
          </Button>
        ) : null}
        <dl className="divide-border divide-y">
          {(
            [
              ["Date and time", regionalDate],
              ["Currency format", regionalCurrency],
              ["Working week", `${current.week} · ${current.hours}`],
            ] as const
          ).map(([label, value]) => (
            <div
              key={label}
              className="flex min-h-9 min-w-0 items-center justify-between gap-4 py-1"
            >
              <dt className="text-muted-foreground text-sm">{label}</dt>
              <dd className="min-w-0 text-right text-sm font-medium break-words tabular-nums">
                {workspace ? (
                  value
                ) : loading ? (
                  <SkeletonText
                    size="label"
                    width={96}
                    className="ml-auto w-fit"
                  />
                ) : (
                  "Unavailable"
                )}
              </dd>
            </div>
          ))}
        </dl>
        {/* The look on a piece of the Sandbox canvas; the look picker names
            it, and a look never changes the page's words. */}
        <LookSwatch theme={theme} />
      </div>
      {live && workspace && profile && contactsVisible ? (
        <section
          aria-label="Help preview"
          className="border-border border-t px-4 py-3"
        >
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-semibold">
              Contact your administrator
            </h3>
            <span className="text-muted-foreground text-xs">In Help</span>
          </div>
          {hasContacts ? (
            <dl className="grid gap-2 text-sm">
              <div
                data-preview-field="contactEmail"
                data-highlighted={focusedField === "contactEmail" || undefined}
                className={cn(
                  "grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2",
                  previewHighlight(focusedField === "contactEmail"),
                )}
              >
                <dt className="text-muted-foreground">Email</dt>
                <dd className="min-w-0 break-words">
                  {contactEmail || "Not provided"}
                </dd>
              </div>
              <div
                data-preview-field="contactPhone"
                data-highlighted={focusedField === "contactPhone" || undefined}
                className={cn(
                  "grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2",
                  previewHighlight(focusedField === "contactPhone"),
                )}
              >
                <dt className="text-muted-foreground">Phone</dt>
                <dd className="min-w-0 break-words">
                  {contactPhone || "Not provided"}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-muted-foreground text-sm">
              Administrator contacts have not been configured.
            </p>
          )}
        </section>
      ) : null}
      {relatedAreasVisible ? (
        <nav
          aria-label="Related workspace areas"
          className="divide-border border-border divide-y border-t"
        >
          {(
            [
              ["/access?view=people", UserRound, "People and groups"],
              ["/sandbox?section=build", Layers, "Sandbox"],
            ] as const
          ).map(([href, Icon, label]) => (
            <GuardedWorkspaceLink
              key={href}
              href={href}
              className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11 items-center gap-2 px-4 text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2"
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{label}</span>
              <ArrowRight
                className="text-muted-foreground size-4 shrink-0"
                aria-hidden="true"
              />
            </GuardedWorkspaceLink>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
