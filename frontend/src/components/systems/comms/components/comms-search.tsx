"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { FieldErrorText } from "@/components/ui/field";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DEFAULT_OVERLAP,
  SEARCH_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { ApiError } from "@/lib/api";
import { useMediaQuery } from "@/lib/use-media-query";
import { recordListDenial } from "@/components/systems/openview/adapters/openview-queries";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingRegion } from "@/components/ui/loading-region";
import { CommsSearchSkeleton } from "./comms-skeletons";
import { searchRequestSchema } from "../contract/schemas";
import type { SearchHit, SearchRequest } from "../contract/types";
import { useCommsClient } from "../state/client-context";
import { useCommsRead } from "../state/runtime";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useVisiblePeople } from "../state/use-visible-people";
import type { NavigationState } from "../state/use-comms-navigation";
import { CommsSearchResults } from "./comms-search-results";

type Filters = {
  who: string;
  where: string;
  on: string;
  after: string;
  before: string;
  has: string;
  is: string;
};
type FilterName = "Who" | "When" | "Has" | "Is";
const filterNames: readonly FilterName[] = ["Who", "When", "Has", "Is"];
const desktopQuery = "(min-width: 80rem)";
function focusHit(id: string) {
  document
    .querySelector<HTMLElement>(`[data-hit-id="${CSS.escape(id)}"] button`)
    ?.focus();
}

export default function CommsSearch({
  open,
  onOpenChange,
  query,
  onQueryChange,
  returnFocus,
  navigation,
  autoSubmit = false,
  defaultWhere,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (value: string) => void;
  returnFocus: () => HTMLElement | false;
  navigation: NavigationState;
  /** Submit the provided query at once, as the Find action does. */
  autoSubmit?: boolean;
  /** Override the default Where scope; the header search uses the open one. */
  defaultWhere?: "all" | "current";
}) {
  const binding = useCommsClient();
  const queryClient = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const desktop = useMediaQuery(desktopQuery, true);
  const workspace = useCommsWorkspaceView();
  const metadata =
    workspace.client === binding.client &&
    !binding.error &&
    !binding.scope?.isRefused()
      ? workspace
      : undefined;
  const rooms =
    metadata?.bootstrap?.conversations.map(({ conversation }) => ({
      id: conversation.id,
      name:
        conversation.kind === "channel"
          ? conversation.name
          : (metadata.directs.find((row) => row.id === conversation.id)?.user ??
            "Private conversation"),
    })) ?? [];
  // A list view, such as Inbox, shows no conversation to search in.
  const current = navigation.view
    ? undefined
    : rooms.find((room) => room.id === navigation.selected);
  const defaults = (): Filters => ({
    who: "",
    where: defaultWhere ?? "current",
    on: "",
    after: "",
    before: "",
    has: "",
    is: "",
  });
  const [filters, setFilters] = useState<Filters>(defaults);
  const where = filters.where === "current" && !current ? "all" : filters.where;
  const [active, setActive] = useState<FilterName[]>([]);
  // The Who picker reads everyone in the viewer's conversations when it opens.
  const visible = useVisiblePeople(open && active.includes("Who"));
  const people = metadata ? visible : [];
  // The open conversation is the default scope; Find overrides it to all.
  const criteria = searchRequestSchema.safeParse({
    q: query,
    from: filters.who || undefined,
    in: where === "current" ? current?.id : where === "all" ? undefined : where,
    on: filters.on || undefined,
    after: filters.after || undefined,
    before: filters.before || undefined,
    has: filters.has || undefined,
    is: filters.is || undefined,
    limit: 25,
    offset: 0,
  });
  const [request, setRequest] = useState<SearchRequest | null>(() =>
    autoSubmit && open && criteria.success ? criteria.data : null,
  );
  const [validation, setValidation] = useState("");
  const [target, setTarget] = useState<{
    conversation: string;
    message: string;
  }>();
  const id = useId();
  // Both query entries share these normalized criteria; pagination is not a filter.
  const activeRequest =
    request &&
    criteria.success &&
    JSON.stringify({ ...request, offset: 0 }) === JSON.stringify(criteria.data)
      ? request
      : null;
  const key = activeRequest
    ? `search:${JSON.stringify(activeRequest)}`
    : "search:idle";
  const scope = binding.scope;
  const results = useCommsRead(
    key,
    (client, signal) => client.search(activeRequest ?? {}, { signal }),
    open && !!activeRequest,
  );
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const firstPage = useMemo<InfinitePage<SearchHit> | null>(() => {
    if (!results.data) return null;
    const p = results.data.pagination;
    return {
      items: results.data.items,
      hasMore: p.has_more,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.total_is_capped,
    };
  }, [results.data]);
  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<SearchHit>> => {
      if (!activeRequest || !scope || !binding.client)
        return { items: [], hasMore: false, nextOffset: offset };
      const page = await scope.read(
        key,
        (readSignal) =>
          binding.client!.search(
            { ...activeRequest, limit: SEARCH_PAGE_SIZE, offset },
            { signal: readSignal },
          ),
        signal,
      );
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.has_more,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.total_is_capped,
      };
    },
    [activeRequest, binding.client, key, scope],
  );
  const refreshFirstPage = useCallback(async () => {
    const response = await results.reload();
    if (response.isError) throw response.error;
  }, [results]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      if (!scope) return;
      const current: QueryKey = [...scope.keys.conversation(key), "read"];
      const searchKeys = queryClient
        .getQueryCache()
        .findAll({ queryKey: scope.keys.all })
        .map((query) => query.queryKey)
        .filter(
          (queryKey) =>
            queryKey[3] === "conversation" &&
            typeof queryKey[4] === "string" &&
            queryKey[4].startsWith("search:") &&
            queryKey[5] === "read",
        );
      recordListDenial(
        queryClient,
        error.status === 404
          ? [current]
          : searchKeys.length
            ? searchKeys
            : [current],
        error,
      );
    },
    [key, queryClient, scope],
  );
  const list = useInfiniteList<SearchHit>({
    resetKey: key,
    firstPage,
    firstPageError: results.rawError,
    readAt: results.dataUpdatedAt,
    getId: (hit) => hit.message_id,
    loadPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More results could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement: desktop ? scrollElement : null,
    rootMargin: desktop ? "240px 0px" : "-999999px 0px",
    enabled: open && !!activeRequest && !suspended,
    onFocusItem: focusHit,
  });
  const initialFetch = useRef(false);
  useEffect(() => {
    if (!autoSubmit || !open || initialFetch.current || !request) return;
    initialFetch.current = true;
    if (results.status === "ready" && !results.refreshing) results.reload();
  }, [autoSubmit, open, request, results]);
  const data = activeRequest && !results.error ? results.data : undefined;

  function change(key: keyof Filters, value: string) {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setRequest(null);
    setValidation("");
  }
  const addButton = useRef<HTMLButtonElement | null>(null);
  const added = useRef<FilterName | null>(null);
  function addFilter(name: FilterName) {
    added.current = name;
    setActive((current) =>
      current.includes(name) ? current : [...current, name],
    );
  }
  function removeFilter(name: FilterName) {
    // This control goes away, so the focus moves to its neighbour first.
    const shown = filterNames.filter((item) => active.includes(item));
    const index = shown.indexOf(name);
    const next = shown[index + 1] ?? shown[index - 1];
    (next
      ? document.getElementById(`${id}-remove-${next}`)
      : addButton.current
    )?.focus();
    setActive((current) => current.filter((item) => item !== name));
    setFilters((previous) => {
      switch (name) {
        case "Who":
          return { ...previous, who: "" };
        case "When":
          return { ...previous, on: "", after: "", before: "" };
        case "Has":
          return { ...previous, has: "" };
        case "Is":
          return { ...previous, is: "" };
      }
    });
    setRequest(null);
    setValidation("");
  }
  function submit() {
    if (!criteria.success) {
      setValidation(
        "Check the filters. Choose an After date before the Before date.",
      );
      setRequest(null);
      return;
    }
    setValidation("");
    if (JSON.stringify(request) === JSON.stringify(criteria.data))
      void list.refresh();
    else setRequest(criteria.data);
  }

  // A slow history read must receive its highlight after the article materializes,
  // not consume the highlight's lifetime while only a loading region is visible.
  const selected = navigation.selected,
    messageId = navigation.messageId;
  const setHighlightedId = navigation.setHighlightedId;
  useEffect(() => {
    if (
      !target ||
      selected !== target.conversation ||
      messageId !== target.message
    )
      return;
    let clear: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => reveal());
    const deadline = setTimeout(() => {
      observer.disconnect();
      setTarget(undefined);
    }, 10_000);
    function reveal() {
      const article = document.getElementById(target!.message);
      if (clear || !article?.getClientRects().length) return;
      observer.disconnect();
      clearTimeout(deadline);
      setHighlightedId(target!.message);
      clear = setTimeout(() => {
        setHighlightedId((value) => (value === target!.message ? "" : value));
        setTarget(undefined);
      }, 2500);
    }
    observer.observe(document.body, { childList: true, subtree: true });
    reveal();
    return () => {
      observer.disconnect();
      clearTimeout(deadline);
      if (clear) clearTimeout(clear);
    };
  }, [target, selected, messageId, setHighlightedId]);

  function openHit(hit: SearchHit) {
    const thread = hit.parent_id
      ? metadata?.threads.find(
          (row) =>
            row.messageId === hit.parent_id &&
            row.conversation === hit.conversation_id,
        )
      : undefined;
    setTarget({ conversation: hit.conversation_id, message: hit.message_id });
    navigation.setSearch("");
    navigation.navigate(hit.conversation_id, {
      message: hit.message_id,
      thread: thread?.id ?? null,
      panel: hit.parent_id ? "thread" : null,
    });
    onOpenChange(false);
  }

  function renderFilter(name: FilterName) {
    switch (name) {
      case "Who":
        return (
          <div key={name} className="flex min-w-0 items-center gap-1">
            <label
              htmlFor={`${id}-who`}
              className="text-muted-foreground shrink-0 text-xs max-sm:w-12"
            >
              Who
            </label>
            <div className="w-44 min-w-0">
              <NativeSelect
                id={`${id}-who`}
                className="w-full"
                value={filters.who}
                onChange={(event) => change("who", event.target.value)}
              >
                <NativeSelectOption value="">Anyone</NativeSelectOption>
                {people.map((person) => (
                  <NativeSelectOption key={person.id} value={person.id}>
                    {person.name}
                  </NativeSelectOption>
                ))}
                {filters.who &&
                  !people.some((person) => person.id === filters.who) && (
                    <NativeSelectOption value={filters.who}>
                      Selected person
                    </NativeSelectOption>
                  )}
              </NativeSelect>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              id={`${id}-remove-Who`}
              aria-label="Remove Who"
              onClick={() => removeFilter("Who")}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        );
      case "When":
        return (
          <div key={name} className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-muted-foreground mr-1 text-xs font-medium max-sm:sr-only">
              When
            </span>
            {(["on", "after", "before"] as const).map((field) => (
              <label
                key={field}
                className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs"
              >
                <span className="shrink-0 max-sm:w-12">
                  {field[0].toUpperCase() + field.slice(1)}
                </span>
                <Input
                  id={field === "on" ? `${id}-when` : undefined}
                  type="date"
                  value={filters[field]}
                  onChange={(event) => change(field, event.target.value)}
                  className="w-36 min-w-0 max-sm:w-44"
                />
              </label>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              id={`${id}-remove-When`}
              aria-label="Remove When"
              onClick={() => removeFilter("When")}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        );
      case "Has":
        return (
          <div key={name} className="flex min-w-0 items-center gap-1">
            <label
              htmlFor={`${id}-has`}
              className="text-muted-foreground shrink-0 text-xs max-sm:w-12"
            >
              Has
            </label>
            <div className="w-36 min-w-0 max-sm:w-44">
              <NativeSelect
                id={`${id}-has`}
                className="w-full"
                value={filters.has}
                onChange={(event) => change("has", event.target.value)}
              >
                <NativeSelectOption value="">Anything</NativeSelectOption>
                <NativeSelectOption value="file">File</NativeSelectOption>
                <NativeSelectOption value="link">Link</NativeSelectOption>
                <NativeSelectOption value="record">Record</NativeSelectOption>
              </NativeSelect>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              id={`${id}-remove-Has`}
              aria-label="Remove Has"
              onClick={() => removeFilter("Has")}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        );
      case "Is":
        return (
          <div key={name} className="flex min-w-0 items-center gap-1">
            <label
              htmlFor={`${id}-is`}
              className="text-muted-foreground shrink-0 text-xs max-sm:w-12"
            >
              Is
            </label>
            <div className="w-36 min-w-0 max-sm:w-44">
              <NativeSelect
                id={`${id}-is`}
                className="w-full"
                value={filters.is}
                onChange={(event) => change("is", event.target.value)}
              >
                <NativeSelectOption value="">Any message</NativeSelectOption>
                <NativeSelectOption value="pinned">Pinned</NativeSelectOption>
                <NativeSelectOption value="thread">Thread</NativeSelectOption>
              </NativeSelect>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              id={`${id}-remove-Is`}
              aria-label="Remove Is"
              onClick={() => removeFilter("Is")}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        );
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        initialFocus={() => document.getElementById(`${id}-what`)}
        finalFocus={returnFocus}
        className="slim-ui rounded-overlay flex max-h-[90dvh] max-w-2xl flex-col gap-4 p-4 sm:p-5"
      >
        <DialogCloseButton />
        <DialogHeader className="pr-10">
          <DialogTitle>Search messages</DialogTitle>
          <DialogDescription>
            Find a message, then open it in its conversation.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="flex flex-col gap-3"
        >
          <label htmlFor={`${id}-what`} className="text-sm font-medium">
            What
          </label>
          <div className="flex gap-2">
            <Input
              id={`${id}-what`}
              value={query}
              maxLength={4000}
              placeholder="Words or a phrase"
              onChange={(event) => {
                onQueryChange(event.target.value);
                setRequest(null);
                setValidation("");
              }}
              className="min-w-0 flex-1"
            />
            <Button type="submit">Search messages</Button>
          </div>
          <div
            role="group"
            aria-label="Search filters"
            className="flex flex-wrap items-center gap-2"
          >
            <div className="w-56 max-w-full min-w-0 max-sm:w-full">
              <NativeSelect
                className="w-full"
                aria-label="Where"
                value={where}
                onChange={(event) => change("where", event.target.value)}
              >
                <NativeSelectOption value="current" disabled={!current}>
                  Current conversation
                </NativeSelectOption>
                <NativeSelectOption value="all">
                  All readable conversations
                </NativeSelectOption>
                {rooms.map((room) => (
                  <NativeSelectOption key={room.id} value={room.id}>
                    {room.name}
                  </NativeSelectOption>
                ))}
                {!["current", "all"].includes(where) &&
                  !rooms.some((room) => room.id === where) && (
                    <NativeSelectOption value={where}>
                      Conversation not available
                    </NativeSelectOption>
                  )}
              </NativeSelect>
            </div>
            {filterNames
              .filter((name) => active.includes(name))
              .map(renderFilter)}
            <DropdownMenu
              onOpenChange={(next) => {
                if (next) added.current = null;
              }}
            >
              <DropdownMenuTrigger
                ref={addButton}
                disabled={active.length === filterNames.length}
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    className="gap-1 px-2 text-xs"
                  />
                }
              >
                <Plus aria-hidden="true" className="size-4" />
                Add filter
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                aria-label="Add filter"
                finalFocus={() =>
                  (added.current &&
                    document.getElementById(
                      `${id}-${added.current.toLowerCase()}`,
                    )) ??
                  true
                }
                className="slim-ui min-w-40"
              >
                {filterNames
                  .filter((name) => !active.includes(name))
                  .map((name) => (
                    <DropdownMenuItem
                      key={name}
                      onClick={() => addFilter(name)}
                    >
                      {name}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="ghost"
              className="px-2 text-xs"
              onClick={() => {
                setFilters(defaults());
                setActive([]);
                onQueryChange("");
                setRequest(null);
                setValidation("");
              }}
            >
              Clear filters
            </Button>
          </div>
          {validation && <FieldErrorText>{validation}</FieldErrorText>}
        </form>
        <LoadingRegion
          loading={!!activeRequest && results.status === "loading"}
          label="Searching messages"
          skeleton={
            <div className="flex flex-col gap-2 py-3">
              <CommsSearchSkeleton rows={4} seed={5} />
            </div>
          }
        >
          {!activeRequest ? (
            <p className="text-muted-foreground py-6 text-sm">
              Choose filters, then search messages you can read.
            </p>
          ) : results.error ? (
            <ReadError
              className="my-4"
              message="Search could not be loaded. Try again."
              reference={results.reference}
              onRetry={() => void results.reload()}
            />
          ) : (
            data && (
              <CommsSearchResults
                list={list}
                desktop={desktop}
                refreshing={results.refreshing}
                showAvatars={
                  metadata?.configuration.preferences[
                    binding.client?.context.user_id ?? ""
                  ]?.avatars !== false
                }
                onOpen={openHit}
                onScrollElement={setScrollElement}
              />
            )
          )}
        </LoadingRegion>
      </DialogContent>
    </Dialog>
  );
}
