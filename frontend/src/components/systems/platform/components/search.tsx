"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { useSearchParams } from "next/navigation";
import type { Route } from "next";
import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { ArrowUpRight, Search as SearchIcon } from "lucide-react";
import { SearchField } from "@/components/ui/search-field";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  InfiniteListEnd,
  InfiniteListFooter,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { PersonCardPopover } from "@/components/person-card";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { requestSessionRecheck } from "@/lib/auth-api";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import {
  registerWorkspaceSessionClear,
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import { search as searchMessages } from "@/components/systems/comms/adapters/search-api";
import type { SearchHit } from "@/components/systems/comms/contract/types";
import { formatWorkspaceDate } from "@/lib/date-time-display";
import { ApiError } from "@/lib/api";
import {
  DEFAULT_OVERLAP,
  SEARCH_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  recordListDenial,
  readStamp,
} from "../../openview/adapters/openview-queries";
import { Action, Panel } from "../../shared/components/ui";
import { SearchCardSkeleton } from "./platform-loading-skeletons";
import {
  SEARCH_KINDS,
  platformSearchOptions,
  readPlatformSearch,
  searchDestination,
  type PlatformSearchItem,
  type SearchKind,
} from "../adapters/platform-search-api";
import {
  addressWordsOfAnotherScope,
  addressWordsScope,
  excerptParts,
  rememberAddressWords,
  replaceAddressWords,
} from "../helpers/search-panel";
import { isSearchAdmissionError } from "../helpers/search-failure";
import { ErrorReference } from "@/components/ui/error-reference";
import { apiErrorReference } from "@/lib/api-errors";

type SearchProps = {
  query: string;
  onQueryChange: (query: string) => void;
};
type CardKind = SearchKind | "message";
// One card per kind, in the order of the search panel (DR-4.4, DR-4.8).
const CARDS: readonly CardKind[] = [
  "record",
  "person",
  "post",
  "event",
  "message",
  "file",
];
const TITLES: Record<CardKind, string> = {
  record: "Records",
  person: "People",
  post: "Posts",
  event: "Events",
  message: "Messages",
  file: "Files",
};

type PlatformPageData = Awaited<ReturnType<typeof readPlatformSearch>>;
type MessagePageData = Awaited<ReturnType<typeof searchMessages>>;
type AnyPageData = PlatformPageData | MessagePageData;

type CardRead = {
  data: unknown;
  error: unknown;
  isPending: boolean;
  isFetching: boolean;
  refetch: () => Promise<{ isError: boolean; error: unknown }>;
};

/** Messages come from OpenComms search, bound to the verified account and organization. */
function messageSearchOptions(
  scope: { org_id: string; user_id: string } | null,
  q: string,
  offset = 0,
) {
  return queryOptions({
    queryKey: [
      "platform",
      "search",
      { kind: "message", scope, q, offset, limit: SEARCH_PAGE_SIZE },
    ],
    // The read waits while the account or organization is still pending.
    enabled: scope !== null && q.length > 0 && q.length <= 100,
    queryFn: ({ signal }) =>
      searchMessages(
        scope ?? { org_id: "", user_id: "" },
        {
          q,
          limit: SEARCH_PAGE_SIZE,
          offset,
          sort_by: "relevance",
          sort_order: "desc",
        },
        { signal },
      ),
  });
}

type CardRow = {
  id: string;
  title: ReactNode;
  context: string;
  href: Route | null;
  /** A person row keeps its person card and its own Open link. */
  person?: PlatformSearchItem;
};

type SavedSearchList = {
  userId: string;
  organizationId: string | null;
  scope: string;
  resetKey: string;
  scrollTop: number;
  loadedCount: number;
  anchorId: string | null;
};

const savedSearchLists = new Map<string, SavedSearchList>();
const registeredClearUsers = new Set<string>();
const deniedSearchErrors = new WeakSet<ApiError>();

function savedListKey(
  kind: CardKind,
  userId: string,
  organizationId: string | null,
): string {
  return `${encodeURIComponent(userId)}.${encodeURIComponent(organizationId ?? "")}.${kind}`;
}

function clearSavedSearchListsForUser(userId: string): void {
  for (const [key, entry] of savedSearchLists) {
    if (entry.userId === userId) savedSearchLists.delete(key);
  }
}

function clearSavedSearchListsForKind(
  userId: string,
  organizationId: string | null,
  kind: CardKind,
): void {
  savedSearchLists.delete(savedListKey(kind, userId, organizationId));
}

function ensureSavedSearchListClear(userId: string): void {
  if (!userId || registeredClearUsers.has(userId)) return;
  registeredClearUsers.add(userId);
  const unregister = registerWorkspaceSessionClear(userId, () => {
    clearSavedSearchListsForUser(userId);
    registeredClearUsers.delete(userId);
    unregister();
  });
}

function readSavedList(
  kind: CardKind,
  userId: string,
  organizationId: string | null,
  scope: string,
): SavedSearchList | null {
  if (!userId) return null;
  const key = savedListKey(kind, userId, organizationId);
  const saved = savedSearchLists.get(key);
  if (!saved) return null;
  if (
    saved.userId !== userId ||
    saved.organizationId !== organizationId ||
    saved.scope !== scope
  ) {
    savedSearchLists.delete(key);
    return null;
  }
  return saved;
}

function writeSavedList(
  kind: CardKind,
  userId: string,
  organizationId: string | null,
  value: SavedSearchList,
): void {
  if (!userId || !registeredClearUsers.has(userId)) return;
  savedSearchLists.set(savedListKey(kind, userId, organizationId), value);
}

const desktopQuery = "(min-width: 80rem)";
function subscribeDesktop(notify: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

export default function Search({ query, onQueryChange }: SearchProps) {
  const search = query.trim();
  // "Show all results" opens this page with the panel's words in `q`; they
  // fill the field once per address, so later typing is never replaced.
  const searchParams = useSearchParams();
  const addressQuery = searchParams.get("q");
  // Messages are bound to the admitted account and organization; with no
  // organization there is no Messages card, as in the panel.
  const scope = useAdmittedWorkspaceScope();
  const suspended = useWorkspaceInteractionSuspended();
  const viewerId = useVerifiedWorkspaceUserId();
  const organizationId = scope?.org_id ?? null;
  const wordsScope = addressWordsScope(viewerId, organizationId);
  useLayoutEffect(() => {
    if (!suspended && viewerId) ensureSavedSearchListClear(viewerId);
  }, [suspended, viewerId]);
  // Words that another account or organization wrote or filled are dropped,
  // never shown or read (FX-SR-8).
  const [foreign] = useState(
    () =>
      addressQuery !== null &&
      addressWordsOfAnotherScope("q", wordsScope, addressQuery),
  );
  const seeded = useRef<string | null>(foreign ? addressQuery : null);
  // The last `q` this page wrote itself (FX-SR-7): it never fills the field.
  const written = useRef<string | null>(null);
  useEffect(() => {
    if (foreign && addressQuery !== null && addressQuery === seeded.current) {
      written.current = null;
      replaceAddressWords("search", "q", "");
      return;
    }
    if (
      addressQuery === null ||
      seeded.current === addressQuery ||
      written.current === addressQuery
    )
      return;
    seeded.current = addressQuery;
    rememberAddressWords("q", wordsScope, addressQuery);
    onQueryChange(addressQuery.slice(0, 100));
  }, [addressQuery, foreign, onQueryChange, wordsScope]);
  // An address with `q` starts settled on its words, so clearing the field
  // before they settle still changes the settled words (and removes `q`).
  const [settled, setSettled] = useState(() =>
    foreign ? "" : search || (addressQuery ?? "").slice(0, 100).trim(),
  );
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  // The settled words go back to `q` with replace, so a reload shows the
  // words on screen; an empty field removes `q` (DR-4.8). Only a change of
  // the settled words writes, so the first frame (before the seed) never
  // removes the address's words; and the written value is remembered, so it
  // never fills the field again over later typing (the seed loop guard).
  const lastSettled = useRef(settled);
  useEffect(() => {
    if (settled === lastSettled.current) return;
    lastSettled.current = settled;
    if ((searchParams.get("q") ?? "") === settled) return;
    written.current = settled || null;
    if (settled) rememberAddressWords("q", wordsScope, settled);
    replaceAddressWords("search", "q", settled);
  }, [settled, searchParams, wordsScope]);
  const reads = useQueries({
    queries: SEARCH_KINDS.map((kind) => ({
      ...platformSearchOptions(settled, kind, 0, SEARCH_PAGE_SIZE),
      enabled: !suspended && settled.length > 0 && settled.length <= 100,
    })),
  });
  const messageRead = useQuery({
    ...messageSearchOptions(scope, settled),
    enabled:
      !suspended &&
      scope !== null &&
      settled.length > 0 &&
      settled.length <= 100,
  });
  const region = useWorkspaceDisplayRegion();
  const formatDate = useCallback(
    (value: string) =>
      region
        ? formatWorkspaceDate(value, region, {
            month: "short",
            day: "numeric",
          })
        : new Intl.DateTimeFormat(undefined, {
            month: "short",
            day: "numeric",
          }).format(new Date(value)),
    [region],
  );
  const cards = CARDS.filter(
    (kind) => kind !== "message" || scope !== null,
  ).map((kind) => {
    if (kind === "message") {
      const read = messageRead as UseQueryResult<unknown>;
      return {
        kind,
        read,
        queryKey: messageSearchOptions(scope, settled).queryKey as QueryKey,
      };
    }
    const read = reads[SEARCH_KINDS.indexOf(kind)] as UseQueryResult<unknown>;
    return {
      kind,
      read,
      queryKey: platformSearchOptions(settled, kind, 0, SEARCH_PAGE_SIZE)
        .queryKey as QueryKey,
    };
  });
  const admissionDenied = cards.some((card) =>
    isSearchAdmissionError(card.read.error),
  );
  useEffect(() => {
    if (admissionDenied) requestSessionRecheck();
  }, [admissionDenied]);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    searchInputRef.current =
      searchWrapRef.current?.querySelector<HTMLElement>("input") ?? null;
  });
  const waiting = settled !== search;
  return (
    <section className="space-y-6">
      <div ref={searchWrapRef} className="max-w-2xl">
        <SearchField
          label="Search workspace"
          value={query}
          onValueChange={onQueryChange}
          maxLength={100}
          placeholder="Search records, people, posts, events, messages, and files…"
        />
      </div>
      <div className="grid items-start gap-5 md:grid-cols-2">
        {cards.map((card) => (
          <SearchCard
            key={card.kind}
            kind={card.kind}
            read={card.read as unknown as CardRead}
            readAt={readStamp(card.read)}
            queryKey={card.queryKey}
            scope={scope}
            search={search}
            settled={settled}
            waiting={waiting}
            admissionDenied={admissionDenied}
            formatDate={formatDate}
            wordsScope={wordsScope}
            storageUserId={viewerId}
            storageOrganizationId={organizationId}
            focusTopRef={searchInputRef}
          />
        ))}
      </div>
      <p className="text-muted-foreground flex items-center gap-2 text-xs">
        <SearchIcon aria-hidden="true" className="size-4" />
        Results include workspace content you can read.
      </p>
    </section>
  );
}

function platformRow(item: PlatformSearchItem): CardRow {
  return {
    id: item.id,
    title: item.title,
    context: item.context_label,
    href: searchDestination(item),
    person: item.kind === "person" ? item : undefined,
  };
}

function SearchCard({
  kind,
  read,
  readAt,
  queryKey,
  scope,
  search,
  settled,
  waiting,
  admissionDenied,
  formatDate,
  wordsScope,
  storageUserId,
  storageOrganizationId,
  focusTopRef,
}: {
  kind: CardKind;
  read: CardRead;
  readAt: number;
  queryKey: QueryKey;
  scope: { org_id: string; user_id: string } | null;
  search: string;
  settled: string;
  waiting: boolean;
  admissionDenied: boolean;
  formatDate: (value: string) => string;
  wordsScope: string;
  storageUserId: string;
  storageOrganizationId: string | null;
  focusTopRef: RefObject<HTMLElement | null>;
}) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const desktop = useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(desktopQuery).matches,
    () => true,
  );
  const sectionRef = useRef<HTMLElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null,
  );
  const scrollElementRef = useRef<HTMLDivElement | null>(null);
  const setScrollRef = useCallback((node: HTMLDivElement | null) => {
    scrollElementRef.current = node;
    setScrollElement(node);
  }, []);
  const resetKey = useMemo(
    () =>
      JSON.stringify({
        kind,
        search: settled,
        wordsScope,
        limit: SEARCH_PAGE_SIZE,
      }),
    [kind, settled, wordsScope],
  );
  const raw = read.data as AnyPageData | undefined;
  const firstPage = useMemo<InfinitePage<CardRow> | null>(() => {
    if (!raw) return null;
    const pagination = raw.pagination;
    const items =
      kind === "message"
        ? (raw as MessagePageData).items.map((hit) =>
            messageRow(hit, formatDate),
          )
        : (raw as PlatformPageData).items.map(platformRow);
    return {
      items,
      hasMore: pagination.has_more,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.total_is_capped,
    };
  }, [formatDate, kind, raw]);
  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<CardRow>> => {
      if (kind === "message") {
        if (!scope) return { items: [], hasMore: false, nextOffset: offset };
        const page = await searchMessages(
          scope,
          {
            q: settled,
            limit: SEARCH_PAGE_SIZE,
            offset,
            sort_by: "relevance",
            sort_order: "desc",
          },
          { signal },
        );
        return {
          items: page.items.map((hit) => messageRow(hit, formatDate)),
          hasMore: page.pagination.has_more,
          nextOffset: page.pagination.offset + page.pagination.count,
          total: page.pagination.total,
          totalIsCapped: page.pagination.total_is_capped,
        };
      }
      const page = await readPlatformSearch(
        settled,
        kind,
        offset,
        signal,
        SEARCH_PAGE_SIZE,
      );
      return {
        items: page.items.map(platformRow),
        hasMore: page.pagination.has_more,
        nextOffset: page.pagination.offset + page.pagination.count,
        total: page.pagination.total,
        totalIsCapped: page.pagination.total_is_capped,
      };
    },
    [formatDate, kind, scope, settled],
  );
  const refreshFirstPage = useCallback(async () => {
    const result = await read.refetch();
    if (result.isError) throw result.error;
  }, [read]);
  const onAccessLost = useCallback(
    (error: ApiError) => {
      if (deniedSearchErrors.has(error)) return;
      deniedSearchErrors.add(error);
      if (error.status === 401) {
        clearSavedSearchListsForUser(storageUserId);
        recordListDenial(
          client,
          [
            ["platform", "search"],
            ["platform", "search-panel", "messages"],
          ],
          error,
        );
        return;
      }
      clearSavedSearchListsForKind(storageUserId, storageOrganizationId, kind);
      const matchingKeys = client
        .getQueryCache()
        .findAll({ queryKey: ["platform", "search"] })
        .filter((query) => {
          const meta = query.queryKey[2];
          return (
            typeof meta === "object" &&
            meta !== null &&
            "kind" in meta &&
            meta.kind === kind
          );
        })
        .map((query) => query.queryKey);
      const keys = matchingKeys.length ? matchingKeys : [queryKey];
      if (kind === "message")
        keys.push(["platform", "search-panel", "messages"]);
      recordListDenial(client, keys, error);
    },
    [client, kind, queryKey, storageOrganizationId, storageUserId],
  );
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const handleFocusItem = useCallback((id: string) => {
    setPendingFocusId(id);
  }, []);
  const list = useInfiniteList<CardRow>({
    resetKey,
    firstPage,
    firstPageError: read.error,
    readAt,
    getId: (row) => row.id,
    loadPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More results could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost,
    scrollElement: desktop ? scrollElement : null,
    rootMargin: desktop ? "240px 0px" : "-999999px 0px",
    enabled:
      !suspended &&
      !waiting &&
      !admissionDenied &&
      settled.length > 0 &&
      settled.length <= 100,
    onFocusItem: handleFocusItem,
    focusTopRef,
  });

  const [restored] = useState<SavedSearchList | null>(() => {
    if (typeof window === "undefined") return null;
    const saved = readSavedList(
      kind,
      storageUserId,
      storageOrganizationId,
      wordsScope,
    );
    return saved && saved.resetKey === resetKey && saved.loadedCount > 1
      ? saved
      : null;
  });
  const restoreTargetRef = useRef<number | null>(
    restored ? Math.min(restored.loadedCount, 200) : null,
  );
  const restoreScrollRef = useRef(restored?.scrollTop ?? 0);
  const restoreAnchorRef = useRef<string | null>(restored?.anchorId ?? null);
  const anchorIdRef = useRef<string | null>(null);
  const countRef = useRef(list.items.length);
  const stateRef = useRef({
    desktop,
    resetKey,
    wordsScope,
    storageUserId,
    storageOrganizationId,
    suspended,
  });
  useLayoutEffect(() => {
    countRef.current = list.items.length;
    stateRef.current = {
      desktop,
      resetKey,
      wordsScope,
      storageUserId,
      storageOrganizationId,
      suspended,
    };
  });
  const persist = useCallback(() => {
    if (restoreTargetRef.current !== null || countRef.current === 0) return;
    const current = stateRef.current;
    if (current.suspended || !current.storageUserId) return;
    const scrollTop = current.desktop
      ? (scrollElementRef.current?.scrollTop ?? 0)
      : typeof window !== "undefined"
        ? window.scrollY
        : 0;
    writeSavedList(kind, current.storageUserId, current.storageOrganizationId, {
      userId: current.storageUserId,
      organizationId: current.storageOrganizationId,
      scope: current.wordsScope,
      resetKey: current.resetKey,
      scrollTop,
      loadedCount: countRef.current,
      anchorId: anchorIdRef.current,
    });
  }, [kind]);
  useEffect(() => {
    anchorIdRef.current = null;
  }, [resetKey]);
  const rememberAnchor = useCallback(
    (id: string) => {
      anchorIdRef.current = id;
      persist();
    },
    [persist],
  );
  useEffect(() => {
    if (suspended) return;
    const target: HTMLElement | Window =
      desktop && scrollElement ? scrollElement : window;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        persist();
      });
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      target.removeEventListener("scroll", onScroll);
    };
  }, [desktop, persist, scrollElement, suspended]);
  useEffect(() => {
    if (suspended || restoreTargetRef.current !== null) return;
    if (list.items.length > 0) persist();
  }, [list.items.length, persist, suspended]);
  const listFailed = Boolean(read.error) || Boolean(list.accessLost);
  useEffect(() => {
    if (restoreTargetRef.current === null) return;
    if (listFailed || admissionDenied) {
      restoreTargetRef.current = null;
      return;
    }
    if (!firstPage || waiting) return;
    const target = restoreTargetRef.current;
    if (
      list.items.length < target &&
      list.hasMore &&
      !list.loadingMore &&
      !list.error
    ) {
      void list.loadMore();
      return;
    }
    if (list.loadingMore) return;
    restoreTargetRef.current = null;
    if (desktop && !scrollElement) {
      restoreTargetRef.current = target;
      return;
    }
    const top = restoreScrollRef.current;
    const container = scrollElementRef.current;
    if (desktop && container) container.scrollTop = top;
    else if (!desktop && typeof window !== "undefined")
      window.scrollTo({ top, behavior: "instant" as ScrollBehavior });
    const anchor = restoreAnchorRef.current;
    restoreAnchorRef.current = null;
    if (anchor) {
      window.requestAnimationFrame(() => {
        const row = sectionRef.current?.querySelector<HTMLElement>(
          `[data-search-row-id="${CSS.escape(anchor)}"]`,
        );
        const target =
          row?.querySelector<HTMLElement>("a") ??
          row?.querySelector<HTMLElement>("button");
        target?.focus({ preventScroll: true });
      });
    }
  }, [
    admissionDenied,
    desktop,
    firstPage,
    list,
    listFailed,
    scrollElement,
    settled,
    waiting,
  ]);

  const failed = listFailed || admissionDenied;
  const data = !waiting && !failed ? firstPage : null;
  const title = TITLES[kind];
  const rows = list.items;
  useEffect(() => {
    if (!pendingFocusId) return;
    const row = sectionRef.current?.querySelector<HTMLElement>(
      `[data-search-row-id="${CSS.escape(pendingFocusId)}"]`,
    );
    const target =
      row?.querySelector<HTMLElement>("a") ??
      row?.querySelector<HTMLElement>("button");
    if (!target) return;
    target.focus();
    setPendingFocusId(null);
  }, [pendingFocusId, rows]);
  const rowList = (
    <ul className="divide-y">
      {rows.map((row) => {
        const href = row.href;
        const content = (
          <>
            <span className="min-w-0">
              <span className="line-clamp-2">{row.title}</span>
              <span className="text-muted-foreground mt-1 block text-xs">
                {row.context}
              </span>
            </span>
            {href ? (
              <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
            ) : null}
          </>
        );
        return (
          <li key={row.id} data-search-row-id={row.id}>
            {row.person ? (
              <div className="flex min-h-11 items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <PersonCardPopover
                    personId={row.person.id}
                    label={row.person.title}
                  />
                  <p className="text-muted-foreground text-xs">{row.context}</p>
                </div>
                {href ? (
                  <GuardedWorkspaceLink
                    href={href}
                    aria-label={`Open ${row.person.title}`}
                    onClick={() => rememberAnchor(row.id)}
                    className="text-primary focus-visible:outline-ring inline-flex min-h-11 shrink-0 items-center gap-1 rounded-sm px-2 underline underline-offset-4 focus-visible:outline-2 xl:min-h-8"
                  >
                    Open <ArrowUpRight aria-hidden="true" className="size-4" />
                  </GuardedWorkspaceLink>
                ) : null}
              </div>
            ) : href ? (
              <GuardedWorkspaceLink
                href={href}
                onClick={() => rememberAnchor(row.id)}
                className="flex min-h-11 items-center justify-between gap-3 py-3 text-sm hover:underline"
              >
                {content}
              </GuardedWorkspaceLink>
            ) : (
              <div className="flex min-h-11 items-center gap-3 py-3 text-sm">
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
  const listEnd = (
    <InfiniteListEnd
      hasMore={list.hasMore}
      loadingMore={list.loadingMore}
      error={list.error}
      loadedPages={list.loadedPages}
      itemCount={rows.length}
      stalled={list.stalled}
      hasUpdates={list.hasUpdates}
      sentinelRef={list.sentinelRef}
      loadMoreButtonRef={list.loadMoreButtonRef}
      containerRef={list.endContainerRef}
      statusRef={list.statusRef}
      endRef={list.endRef}
      retryTargetRef={list.retryTargetRef}
      onLoadMore={() => void list.loadMore()}
      onRetry={() => void list.retry()}
      onRefresh={() => void list.refresh()}
      className="px-0 py-0 empty:hidden"
    />
  );
  const footer = (
    <InfiniteListFooter
      total={list.total}
      totalIsCapped={list.totalIsCapped}
      one="result"
      many="results"
      showBackToTop={list.showBackToTop}
      onBackToTop={list.backToTop}
      className="px-0"
    />
  );
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={`${title} search results`}
      className="outline-none"
    >
      <Panel title={title}>
        {!search ? (
          <p className="text-muted-foreground text-sm">
            Enter a search to find {title.toLowerCase()}.
          </p>
        ) : failed ? (
          <div className="space-y-3">
            <p role="alert" className="text-destructive text-sm">
              {title} could not be searched.
            </p>
            <Action
              onClick={() => void read.refetch()}
              disabled={read.isFetching}
            >
              Try again
            </Action>
            <ErrorReference
              id={
                admissionDenied
                  ? undefined
                  : apiErrorReference(read.error ?? list.accessLost)
              }
            />
          </div>
        ) : (
          <LoadingRegion
            loading={waiting || read.isPending}
            label={`Searching ${title.toLowerCase()}…`}
            skeleton={<SearchCardSkeleton kind={kind} />}
          >
            {data && !rows.length ? (
              <p className="text-muted-foreground text-sm">
                No matching {title.toLowerCase()}.
              </p>
            ) : null}
            {rows.length ? (
              <>
                {desktop ? (
                  <div
                    ref={setScrollRef}
                    data-slot="search-section-scroll"
                    className="max-h-96 overflow-y-auto [overscroll-behavior:auto]"
                  >
                    {rowList}
                    {listEnd}
                  </div>
                ) : (
                  <>
                    {rowList}
                    {listEnd}
                  </>
                )}
                {footer}
              </>
            ) : null}
          </LoadingRegion>
        )}
      </Panel>
    </section>
  );
}

/** A message opens at itself in OpenComms, with its matched words marked. */
function messageRow(
  hit: SearchHit,
  formatDate: (value: string) => string,
): CardRow {
  return {
    id: hit.message_id,
    title: excerptParts(hit.excerpt, hit.matches).map((part, index) =>
      part.marked ? (
        <mark
          key={index}
          className="bg-action-tint rounded-sm px-px text-inherit"
        >
          {part.text}
        </mark>
      ) : (
        <span key={index}>{part.text}</span>
      ),
    ),
    context: `${hit.conversation_name} · ${hit.author_name} · ${formatDate(hit.created_at)}`,
    href: `/comms?conversation=${encodeURIComponent(hit.conversation_id)}&message=${encodeURIComponent(hit.message_id)}` as Route,
  };
}
