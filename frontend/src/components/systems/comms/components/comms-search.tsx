"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { FieldErrorText } from "@/components/ui/field";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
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
  const current = rooms.find((room) => room.id === navigation.selected);
  const defaults = (): Filters => ({
    who: "",
    where: defaultWhere ?? (current ? "current" : "all"),
    on: "",
    after: "",
    before: "",
    has: "",
    is: "",
  });
  const [filters, setFilters] = useState<Filters>(defaults);
  const [active, setActive] = useState<FilterName[]>([]);
  // The Who picker reads everyone in the viewer's conversations when it opens.
  const visible = useVisiblePeople(open && active.includes("Who"));
  const people = metadata ? visible : [];
  // The open conversation is the default scope; Find overrides it to all.
  const criteria = searchRequestSchema.safeParse({
    q: query,
    from: filters.who || undefined,
    in:
      filters.where === "current"
        ? current?.id
        : filters.where === "all"
          ? undefined
          : filters.where,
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
  const results = useCommsRead(
    key,
    (client, signal) => client.search(activeRequest ?? {}, { signal }),
    open && !!activeRequest,
  );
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
  function addFilter(name: FilterName) {
    setActive((current) =>
      current.includes(name) ? current : [...current, name],
    );
  }
  function removeFilter(name: FilterName) {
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
      results.reload();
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
              className="text-muted-foreground text-xs"
            >
              Who
            </label>
            <div className="w-44 min-w-0">
              <Select
                id={`${id}-who`}
                value={filters.who}
                onValueChange={(value) => change("who", value)}
              >
                <SelectItem value="">Anyone</SelectItem>
                {people.map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    {person.name}
                  </SelectItem>
                ))}
                {filters.who &&
                  !people.some((person) => person.id === filters.who) && (
                    <SelectItem value={filters.who}>Selected person</SelectItem>
                  )}
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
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
            <span className="text-muted-foreground text-xs">When</span>
            {(["on", "after", "before"] as const).map((field) => (
              <label
                key={field}
                className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs"
              >
                {field[0].toUpperCase() + field.slice(1)}
                <Input
                  type="date"
                  value={filters[field]}
                  onChange={(event) => change(field, event.target.value)}
                  className="w-36 min-w-0"
                />
              </label>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="icon"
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
              className="text-muted-foreground text-xs"
            >
              Has
            </label>
            <div className="w-36 min-w-0">
              <Select
                id={`${id}-has`}
                value={filters.has}
                onValueChange={(value) => change("has", value)}
              >
                <SelectItem value="">Anything</SelectItem>
                <SelectItem value="file">File</SelectItem>
                <SelectItem value="link">Link</SelectItem>
                <SelectItem value="record">Record</SelectItem>
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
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
              className="text-muted-foreground text-xs"
            >
              Is
            </label>
            <div className="w-36 min-w-0">
              <Select
                id={`${id}-is`}
                value={filters.is}
                onValueChange={(value) => change("is", value)}
              >
                <SelectItem value="">Any message</SelectItem>
                <SelectItem value="pinned">Pinned</SelectItem>
                <SelectItem value="thread">Thread</SelectItem>
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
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
            <div className="w-56 max-w-full min-w-0">
              <Select
                aria-label="Where"
                value={filters.where}
                onValueChange={(value) => change("where", value)}
              >
                <SelectItem value="current" disabled={!current}>
                  Current conversation
                </SelectItem>
                <SelectItem value="all">All readable conversations</SelectItem>
                {rooms.map((room) => (
                  <SelectItem key={room.id} value={room.id}>
                    {room.name}
                  </SelectItem>
                ))}
              </Select>
            </div>
            {filterNames
              .filter((name) => active.includes(name))
              .map(renderFilter)}
            <DropdownMenu>
              <DropdownMenuTrigger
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
              onRetry={results.reload}
            />
          ) : (
            data && (
              <CommsSearchResults
                page={data}
                refreshing={results.refreshing}
                onOpen={openHit}
                onPage={(offset) => setRequest({ ...activeRequest, offset })}
              />
            )
          )}
        </LoadingRegion>
      </DialogContent>
    </Dialog>
  );
}
