"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { apiErrorReference, type ApiErrorText } from "@/lib/api-errors";
import { createOrganization, type AuthMe } from "@/lib/auth-api";
import {
  browserTimezone,
  createOrganizationErrorMessage,
  isOrganizationOwnedConflict,
  ORGANIZATION_NAME_MAX,
  validateOrganizationDraft,
  type OrganizationDraftErrors,
} from "@/lib/create-organization";
import { timezoneCatalog, timezoneOption } from "@/lib/timezone-options";

type CreateOrganizationDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs when POST /api/auth/organizations succeeds with the new /auth/me. */
  onCreated: (created: AuthMe) => Promise<void>;
  /** Runs on 409 organization_owned so the caller refreshes /auth/me. */
  onAlreadyOwned: () => void;
  /** The session curtain that holds the gate, when there is one. */
  container?: RefObject<HTMLElement | null>;
};

/**
 * Dialog for creating a cloud organization (docs/specs/cloud-accounts.md O1,
 * O2). Reuses the shared SearchSelect and timezoneCatalog from organization
 * settings, keeps typed values on failure, and blocks duplicate submits.
 */
export function CreateOrganizationDialog({
  open,
  onOpenChange,
  onCreated,
  onAlreadyOwned,
  container,
}: CreateOrganizationDialogProps) {
  const nameId = useId();
  const nameErrorId = useId();
  const timezoneId = useId();
  const [name, setName] = useState("");
  const [zones, setZones] = useState(() => {
    const reference = new Date();
    const initial = browserTimezone();
    return {
      reference,
      initial,
      options: timezoneCatalog(reference, initial),
    };
  });
  const [timezone, setTimezone] = useState(zones.initial);
  const [fieldErrors, setFieldErrors] = useState<OrganizationDraftErrors>({});
  const [submitError, setSubmitError] = useState<ApiErrorText | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlightRef = useRef(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const reference = new Date();
      const initial = browserTimezone();
      setZones({
        reference,
        initial,
        options: timezoneCatalog(reference, initial),
      });
      setName("");
      setTimezone(initial);
      setFieldErrors({});
      setSubmitError(null);
    }
    wasOpenRef.current = open;
  }, [open]);

  const timezoneOptions = zones.options.some(
    (option) => option.value === timezone,
  )
    ? zones.options
    : [...zones.options, timezoneOption(timezone, zones.reference)];

  function handleOpenChange(next: boolean) {
    if (!next && inFlightRef.current) return;
    onOpenChange(next);
  }

  async function submit() {
    if (inFlightRef.current) return;
    const errors = validateOrganizationDraft(name, timezone);
    setFieldErrors(errors);
    setSubmitError(null);
    if (errors.name || errors.timezone) return;

    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const created = await createOrganization(name.trim(), timezone);
      await onCreated(created);
      onOpenChange(false);
    } catch (error) {
      if (isOrganizationOwnedConflict(error)) {
        onAlreadyOwned();
        onOpenChange(false);
        return;
      }
      setSubmitError({
        message: createOrganizationErrorMessage(error),
        reference: apiErrorReference(error),
      });
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      dismissible={!submitting}
    >
      <DialogContent container={container}>
        <DialogHeader>
          <DialogTitle>Create an organization</DialogTitle>
          <DialogDescription>
            You become its owner and administrator. It uses your own plan.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <FieldGroup>
            <Field invalid={Boolean(fieldErrors.name)}>
              <FieldLabel htmlFor={nameId}>Name</FieldLabel>
              <Input
                id={nameId}
                autoComplete="organization"
                required
                maxLength={ORGANIZATION_NAME_MAX}
                disabled={submitting}
                value={name}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? nameErrorId : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  if (fieldErrors.name)
                    setFieldErrors((current) => ({
                      ...current,
                      name: undefined,
                    }));
                }}
              />
              {fieldErrors.name ? (
                <FieldError id={nameErrorId}>{fieldErrors.name}</FieldError>
              ) : null}
            </Field>
            <SearchSelect
              id={timezoneId}
              popupClassName="slim-ui"
              label="Time zone"
              searchPlaceholder="Search timezones"
              value={timezone}
              disabled={submitting}
              options={timezoneOptions}
              validationError={fieldErrors.timezone}
              onValueChange={(value) => {
                setTimezone(value);
                if (fieldErrors.timezone)
                  setFieldErrors((current) => ({
                    ...current,
                    timezone: undefined,
                  }));
              }}
            />
            {submitError ? (
              <Alert variant="destructive" reference={submitError.reference}>
                {submitError.message}
              </Alert>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" pending={submitting} pendingLabel="Creating…">
              Create organization
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
