import { listOpenViewDataSources } from "@/components/systems/openview/adapters/views-api";
import { getAuthMe, isServerAdmin } from "@/lib/auth-api";
import { PASSWORD_CHANGE_ROUTE } from "@/lib/password-change-signal";
import { readUserPreferences } from "@/lib/user-theme-preferences";
import { accessNavigationFor } from "./workspace-navigation";

const preferredRoutes = {
  sandbox: "/sandbox",
  boards: "/boards",
  comms: "/comms",
  access: "/access",
  openview: "/openview",
  manage: "/manage",
  platform: "/platform",
} as const;
type StartRoute =
  | (typeof preferredRoutes)[keyof typeof preferredRoutes]
  | "/access?view=groups"
  | "/server"
  | typeof PASSWORD_CHANGE_ROUTE;

/**
 * Where a signed-in person starts. A workspace with nothing published has
 * nothing to show in OpenView yet, so a person who can open the Sandbox
 * starts there, where the organization gets designed. Everyone else, and any
 * failed check, goes to OpenView, which explains its own state.
 */
export async function workspaceStartRoute(): Promise<StartRoute> {
  let identity;
  try {
    identity = await getAuthMe();
  } catch {
    // Refused or pre-MFA identity cannot read organization data sources yet.
    return "/openview";
  }
  // A temporary password comes first; every other read is refused.
  if (identity.passwordChangeRequired) return PASSWORD_CHANGE_ROUTE;
  if (isServerAdmin(identity)) return "/server";
  if (!identity.currentOrganization) return "/openview";
  try {
    const preference = await readUserPreferences(identity.id);
    // The request can settle after a different person signs in. Admission and
    // ownership use a fresh identity, not the identity captured at its start.
    const current = await getAuthMe();
    if (current.id === identity.id) {
      const selected = preference.appearance.start_page;
      if (selected === "sandbox") {
        // Only an administrator opens the Sandbox; the page reads the
        // draft itself, so no probe request is needed.
        if (accessNavigationFor(current) === "all") return "/sandbox";
      } else if (selected === "access") {
        const access = accessNavigationFor(current);
        if (access === "all") return "/access";
        if (access === "groups") return "/access?view=groups";
      } else if (selected !== "automatic") return preferredRoutes[selected];
    }
  } catch {
    // Failed/refused preferences do not become confirmed defaults or writes.
    // Preserve the established Automatic fallback below.
  }
  try {
    const sources = await listOpenViewDataSources({ limit: 1 });
    if (sources.items.length > 0) return "/openview";
    // A person who can open the Sandbox starts there when OpenView has
    // nothing to show yet.
    if (accessNavigationFor(await getAuthMe()) === "all") return "/sandbox";
    return "/openview";
  } catch {
    return "/openview";
  }
}
