import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Reads the cached queries under `queryKey` again after a change notice. A
 * read in flight that has no data yet may have started before the change, and
 * TanStack Query would reuse its request: it is cancelled first, so the new
 * read starts after the notice. A repeated read in flight restarts, too, unless
 * `cancelRefetch` is false: then the refresh joins it. Use that where another
 * part reads the same query again on the same notice.
 */
export async function refreshQueriesAfterEvent(
  client: QueryClient,
  queryKey: QueryKey,
  {
    predicate,
    cancelRefetch,
  }: {
    predicate?: (query: Query) => boolean;
    cancelRefetch?: boolean;
  } = {},
): Promise<void> {
  const firstReads = client
    .getQueryCache()
    .findAll({ queryKey, predicate, fetchStatus: "fetching" })
    .filter((query) => query.state.data === undefined);
  await Promise.all(firstReads.map((query) => query.cancel({ revert: true })));
  await client.invalidateQueries({ queryKey, predicate }, { cancelRefetch });
}
