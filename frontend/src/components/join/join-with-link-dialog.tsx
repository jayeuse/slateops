"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";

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
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import { parseJoinCode, writePendingJoinCode } from "./join-rules";

type JoinWithLinkDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs after validation; call `keepCode` once the way to `/join` is free. */
  onSubmitCode: (keepCode: () => void) => void;
  /** The session curtain that holds the gate, when there is one. */
  container?: RefObject<HTMLElement | null>;
};

export function JoinWithLinkDialog({
  open,
  onOpenChange,
  onSubmitCode,
  container,
}: JoinWithLinkDialogProps) {
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setValue("");
      setError("");
    }
    wasOpenRef.current = open;
  }, [open]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = parseJoinCode(value);
    if (!code) {
      setError("Enter a valid invite link or code.");
      inputRef.current?.focus();
      return;
    }
    setError("");
    onSubmitCode(() => writePendingJoinCode(code));
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent container={container} className="max-w-md">
        <DialogHeader>
          <DialogTitle>Join with a link</DialogTitle>
          <DialogDescription>
            Paste the invite link or only the code.
          </DialogDescription>
        </DialogHeader>
        <form noValidate className="mt-4 flex flex-col gap-4" onSubmit={submit}>
          <Field invalid={Boolean(error)}>
            <FieldLabel htmlFor={inputId}>Invite link or code</FieldLabel>
            <FieldControl
              render={
                <Input
                  ref={inputRef}
                  id={inputId}
                  type="text"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                  value={value}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? `${helpId} ${errorId}` : helpId}
                  onChange={(event) => {
                    setValue(event.target.value);
                    if (error) setError("");
                  }}
                />
              }
            />
            <FieldDescription id={helpId}>
              We show the organization before you join.
            </FieldDescription>
            {error ? (
              <FieldError match id={errorId}>
                {error}
              </FieldError>
            ) : null}
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit">Continue</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
