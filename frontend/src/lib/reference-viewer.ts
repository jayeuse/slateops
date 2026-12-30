import { isServerAdmin, type AuthMe } from "@/lib/auth-api";

/**
 * Who reads an error reference (D6, docs/specs/system-health.md): the words
 * on an error code name the person to send it to, and that depends on the
 * viewer's role in the bound organization and the deployment mode. Members,
 * guests and a page with no identity yet read "your administrator"; an
 * organization admin reads "the person who runs your server" on premise or
 * "Slate Operations support" in the cloud; the installation owner is that
 * person on premise, and the cloud server admin keeps the same "owner" words.
 */
export type ReferenceViewer = "member" | "admin" | "owner" | "cloud-admin";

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

function isCloudAdmin(viewer: ReferenceViewer): boolean {
  return viewer === "cloud-admin" || (viewer === "admin" && cloud);
}

/** After an error code is copied; the owner has nobody to send it to (D6). */
export function referenceAdvice(viewer: ReferenceViewer): string | null {
  if (viewer === "owner") return null;
  if (viewer === "admin" || viewer === "cloud-admin")
    return isCloudAdmin(viewer)
      ? "Send it to Slate Operations support."
      : "Send it to the person who runs your server.";
  return "Send it to your administrator.";
}

/** The tooltip of an error code (D6). */
export function referenceHint(viewer: ReferenceViewer): string {
  if (viewer === "owner") return "Copy";
  if (viewer === "admin" || viewer === "cloud-admin")
    return isCloudAdmin(viewer)
      ? "Copy for Slate Operations support"
      : "Copy for the person who runs your server";
  return "Copy for your administrator";
}

/** System health block 6, paragraph 2 (D6). */
export function notLoadingAdvice(viewer: ReferenceViewer): string {
  const first =
    "When Slate Operations does not load: wait a minute and reload.";
  if (viewer === "owner")
    return `${first} If it still does not load, check that your server is running.`;
  if (viewer === "admin" || viewer === "cloud-admin")
    return isCloudAdmin(viewer)
      ? `${first} If it still does not load, tell Slate Operations support.`
      : `${first} If it still does not load, tell the person who runs your server.`;
  return `${first} If it still does not load, tell your administrator.`;
}

// The signed-in viewer for every reference on the page, toasts included:
// the toaster mounts in the root layout, outside AppPage's providers, so the
// viewer and the deployment's cloud flag live in one module store that
// AppPage and the shell set from the identity. Code outside React reads the
// same store.
let current: ReferenceViewer = "member";
let cloud = false;
const listeners = new Set<() => void>();

export function referenceViewerIsCloud(): boolean {
  return cloud;
}

export function setReferenceViewer(
  next: ReferenceViewer,
  options: { cloud?: boolean } = {},
): void {
  const isCloud = options.cloud ?? (next === "cloud-admin" ? true : cloud);
  const base = next === "cloud-admin" ? "admin" : next;
  const viewer: ReferenceViewer =
    isCloud && base === "admin" ? "cloud-admin" : base;
  if (viewer === current && isCloud === cloud) return;
  current = viewer;
  cloud = isCloud;
  for (const listener of listeners) listener();
}

export function referenceViewer(): ReferenceViewer {
  return current;
}

export function subscribeReferenceViewer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
