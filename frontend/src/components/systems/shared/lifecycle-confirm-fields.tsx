"use client";

import { useId } from "react";

import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/** The name and the password that confirm a permanent delete or a close. */
export function LifecycleConfirmFields({
  kind,
  name,
  password,
  disabled,
  onName,
  onPassword,
}: {
  /** What the name belongs to, for example "board" or "record". */
  kind: string;
  name: string;
  password: string;
  disabled: boolean;
  onName: (value: string) => void;
  onPassword: (value: string) => void;
}) {
  const id = useId();
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Type the {kind} name</FieldLabel>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          value={name}
          disabled={disabled}
          onChange={(event) => onName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-password`}>
          Administrator password
        </FieldLabel>
        <Input
          id={`${id}-password`}
          type="password"
          autoComplete="current-password"
          value={password}
          disabled={disabled}
          onChange={(event) => onPassword(event.target.value)}
        />
      </Field>
    </>
  );
}
