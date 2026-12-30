"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { ApiError } from "@/lib/api";
import { apiErrorReference, isStaleRevision } from "@/lib/api-errors";
import { useErrorText } from "@/lib/use-error-text";

import {
  InstallationPolicyControls,
  SessionTimeoutRow,
} from "../access/components/security-policy-form";
import { FactRowsSkeleton } from "../manage/components/manage-loading-skeletons";
import { CardHeader, cardClassName } from "../manage/components/panel-ui";
import {
  serverMaintenanceKeys,
  serverRulesOptions,
  updateServerRules,
  type ServerRules,
} from "./adapters/server-maintenance-api";
import {
  serverRulesChangedSummary,
  serverRulesErrors,
  serverRulesFormFields,
  serverRulesPatch,
  type ServerRulesFormDraft,
  type ServerRulesFormErrors,
  type ServerRulesFormFields,
} from "./server-security-helpers";

const STALE_RULES_MESSAGE =
  "Policy changed since you opened it. Your draft is kept; review the latest values before saving again.";

export function ServerSecurityRules({ active }: { active: boolean }) {
  const client = useQueryClient();
  const query = useQuery({
    ...serverRulesOptions(),
    enabled: active,
  });
  const [draft, setDraft] = useState<ServerRulesFormDraft>({});
  const [formErrors, setFormErrors] = useState<ServerRulesFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [staleFrom, setStaleFrom] = useState<ServerRules | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [discarded, setDiscarded] = useState<{
    draft: ServerRulesFormDraft;
    stale: boolean;
    staleFrom: ServerRules | null;
  } | null>(null);
  const [saveFailure, setSaveError] = useErrorText();
  const saveError = saveFailure?.message ?? "";
  const command = useRef<AbortController | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  const focusDiscard = useRef(false);

  useEffect(() => () => command.current?.abort(), []);
  useEffect(() => {
    if (discarded) undoRef.current?.focus();
  }, [discarded]);
  const dirty = query.data
    ? serverRulesPatch(query.data, draft) !== null
    : Object.keys(draft).length > 0;
  useEffect(() => {
    if (!focusDiscard.current || discarded || !dirty) return;
    focusDiscard.current = false;
    discardRef.current?.focus();
  }, [discarded, dirty]);

  const savedFields = query.data ? serverRulesFormFields(query.data) : null;
  const currentFields = savedFields ? { ...savedFields, ...draft } : null;
  const latestSummary =
    stale && query.data ? serverRulesChangedSummary(staleFrom, query.data) : [];

  function changeSetting<K extends keyof ServerRulesFormFields>(
    key: K,
    value: ServerRulesFormFields[K],
  ) {
    if (command.current || !savedFields) return;
    setDraft((previous) => {
      const next = { ...previous, [key]: value };
      if (JSON.stringify(value) === JSON.stringify(savedFields[key]))
        delete next[key];
      return next;
    });
    setFormErrors((errors) => ({ ...errors, [key]: undefined }));
    setSaveError("");
    setJustSaved(false);
    setDiscarded(null);
  }

  function discard() {
    if (command.current) return;
    setDiscarded({ draft, stale, staleFrom });
    setDraft({});
    setFormErrors({});
    setSaveError("");
    setStale(false);
    setStaleFrom(null);
    setRefreshRequired(false);
    setJustSaved(false);
  }

  function undoDiscard() {
    if (!discarded || dirty || command.current) return;
    focusDiscard.current = true;
    setDraft(discarded.draft);
    setStale(discarded.stale);
    setStaleFrom(discarded.staleFrom);
    setDiscarded(null);
  }

  function acceptLatest() {
    if (command.current) return;
    setDraft({});
    setFormErrors({});
    setSaveError("");
    setStale(false);
    setStaleFrom(null);
    setRefreshRequired(false);
    setDiscarded(null);
  }

  async function retryRead() {
    setSaveError("");
    await query.refetch();
    setRefreshRequired(false);
  }

  async function save() {
    if (command.current || !query.data || query.isError || refreshRequired)
      return;
    const saved = query.data;
    const validation = serverRulesErrors({
      ...serverRulesFormFields(saved),
      ...draft,
    });
    setFormErrors(validation);
    if (Object.keys(validation).length > 0) return;
    const patch = serverRulesPatch(saved, draft);
    if (!patch) {
      setDraft({});
      return;
    }
    const controller = new AbortController();
    command.current = controller;
    setSaving(true);
    setSaveError("");
    setJustSaved(false);
    setDiscarded(null);
    try {
      await client.cancelQueries({ queryKey: serverMaintenanceKeys.rules() });
      if (controller.signal.aborted) return;
      const updated = await updateServerRules(patch, controller.signal);
      if (controller.signal.aborted) return;
      client.setQueryData(serverMaintenanceKeys.rules(), updated);
      setDraft({});
      setFormErrors({});
      setStale(false);
      setStaleFrom(null);
      setRefreshRequired(false);
      setJustSaved(true);
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (isStaleRevision(caught)) {
        setStaleFrom(saved);
        setStale(true);
        setRefreshRequired(true);
        try {
          await client.fetchQuery({
            ...serverRulesOptions(),
            staleTime: 0,
          });
          if (!controller.signal.aborted) setRefreshRequired(false);
        } catch (readFailure) {
          if (!controller.signal.aborted)
            setSaveError(
              "The latest rules could not be loaded. Try again before saving again.",
              readFailure,
            );
        }
      } else {
        setSaveError(
          caught instanceof ApiError && caught.status === 422
            ? "Check the rule values. Your changes are still here."
            : caught instanceof ApiError &&
                (caught.status === 403 || caught.status === 404)
              ? "Only the server admin can change these rules."
              : "The rules could not be saved. Try again.",
          caught,
        );
      }
    } finally {
      if (command.current === controller) {
        command.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <section
      aria-labelledby="server-rules-heading"
      className={`${cardClassName} flex min-w-0 flex-col overflow-clip`}
    >
      <CardHeader id="server-rules-heading">Rules</CardHeader>
      <div className="min-w-0 p-4">
        {query.isError && !savedFields ? (
          <ReadError
            message={
              query.error instanceof ApiError &&
              (query.error.status === 403 || query.error.status === 404)
                ? "Only the server admin can review these rules."
                : "Server rules could not be loaded."
            }
            reference={
              query.error instanceof ApiError && query.error.status === 403
                ? null
                : apiErrorReference(query.error)
            }
            retrying={query.isFetching}
            onRetry={() => void retryRead()}
          />
        ) : (
          <LoadingRegion
            loading={query.isPending}
            label="Loading server rules…"
            skeleton={
              <FactRowsSkeleton
                labels={[
                  "Session timeout",
                  "Minimum password length",
                  "Keep session history",
                  "Failed attempts before lockout",
                ]}
                seed={311}
                rowClassName="grid min-w-0 grid-cols-1 gap-2 py-1 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-4"
              />
            }
          >
            {savedFields && currentFields ? (
              <form
                noValidate
                className="flex min-w-0 flex-col gap-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                {stale ? (
                  <Alert role="alert" variant="warning">
                    <p>{STALE_RULES_MESSAGE}</p>
                    {latestSummary.length > 0 ? (
                      <dl className="mt-2 grid min-w-0 gap-x-4 gap-y-1 text-sm sm:grid-cols-[13rem_minmax(0,1fr)]">
                        {latestSummary.map((item) => (
                          <div key={item.label} className="contents">
                            <dt className="text-muted-foreground">
                              {item.label}
                            </dt>
                            <dd className="min-w-0 font-medium tabular-nums">
                              {item.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-3"
                      disabled={saving}
                      onClick={acceptLatest}
                    >
                      Use latest values
                    </Button>
                  </Alert>
                ) : null}
                {refreshRequired && !stale ? (
                  <ReadError
                    message="Server rules could not be refreshed. Try again before saving."
                    reference={apiErrorReference(query.error)}
                    retrying={query.isFetching}
                    onRetry={() => void retryRead()}
                  />
                ) : null}
                <fieldset
                  disabled={saving}
                  aria-busy={saving}
                  className="flex min-w-0 flex-col gap-5"
                >
                  <SessionTimeoutRow
                    value={currentFields.timeout}
                    error={formErrors.timeout}
                    onChange={(value) => changeSetting("timeout", value)}
                  />
                  <InstallationPolicyControls
                    current={currentFields}
                    savedSessionRetention={savedFields.sessionRetention}
                    savedEventRetention={savedFields.eventRetention}
                    errors={formErrors}
                    changeSetting={changeSetting}
                  />
                </fieldset>
                <div
                  role="group"
                  aria-label="Rules actions"
                  className="bg-card border-border -mx-4 -mb-4 flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3"
                >
                  {saveError ? (
                    <Alert
                      role="alert"
                      variant="destructive"
                      className="basis-full"
                      reference={saveFailure?.reference}
                    >
                      {saveError}
                    </Alert>
                  ) : null}
                  <span
                    role="status"
                    className="mr-auto inline-flex items-center"
                  >
                    {dirty ? (
                      <Badge variant="warning">Unsaved changes</Badge>
                    ) : discarded ? (
                      <span className="text-muted-foreground inline-flex items-center gap-1 text-sm">
                        Changes discarded
                        <Button
                          ref={undoRef}
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="px-2"
                          onClick={undoDiscard}
                        >
                          Undo
                        </Button>
                      </span>
                    ) : justSaved ? (
                      <Badge variant="success">Rules saved</Badge>
                    ) : (
                      <Badge variant="outline" data-save-state="saved">
                        Saved
                      </Badge>
                    )}
                  </span>
                  {dirty ? (
                    <Button
                      ref={discardRef}
                      type="button"
                      variant="outline"
                      disabled={saving}
                      onClick={discard}
                    >
                      Discard changes
                    </Button>
                  ) : null}
                  <DisabledReason
                    stable
                    reason={
                      refreshRequired
                        ? "Refresh the latest rules before saving."
                        : !dirty && !saving
                          ? "No changes to save."
                          : null
                    }
                  >
                    <Button
                      type="submit"
                      disabled={!dirty || refreshRequired}
                      pending={saving}
                      pendingLabel="Saving…"
                    >
                      Save settings
                    </Button>
                  </DisabledReason>
                </div>
              </form>
            ) : null}
          </LoadingRegion>
        )}
      </div>
    </section>
  );
}
