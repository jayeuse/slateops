"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import {
  DialogRows,
  type DialogRow,
} from "@/components/settings/components/dialog-rows";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Input } from "@/components/ui/input";
import { apiErrorReference } from "@/lib/api-errors";

import { serverChangeError } from "./server-license-rules";

/**
 * One change by the server admin. The server asks the password for each
 * change, so every dialog ends with it.
 */
export function ServerChangeDialog({
  open,
  title,
  description,
  rows,
  children,
  submitLabel,
  pendingLabel,
  destructive = false,
  blockedReason,
  pending,
  failure,
  staleMessage,
  fallbackMessage,
  opener,
  onSubmit,
  onClose,
  onClosed,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  rows: DialogRow[];
  /** Shown between the rows and the password. */
  children?: ReactNode;
  submitLabel: string;
  pendingLabel: string;
  destructive?: boolean;
  /** Why the change cannot be sent now; the password check is added here. */
  blockedReason: string | null;
  pending: boolean;
  failure: unknown;
  staleMessage: string;
  fallbackMessage: string;
  opener: HTMLElement | null;
  onSubmit: (password: string) => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const id = useId();
  const [password, setPassword] = useState("");
  const submittingRef = useRef(false);
  useEffect(() => {
    if (!pending || !open) submittingRef.current = false;
  }, [pending, open]);
  const reason = pending
    ? null
    : (blockedReason ?? (password ? null : "Enter your password first."));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || reason || submittingRef.current) return;
    submittingRef.current = true;
    onSubmit(password);
  }

  return (
    <Dialog
      open={open}
      dismissible={!pending}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    >
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        finalFocus={() => (opener?.isConnected ? opener : true)}
      >
        <DialogFrameHeader
          title={<DialogTitle>{title}</DialogTitle>}
          description={<DialogDescription>{description}</DialogDescription>}
          closeLabel={`Close ${title}`}
          closeDisabled={pending}
          onClose={onClose}
        />
        <form
          id={`${id}-form`}
          noValidate
          className="flex min-w-0 flex-col gap-4"
          onSubmit={submit}
        >
          {rows.length > 0 ? <DialogRows rows={rows} /> : null}
          {children}
          <DialogRows
            rows={[
              {
                label: "Your password",
                htmlFor: `${id}-password`,
                value: (
                  <Input
                    id={`${id}-password`}
                    type="password"
                    autoComplete="current-password"
                    maxLength={128}
                    value={password}
                    disabled={pending}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                ),
              },
            ]}
          />
          {failure ? (
            <Alert
              role="alert"
              variant="destructive"
              reference={apiErrorReference(failure)}
            >
              {serverChangeError(failure, staleMessage, fallbackMessage)}
            </Alert>
          ) : null}
        </form>
        <DialogFrameFooter>
          <DialogFooter className="mt-0">
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <DisabledReason stable reason={reason}>
              <Button
                type="submit"
                form={`${id}-form`}
                variant={destructive ? "destructive" : "default"}
                disabled={reason !== null}
                pending={pending}
                pendingLabel={pendingLabel}
              >
                {submitLabel}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </DialogFrameFooter>
      </DialogContent>
    </Dialog>
  );
}
