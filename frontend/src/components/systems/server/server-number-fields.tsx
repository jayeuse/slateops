"use client";

import { useId } from "react";

import { DialogRows } from "@/components/settings/components/dialog-rows";
import { FieldErrorText } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import type { LevelLimit, LicenseLevel } from "./adapters/server-accounts-api";
import {
  LIMIT_NAMES,
  limitText,
  type NumberDraft,
  type NumberErrors,
} from "./server-license-rules";

/** One number field for each limit of a level. An empty field shows what applies then. */
export function ServerNumberFields({
  level,
  draft,
  errors,
  disabled,
  emptyText,
  onChange,
}: {
  level: LicenseLevel;
  draft: NumberDraft;
  errors: NumberErrors;
  disabled: boolean;
  emptyText: (item: LicenseLevel["limits"][number]) => string;
  onChange: (limit: LevelLimit, value: string) => void;
}) {
  const id = useId();
  return (
    <DialogRows
      rows={level.limits.map((item) => {
        const fieldId = `${id}-${item.limit}`;
        const error = errors[item.limit];
        return {
          label: LIMIT_NAMES[item.limit],
          htmlFor: fieldId,
          value: (
            <>
              <Input
                id={fieldId}
                inputMode="numeric"
                autoComplete="off"
                maxLength={16}
                className="tabular-nums"
                placeholder={emptyText(item)}
                value={draft[item.limit] ?? ""}
                disabled={disabled}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${fieldId}-error` : undefined}
                onChange={(event) => onChange(item.limit, event.target.value)}
              />
              {error ? (
                <FieldErrorText id={`${fieldId}-error`}>{error}</FieldErrorText>
              ) : null}
            </>
          ),
        };
      })}
    />
  );
}

export function levelNumberText(item: LicenseLevel["limits"][number]): string {
  return limitText(item.value);
}
