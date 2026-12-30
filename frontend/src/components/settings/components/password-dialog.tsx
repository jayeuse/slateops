"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import { PasswordRulesList } from "@/components/password-rules";
import type { PasswordRules } from "@/lib/auth-api";
import { passwordRuleFailure } from "@/lib/password-rules";
import { FieldErrorText } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { Input } from "@/components/ui/input";
import {
  PASSWORD_LENGTH_MESSAGE,
  type AccountSecurity,
} from "../hooks/use-account-security";
import { DialogRows } from "./dialog-rows";
import { ErrorReference } from "@/components/ui/error-reference";

/**
 * Change password (PD12): the framed dialog with a named close, the 12 to 128
 * characters rule under the new password, and the sign-out consequence
 * before the action.
 */
export function PasswordDialog({
  security,
  finalFocus,
  rules,
}: {
  security: AccountSecurity;
  /** Where focus returns when the dialog closes. */
  finalFocus: () => HTMLElement | false;
  /** The cloud server's new-password rules; null keeps the present text. */
  rules: PasswordRules | null;
}) {
  const password = security.password;
  const busy = security.busy;
  const [ruleError, setRuleError] = useState("");
  const visibleError = rules
    ? ruleError || password.newPasswordError
    : password.newPasswordError;
  const describedBy = rules
    ? visibleError
      ? "new-password-guidance new-password-error"
      : "new-password-guidance"
    : password.newPasswordError === PASSWORD_LENGTH_MESSAGE
      ? "new-password-error"
      : password.newPasswordError
        ? "new-password-guidance new-password-error"
        : "new-password-guidance";

  function setOpen(open: boolean) {
    setRuleError("");
    password.setOpen(open);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    if (rules) {
      const failure = passwordRuleFailure(rules, password.newPassword);
      setRuleError(failure ?? "");
      if (failure) {
        event.preventDefault();
        document.getElementById("new-password")?.focus();
        return;
      }
    }
    password.submit(event);
  }
  // Rule 6 (TASK-0061): its own change is busy (rule 4); anything else that
  // blocks it says why.
  const blockedReason = password.pending
    ? null
    : !security.accountId
      ? "Wait for your account to load."
      : security.ending
        ? "Wait for the session to end."
        : busy
          ? "Wait for your sessions to refresh."
          : null;
  return (
    <Dialog
      open={password.open}
      dismissible={!password.pending}
      onOpenChange={setOpen}
    >
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        // The dialog opens on its first field (PD61).
        initialFocus={() => document.getElementById("current-password")}
        finalFocus={finalFocus}
      >
        <DialogFrameHeader
          title={<DialogTitle>Change password</DialogTitle>}
          closeLabel="Close password"
          closeDisabled={password.pending}
          onClose={() => setOpen(false)}
        />
        <form
          id="password-change-form"
          className="flex min-w-0 flex-col gap-4"
          noValidate
          onSubmit={submit}
        >
          <DialogRows
            rows={[
              {
                label: "Current password",
                htmlFor: "current-password",
                value: (
                  <>
                    <Input
                      aria-invalid={Boolean(password.currentPasswordError)}
                      aria-describedby={
                        password.currentPasswordError
                          ? "current-password-error"
                          : undefined
                      }
                      autoComplete="current-password"
                      id="current-password"
                      maxLength={128}
                      onChange={(event) =>
                        password.setCurrentPassword(event.target.value)
                      }
                      required
                      type="password"
                      value={password.currentPassword}
                    />
                    {password.currentPasswordError && (
                      <FieldErrorText id="current-password-error">
                        {password.currentPasswordError}
                      </FieldErrorText>
                    )}
                  </>
                ),
              },
              {
                label: "New password",
                htmlFor: "new-password",
                value: (
                  <>
                    <Input
                      aria-invalid={Boolean(visibleError)}
                      aria-describedby={describedBy}
                      autoComplete="new-password"
                      id="new-password"
                      maxLength={rules ? undefined : 128}
                      minLength={rules ? undefined : 12}
                      onChange={(event) => {
                        setRuleError("");
                        password.setNewPassword(event.target.value);
                      }}
                      required
                      type="password"
                      value={password.newPassword}
                    />
                    {rules ? (
                      <PasswordRulesList
                        id="new-password-guidance"
                        rules={rules}
                        password={password.newPassword}
                      />
                    ) : (
                      password.newPasswordError !== PASSWORD_LENGTH_MESSAGE && (
                        <p
                          className="text-muted-foreground text-xs"
                          id="new-password-guidance"
                        >
                          Use 12 to 128 characters.
                        </p>
                      )
                    )}
                    {visibleError && (
                      <FieldErrorText id="new-password-error">
                        {visibleError}
                      </FieldErrorText>
                    )}
                  </>
                ),
              },
            ]}
          />
          {password.formError && (
            <div>
              <p role="alert" className="text-destructive text-sm">
                {password.formError}
              </p>
              <ErrorReference id={password.formReference} />
            </div>
          )}
          {password.feedback && (
            <p
              role="status"
              className="bg-muted shadow-well rounded-lg border p-3 text-sm"
            >
              {password.feedback}
            </p>
          )}
          {password.sessionNote && (
            <p role="status" className="text-muted-foreground text-sm">
              {password.sessionNote}
            </p>
          )}
          <p className="bg-muted shadow-well flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
            <LogOut
              aria-hidden="true"
              className="text-muted-foreground size-4 shrink-0"
            />
            Other devices sign out after the change.
          </p>
        </form>
        <DialogFrameFooter>
          <DialogFooter className="mt-0">
            <Button
              type="button"
              variant="ghost"
              disabled={password.pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <DisabledReason stable reason={blockedReason}>
              <Button
                type="submit"
                form="password-change-form"
                disabled={blockedReason !== null}
                pending={password.pending}
                pendingLabel="Changing password…"
              >
                Change password
              </Button>
            </DisabledReason>
          </DialogFooter>
        </DialogFrameFooter>
      </DialogContent>
    </Dialog>
  );
}
