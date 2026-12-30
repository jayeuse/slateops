import type { Route } from "next";

export type ServerView =
  | "status"
  | "live"
  | "errors"
  | "jobs"
  | "accounts"
  | "registration"
  | "organizations"
  | "licenses"
  | "backups"
  | "security"
  | "email"
  | "updates";

export type ServerNavItem = {
  view: ServerView;
  label: string;
  href: Route;
};

/** Menu order for the cloud server admin sidebar. */
export const SERVER_NAV_ITEMS: readonly ServerNavItem[] = [
  { view: "status", label: "Status", href: "/server?view=status" as Route },
  { view: "live", label: "Live", href: "/server?view=live" as Route },
  { view: "errors", label: "Errors", href: "/server?view=errors" as Route },
  { view: "jobs", label: "Jobs", href: "/server?view=jobs" as Route },
  {
    view: "accounts",
    label: "Accounts",
    href: "/server?view=accounts" as Route,
  },
  {
    view: "registration",
    label: "Registration",
    href: "/server?view=registration" as Route,
  },
  {
    view: "organizations",
    label: "Organizations",
    href: "/server?view=organizations" as Route,
  },
  {
    view: "licenses",
    label: "Licenses",
    href: "/server?view=licenses" as Route,
  },
  { view: "backups", label: "Backups", href: "/server?view=backups" as Route },
  {
    view: "security",
    label: "Security",
    href: "/server?view=security" as Route,
  },
  { view: "email", label: "Email", href: "/server?view=email" as Route },
  { view: "updates", label: "Updates", href: "/server?view=updates" as Route },
];

export function parseServerView(value: string | null | undefined): ServerView {
  const normalized = value?.toLowerCase();
  const match = SERVER_NAV_ITEMS.find((item) => item.view === normalized);
  return match ? match.view : "status";
}

export function serverViewLabel(view: ServerView): string {
  return SERVER_NAV_ITEMS.find((item) => item.view === view)?.label ?? "Status";
}
