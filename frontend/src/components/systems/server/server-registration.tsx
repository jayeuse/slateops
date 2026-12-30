"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useId, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DataTableCard,
  dataTableHeadClassName,
} from "@/components/ui/data-table";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldControl,
  FieldError,
  FieldErrorText,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LoadingRegion } from "@/components/ui/loading-region";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ReadError } from "@/components/ui/read-error";
import { SkeletonRows } from "@/components/ui/skeleton-parts";
import { StatusWord } from "@/components/ui/status-word";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiErrorReference } from "@/lib/api-errors";
import { cn } from "@/lib/utils";

import { CardHeader, cardClassName } from "../manage/components/panel-ui";
import { useWorkspaceInteractionSuspended } from "../shared/runtime/workspace-identity";
import {
  registrationModeSchema,
  serverRegistrationOptions,
  type RegistrationCodeItem,
} from "./adapters/server-registration-api";
import { ServerPage } from "./server-page";
import {
  EndCodeDialog,
  MakeCodeDialog,
  SaveRegistrationDialog,
} from "./server-registration-dialogs";
import {
  CODE_STATUS_META,
  REGISTRATION_MODE_CHOICES,
  codeStatusWord,
  codeUsesText,
  draftFromRegistration,
  registrationSettingsDirty,
  utcDayText,
  validateRegistrationSettings,
  type RegistrationSettingsDraft,
} from "./server-registration-rules";

type OpenDialog =
  | { kind: "save"; key: number; opener: HTMLElement | null }
  | { kind: "make-code"; key: number; opener: HTMLElement | null }
  | {
      kind: "end-code";
      key: number;
      code: RegistrationCodeItem;
      opener: HTMLElement | null;
    };

/** Server admin controls for public registration, codes, and 14-day counts. */
export function ServerRegistration() {
  const id = useId();
  const suspended = useWorkspaceInteractionSuspended();
  const query = useQuery({
    ...serverRegistrationOptions(),
    enabled: !suspended,
  });
  const data = query.data;
  const [draft, setDraft] = useState<{
    revision: number;
    values: RegistrationSettingsDraft;
  } | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogCount = useRef(0);

  const savedValues = data ? draftFromRegistration(data) : null;
  const currentValues = draft?.values ?? savedValues;
  const dirty =
    savedValues !== null && currentValues !== null
      ? registrationSettingsDirty(savedValues, currentValues)
      : false;
  const staleDraft =
    data !== undefined && draft !== null && draft.revision !== data.revision;
  const validationErrors =
    data && currentValues
      ? validateRegistrationSettings(currentValues, data.email_ready)
      : {};
  const hasValidationErrors = Object.keys(validationErrors).length > 0;

  function updateDraft(patch: Partial<RegistrationSettingsDraft>) {
    if (!data || !currentValues) return;
    setDraft((current) => ({
      revision: current?.revision ?? data.revision,
      values: { ...(current?.values ?? currentValues), ...patch },
    }));
  }

  function openSave(opener: HTMLElement) {
    dialogCount.current += 1;
    setDialog({ kind: "save", key: dialogCount.current, opener });
    setDialogOpen(true);
  }

  function openMakeCode(opener: HTMLElement) {
    dialogCount.current += 1;
    setDialog({ kind: "make-code", key: dialogCount.current, opener });
    setDialogOpen(true);
  }

  function openEndCode(code: RegistrationCodeItem, opener: HTMLElement) {
    dialogCount.current += 1;
    setDialog({ kind: "end-code", key: dialogCount.current, code, opener });
    setDialogOpen(true);
  }

  const saveBlockedReason = !dirty
    ? "Change a setting first."
    : staleDraft
      ? "Load the newest settings before saving."
      : hasValidationErrors
        ? "Fix the highlighted fields first."
        : null;

  return (
    <ServerPage
      title="Registration"
      actions={
        <Button
          type="button"
          variant="ghost"
          aria-busy={query.isFetching || undefined}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              query.isFetching && data ? "motion-safe:animate-spin" : undefined
            }
          />
          Refresh
        </Button>
      }
    >
      {query.isError ? (
        <ReadError
          message={
            data
              ? "Registration settings could not be refreshed. The last values are still shown."
              : "Registration settings could not be loaded."
          }
          reference={apiErrorReference(query.error)}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      <LoadingRegion
        loading={query.isPending}
        label="Loading registration settings…"
        skeleton={
          <div className="flex flex-col gap-4">
            <DataTableCard>
              <SkeletonRows
                cells={[{ kind: "text" }, { kind: "text", width: 120 }]}
                grid="minmax(0,1fr) 12rem"
                rows={4}
                seed={71}
              />
            </DataTableCard>
            <DataTableCard>
              <SkeletonRows
                cells={[
                  { kind: "text" },
                  { kind: "text", width: 96 },
                  { kind: "text", width: 64 },
                  { kind: "text", width: 64 },
                ]}
                grid="minmax(0,1fr) 8rem 6rem 6rem"
                rows={3}
                seed={73}
              />
            </DataTableCard>
          </div>
        }
      >
        {data && currentValues ? (
          <div className="flex min-w-0 flex-col gap-4">
            {!data.email_ready ? (
              <Alert variant="warning">
                Email is not set up. Registration needs email to send links.{" "}
                <Link
                  href={"/server?view=email" as Route}
                  className="text-action-text inline-flex min-h-11 items-center rounded-sm font-medium underline underline-offset-4 xl:min-h-0"
                >
                  Open Email
                </Link>
              </Alert>
            ) : null}

            <section
              aria-labelledby={`${id}-settings-title`}
              className={cardClassName}
            >
              <CardHeader id={`${id}-settings-title`}>Settings</CardHeader>
              <div className="flex flex-col gap-4 p-4">
                {staleDraft ? (
                  <Alert variant="warning" role="alert">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        These settings changed elsewhere. Load the newest values
                        before saving.
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setDraft(null)}
                      >
                        Load latest
                      </Button>
                    </div>
                  </Alert>
                ) : null}

                <FieldSet className="gap-2">
                  <FieldLegend id={`${id}-mode-legend`}>
                    Registration mode
                  </FieldLegend>
                  <RadioGroup
                    aria-labelledby={`${id}-mode-legend`}
                    aria-describedby={
                      validationErrors.mode ? `${id}-mode-error` : undefined
                    }
                    value={currentValues.mode}
                    onValueChange={(value) => {
                      const parsed = registrationModeSchema.safeParse(value);
                      if (parsed.success) updateDraft({ mode: parsed.data });
                    }}
                    className="grid gap-2 sm:grid-cols-3"
                  >
                    {REGISTRATION_MODE_CHOICES.map((choice) => (
                      <div
                        key={choice.value}
                        className="border-border hover:bg-tint-hover rounded-concentric border p-3"
                      >
                        <label className="flex min-h-11 cursor-pointer items-center gap-3 xl:min-h-8">
                          <RadioGroupItem
                            value={choice.value}
                            aria-labelledby={`${id}-mode-${choice.value}`}
                            aria-describedby={`${id}-mode-${choice.value}-desc`}
                          />
                          <span
                            id={`${id}-mode-${choice.value}`}
                            className="text-sm font-medium"
                          >
                            {choice.label}
                          </span>
                        </label>
                        <p
                          id={`${id}-mode-${choice.value}-desc`}
                          className="text-muted-foreground pl-7 text-xs"
                        >
                          {choice.description}
                        </p>
                      </div>
                    ))}
                  </RadioGroup>
                  {validationErrors.mode ? (
                    <FieldErrorText id={`${id}-mode-error`}>
                      {validationErrors.mode}
                    </FieldErrorText>
                  ) : null}
                </FieldSet>

                <div className="grid gap-4 sm:grid-cols-3">
                  <Field invalid={Boolean(validationErrors.supportEmail)}>
                    <FieldLabel htmlFor={`${id}-support-email`}>
                      Support address
                    </FieldLabel>
                    <FieldControl
                      render={
                        <Input
                          id={`${id}-support-email`}
                          type="email"
                          autoComplete="off"
                          placeholder="help@example.com"
                          aria-invalid={Boolean(validationErrors.supportEmail)}
                          aria-describedby={
                            validationErrors.supportEmail
                              ? `${id}-support-email-error`
                              : undefined
                          }
                          value={currentValues.supportEmail}
                          onChange={(event) =>
                            updateDraft({ supportEmail: event.target.value })
                          }
                        />
                      }
                    />
                    {validationErrors.supportEmail ? (
                      <FieldError match id={`${id}-support-email-error`}>
                        {validationErrors.supportEmail}
                      </FieldError>
                    ) : null}
                  </Field>

                  <Field invalid={Boolean(validationErrors.termsUrl)}>
                    <FieldLabel htmlFor={`${id}-terms-url`}>
                      Terms address
                    </FieldLabel>
                    <FieldControl
                      render={
                        <Input
                          id={`${id}-terms-url`}
                          type="url"
                          autoComplete="off"
                          placeholder="https://example.com/terms"
                          aria-invalid={Boolean(validationErrors.termsUrl)}
                          aria-describedby={
                            validationErrors.termsUrl
                              ? `${id}-terms-url-error`
                              : undefined
                          }
                          value={currentValues.termsUrl}
                          onChange={(event) =>
                            updateDraft({ termsUrl: event.target.value })
                          }
                        />
                      }
                    />
                    {validationErrors.termsUrl ? (
                      <FieldError match id={`${id}-terms-url-error`}>
                        {validationErrors.termsUrl}
                      </FieldError>
                    ) : null}
                  </Field>

                  <Field invalid={Boolean(validationErrors.termsVersion)}>
                    <FieldLabel htmlFor={`${id}-terms-version`}>
                      Terms version
                    </FieldLabel>
                    <FieldControl
                      render={
                        <Input
                          id={`${id}-terms-version`}
                          type="text"
                          autoComplete="off"
                          maxLength={50}
                          placeholder="2027-01"
                          aria-invalid={Boolean(validationErrors.termsVersion)}
                          aria-describedby={
                            validationErrors.termsVersion
                              ? `${id}-terms-version-error`
                              : undefined
                          }
                          value={currentValues.termsVersion}
                          onChange={(event) =>
                            updateDraft({ termsVersion: event.target.value })
                          }
                        />
                      }
                    />
                    {validationErrors.termsVersion ? (
                      <FieldError match id={`${id}-terms-version-error`}>
                        {validationErrors.termsVersion}
                      </FieldError>
                    ) : null}
                  </Field>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <DisabledReason stable reason={saveBlockedReason}>
                    <Button
                      type="button"
                      disabled={saveBlockedReason !== null}
                      onClick={(event) => openSave(event.currentTarget)}
                    >
                      Save
                    </Button>
                  </DisabledReason>
                </div>
              </div>
            </section>

            <section
              aria-labelledby={`${id}-codes-title`}
              className={cn(cardClassName, "overflow-clip")}
            >
              <div className="border-border flex min-h-14 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
                <h2
                  id={`${id}-codes-title`}
                  data-slot="section-title"
                  className="font-semibold"
                >
                  Codes
                </h2>
                <Button
                  type="button"
                  variant="outline"
                  onClick={(event) => openMakeCode(event.currentTarget)}
                >
                  Make a code
                </Button>
              </div>

              {data.codes.length === 0 ? (
                <Empty className="border-0 p-6">
                  <EmptyHeader>
                    <EmptyTitle>No codes yet</EmptyTitle>
                    <EmptyDescription>
                      Make a code to let people register in code mode.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  <div className="hidden md:block">
                    <Table aria-label="Registration codes">
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead
                            scope="col"
                            className={dataTableHeadClassName}
                          >
                            Note
                          </TableHead>
                          <TableHead
                            scope="col"
                            className={dataTableHeadClassName}
                          >
                            Ends
                          </TableHead>
                          <TableHead
                            scope="col"
                            className={dataTableHeadClassName}
                          >
                            Uses
                          </TableHead>
                          <TableHead
                            scope="col"
                            className={dataTableHeadClassName}
                          >
                            Status
                          </TableHead>
                          <TableHead
                            scope="col"
                            className={cn(dataTableHeadClassName, "text-right")}
                          >
                            Actions
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.codes.map((code) => {
                          const label = code.note.trim() || "No note";
                          const meta = CODE_STATUS_META[code.status];
                          return (
                            <TableRow key={code.id}>
                              <TableCell className="px-3 py-2 font-medium wrap-anywhere">
                                {label}
                              </TableCell>
                              <TableCell className="px-3 py-2 whitespace-nowrap tabular-nums">
                                {utcDayText(code.ends_at)}
                              </TableCell>
                              <TableCell className="px-3 py-2 whitespace-nowrap tabular-nums">
                                {codeUsesText(code.uses, code.max_uses)}
                              </TableCell>
                              <TableCell className="px-3 py-2">
                                <StatusWord
                                  word={codeStatusWord(code.status)}
                                  tone={meta.tone}
                                />
                              </TableCell>
                              <TableCell className="px-3 py-2 text-right">
                                {code.status === "active" ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-label={
                                      code.note.trim()
                                        ? `End code ${code.note.trim()}`
                                        : "End code"
                                    }
                                    onClick={(event) =>
                                      openEndCode(code, event.currentTarget)
                                    }
                                  >
                                    End code
                                  </Button>
                                ) : null}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                  <ul
                    aria-label="Registration codes"
                    className="divide-border divide-y md:hidden"
                  >
                    {data.codes.map((code) => {
                      const label = code.note.trim() || "No note";
                      const meta = CODE_STATUS_META[code.status];
                      return (
                        <li
                          key={code.id}
                          className="flex min-w-0 flex-col gap-2 px-4 py-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="min-w-0 font-medium wrap-anywhere">
                              {label}
                            </span>
                            <StatusWord
                              word={codeStatusWord(code.status)}
                              tone={meta.tone}
                            />
                          </div>
                          <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
                            <span>Ends {utcDayText(code.ends_at)}</span>
                            <span>
                              {codeUsesText(code.uses, code.max_uses)}
                            </span>
                          </div>
                          {code.status === "active" ? (
                            <Button
                              type="button"
                              variant="outline"
                              className="self-start"
                              aria-label={
                                code.note.trim()
                                  ? `End code ${code.note.trim()}`
                                  : "End code"
                              }
                              onClick={(event) =>
                                openEndCode(code, event.currentTarget)
                              }
                            >
                              End code
                            </Button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>

            <section
              aria-labelledby={`${id}-days-title`}
              className={cn(cardClassName, "overflow-clip")}
            >
              <CardHeader id={`${id}-days-title`}>Last 14 days</CardHeader>
              {data.days.length === 0 ? (
                <p className="text-muted-foreground p-4 text-sm">
                  No registration counts yet.
                </p>
              ) : (
                <Table aria-label="Last 14 days">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead scope="col" className={dataTableHeadClassName}>
                        Day
                      </TableHead>
                      <TableHead
                        scope="col"
                        className={cn(dataTableHeadClassName, "text-right")}
                      >
                        Started
                      </TableHead>
                      <TableHead
                        scope="col"
                        className={cn(dataTableHeadClassName, "text-right")}
                      >
                        Finished
                      </TableHead>
                      <TableHead
                        scope="col"
                        className={cn(dataTableHeadClassName, "text-right")}
                      >
                        Refused
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.days.map((row) => (
                      <TableRow key={row.day}>
                        <TableHead
                          scope="row"
                          className="text-foreground px-3 py-2 font-normal whitespace-nowrap tabular-nums"
                        >
                          {utcDayText(row.day)}
                        </TableHead>
                        <TableCell className="px-3 py-2 text-right tabular-nums">
                          {row.started}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">
                          {row.finished}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">
                          {row.refused}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          </div>
        ) : null}
      </LoadingRegion>

      {dialog?.kind === "save" && data && currentValues ? (
        <SaveRegistrationDialog
          key={dialog.key}
          open={dialogOpen && !suspended}
          draft={currentValues}
          revision={draft?.revision ?? data.revision}
          opener={dialog.opener}
          onSaved={() => setDraft(null)}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === "make-code" ? (
        <MakeCodeDialog
          key={dialog.key}
          open={dialogOpen && !suspended}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === "end-code" ? (
        <EndCodeDialog
          key={dialog.key}
          open={dialogOpen && !suspended}
          code={dialog.code}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}
    </ServerPage>
  );
}
