import { isServerAdmin, type AuthMe } from "@/lib/auth-api";

/**
 * Who reads an error reference (D6, docs/specs/system-health.md): the words
 * on an error code name the person to send it to, and that depends on the
 * viewer's role in the bound organization. Members, guests and a page with no
 * identity yet read "your administrator"; an organization admin reads "the
 * person who runs your server"; the installation owner is that person.
 */
export type ReferenceViewer = "member" | "admin" | "owner";

/**
 * The viewer from the identity: the current membership role of the bound
 * organization, the same test as the Jobs tab. The installation owner wins
 * only as an admin of this organization (`installationOwnerFor`); the server
 * admin of the cloud has no organization and is that person too.
 */
export function referenceViewerFor(
  identity:
    | (Pick<AuthMe, "operator" | "deploymentMode"> & { role: string | null })
    | undefined,
): ReferenceViewer {
  if (isServerAdmin(identity)) return "owner";
  if (identity?.role !== "admin") return "member";
  return identity.operator ? "owner" : "admin";
}

/** After an error code is copied; the owner has nobody to send it to (D6). */
export function referenceAdvice(viewer: ReferenceViewer): string | null {
  if (viewer === "owner") return null;
  return viewer === "admin"
    ? "Send it to the person who runs your server."
    : "Send it to your administrator.";
}

/** The tooltip of an error code (D6). */
export function referenceHint(viewer: ReferenceViewer): string {
  if (viewer === "owner") return "Copy";
  return viewer === "admin"
    ? "Copy for the person who runs your server"
    : "Copy for your administrator";
}

/** System health block 6, paragraph 2 (D6). */
export function notLoadingAdvice(viewer: ReferenceViewer): string {
  const first =
    "When Slate Operations does not load: wait a minute and reload.";
  if (viewer === "owner")
    return `${first} If it still does not load, check that your server is running.`;
  return viewer === "admin"
    ? `${first} If it still does not load, tell the person who runs your server.`
    : `${first} If it still does not load, tell your administrator.`;
}

// The signed-in viewer for every reference on the page, toasts included:
// the toaster mounts in the root layout, outside AppPage's providers, so the
// viewer lives in one module store that AppPage sets from the identity.
let current: ReferenceViewer = "member";
const listeners = new Set<() => void>();

export function setReferenceViewer(next: ReferenceViewer): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function referenceViewer(): ReferenceViewer {
  return current;
}

export function subscribeReferenceViewer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
