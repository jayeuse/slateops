import type { AccessUser } from "../state/api";
import { personName } from "./people";

// The words of a person's membership actions. On premise they act on the
// account; in the cloud they act on this organization's membership only.

export type AccountAction =
  | "reconcile"
  | "resend"
  | "link"
  | "revoke"
  | "disable"
  | "enable"
  | "delete"
  | "restore";

export type ActionCopy = {
  button: string;
  title: string;
  description: string;
  confirm: string;
  /** The confirm button's label while the request runs. */
  pending: string;
  done: string;
  destructive: boolean;
};

export function accountActionCopy(
  action: AccountAction,
  person: AccessUser,
  cloud = false,
): ActionCopy {
  const name = personName(person);
  switch (action) {
    case "reconcile":
      return {
        button: "Finish sending invitation",
        title: "Send invitation?",
        description: `Complete the pending invitation for ${person.email}. They will receive an invitation email.`,
        confirm: "Send invitation",
        pending: "Sending…",
        done: "Invitation sent",
        destructive: false,
      };
    case "resend":
      return {
        button: "Resend invitation",
        title: "Resend invitation?",
        description: `Renew the invitation for ${person.email}. Existing accounts accept when signed in; new accounts get an email.`,
        confirm: "Resend invitation",
        pending: "Sending…",
        done: "Invitation sent again",
        destructive: false,
      };
    case "link":
      return {
        button: "Copy a new link",
        title: "Make new link?",
        description: `The earlier link or invitation email for ${person.email} stops working. The new link works once, for 24 hours.`,
        confirm: "Make new link",
        pending: "Making…",
        done: "New invitation link made",
        destructive: false,
      };
    case "revoke":
      return {
        button: "Revoke invitation",
        title: "Revoke invitation?",
        description: `The invitation for ${person.email} can no longer be accepted, in the app or by email link.`,
        confirm: "Revoke invitation",
        pending: "Revoking…",
        done: "Invitation revoked",
        destructive: true,
      };
    case "disable":
      return cloud
        ? {
            button: "Pause",
            title: "Pause access?",
            description:
              "They cannot open this organization until you activate them again.",
            confirm: "Pause access",
            pending: "Pausing…",
            done: `${name} is paused`,
            destructive: true,
          }
        : {
            button: "Disable",
            title: "Disable account?",
            description: `${name} is signed out everywhere and cannot sign in until you enable the account again.`,
            confirm: "Disable account",
            pending: "Disabling…",
            done: `${name} is disabled`,
            destructive: true,
          };
    case "enable":
      return cloud
        ? {
            button: "Activate",
            title: "Activate access?",
            description: `${name} can open this organization again.`,
            confirm: "Activate access",
            pending: "Activating…",
            done: `${name} is activated`,
            destructive: false,
          }
        : {
            button: "Enable",
            title: "Enable account?",
            description: `${name} can sign in again with the access they had before.`,
            confirm: "Enable account",
            pending: "Enabling…",
            done: `${name} is enabled`,
            destructive: false,
          };
    case "delete":
      return cloud
        ? {
            button: "Remove",
            title: "Remove from organization?",
            description:
              "They lose access to this organization. Their account stays.",
            confirm: "Remove",
            pending: "Removing…",
            done: `${name} removed from this organization`,
            destructive: true,
          }
        : {
            button: "Delete",
            title: "Delete account?",
            description: `${name} is signed out everywhere and leaves the directory. You can restore the account later.`,
            confirm: "Delete account",
            pending: "Deleting…",
            done: `${name} deleted`,
            destructive: true,
          };
    case "restore":
      return cloud
        ? {
            button: "Restore",
            title: "Restore access?",
            description: `${name} can open this organization again.`,
            confirm: "Restore access",
            pending: "Restoring…",
            done: `${name} is restored`,
            destructive: false,
          }
        : {
            button: "Restore",
            title: "Restore account?",
            description: `${name} comes back to the directory and can sign in again.`,
            confirm: "Restore account",
            pending: "Restoring…",
            done: `${name} is restored`,
            destructive: false,
          };
  }
}

/** The words of ending a person's sessions, for this organization in the cloud. */
export function endSignInsCopy({
  cloud,
  self,
  name,
}: {
  cloud: boolean;
  self: boolean;
  name: string;
}): {
  button: string;
  title: string;
  description: string;
  confirm: string;
} {
  if (self)
    return {
      button: "Sign out other sessions",
      title: "Sign out other sessions?",
      description: cloud
        ? "Your other devices are signed out of this organization. This session stays signed in."
        : "Your other devices will need to sign in again. This session stays signed in.",
      confirm: "Sign out other sessions",
    };
  if (cloud)
    return {
      button: "End sign-ins",
      title: "End sign-ins?",
      description: "They are signed out of this organization.",
      confirm: "End sign-ins",
    };
  return {
    button: "Sign out everywhere",
    title: "Sign out everywhere?",
    description: `Every device of ${name} will need to sign in again.`,
    confirm: "Sign out everywhere",
  };
}
