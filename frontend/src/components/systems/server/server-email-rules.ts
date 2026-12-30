import type { PartStatus } from "../manage/domain/health-rules";

export const SERVER_EMAIL_COMMAND = "sudo slateops-cloud email";
export const SERVER_EMAIL_SSH_NOTE = "Run it on the server, over SSH.";
export const SERVER_EMAIL_SCOPE_NOTE =
  "One email setup sends emails for all organizations.";

export type ServerEmailSummary = {
  tone: "working" | "set_up" | "not_set_up" | "not_working";
  label: string;
};

/** Status line for `/server?view=email`; never names Windows or a server PC. */
export function serverEmailSummary(status: PartStatus): ServerEmailSummary {
  switch (status) {
    case "working":
    case "slow":
      return { tone: "working", label: "Working" };
    case "set_up":
      return { tone: "set_up", label: "Set up, no email sent yet" };
    case "not_working":
      return { tone: "not_working", label: "Not working" };
    case "not_set_up":
      return { tone: "not_set_up", label: "Not set up" };
    default:
      return { tone: "not_set_up", label: "Not set up" };
  }
}
