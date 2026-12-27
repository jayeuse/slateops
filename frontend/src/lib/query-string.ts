type QueryStringValue =
  string | number | boolean | readonly string[] | undefined;

export function queryString(values: Record<string, QueryStringValue>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (typeof value === "object") {
      for (const item of value) query.append(key, item);
    } else {
      query.set(key, String(value));
    }
  }
  return query.toString();
}

/**
 * Shows `url` in the address bar without a navigation or a history entry.
 * Next syncs `useSearchParams` only for calls without its own history state.
 */
export function replaceAddress(url: URL): void {
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}
