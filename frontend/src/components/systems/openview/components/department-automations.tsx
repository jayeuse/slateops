"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, Ref } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Plus, Zap } from "lucide-react";

import { departmentNavigationOptions } from "@/components/department-navigation";
import {
  dashboardHref,
  departmentNavigation,
} from "@/components/department-navigation-model";
import { PageHeader } from "@/components/page-header";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { Skeleton } from "@/components/ui/skeleton";
import { useDisplayRegion } from "@/components/use-display-region";
import { apiErrorReference, isEditionRefusal } from "@/lib/api-errors";
import { ApiError } from "@/lib/api";
import type { WorkspaceRegion } from "@/lib/date-time";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import { workspaceCalendarQueryOptions } from "../../manage/adapters/workspace-api";
import {
  useFeatureReady,
  useHasFeature,
} from "../../shared/adapters/license-api";
import { EditionPreview } from "../../shared/components/edition-preview";
import {
  allFieldsOptions,
  authMeOptions,
  catalogFirstPageOptions,
  openViewKeys,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import {
  listDepartmentAutomations,
  type AutomationTargets,
  type ModuleAutomation,
} from "../adapters/rules-api";
import {
  departmentRulesOptions,
  ruleTargetsOptions,
} from "../adapters/rules-queries";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { canManageOpenView } from "../domain/manage-access";
import { parseOpenViewUrl, serializeOpenViewUrl } from "../domain/model";
import { ruleSentenceParts } from "../domain/rule-words";
import { DepartmentAutomationApprovals } from "./department-automation-approvals";
import { DepartmentAutomationsSkeleton } from "./openview-sheet-skeletons";
import { SentencePartsText } from "./guard-message-preview";
import { RuleRowStatusBadges } from "./module-rules-section";

const DEPARTMENT_RULES_PAGE_SIZE = FULL_PAGE_SIZE;

function moduleAutomationsHref(moduleId: string): string {
  return serializeOpenViewUrl({
    section: "views",
    module: moduleId,
    tab: "automations",
  });
}

function DepartmentRulesSkeleton() {
  return <DepartmentAutomationsSkeleton />;
}

export type DepartmentAutomationsBodyProps = {
  departmentName: string;
  /** The department's name is still being read: the title shows a bar. */
  departmentPending?: boolean;
  /** Every module of the department, listed whether or not it has a rule. */
  modules?: readonly { id: string; name: string }[];
  rules: readonly ModuleAutomation[];
  fieldsByModule?: Readonly<Record<string, readonly OpenViewDataSourceField[]>>;
  targetsByModule?: Readonly<Record<string, AutomationTargets | undefined>>;
  /** The department's own approval block, above the module groups. */
  approvals?: ReactNode;
  loading: boolean;
  error: unknown;
  region?: WorkspaceRegion;
  /** More pages of rules exist: a module without one here may still have some. */
  hasMore?: boolean;
  onRetry: () => void;
  /** The shared end control: sentinel, loading rows, error, Load more, end. */
  end?: ReactNode;
  /** The live-update notice above the list. */
  updates?: ReactNode;
  /** Lets the page bind the engine to this scrolling list. */
  scrollRef?: Ref<HTMLDivElement>;
};

/** Presentational OpenView department Automations index grouped by module (D3, AC-E12). */
export function DepartmentAutomationsBody({
  departmentName,
  departmentPending = false,
  modules = [],
  rules,
  fieldsByModule = {},
  targetsByModule = {},
  approvals,
  loading,
  error,
  region,
  hasMore = false,
  onRetry,
  end,
  updates,
  scrollRef,
}: DepartmentAutomationsBodyProps) {
  const id = useId();
  const groups = useMemo(() => {
    const byModule = new Map<
      string,
      { moduleId: string; moduleName: string; rules: ModuleAutomation[] }
    >();
    // With more rules to load, a module without one here may still have some.
    for (const entry of hasMore ? [] : modules) {
      byModule.set(entry.id, {
        moduleId: entry.id,
        moduleName: entry.name,
        rules: [],
      });
    }
    for (const rule of rules) {
      const existing = byModule.get(rule.moduleId);
      if (existing) {
        existing.rules.push(rule);
      } else {
        byModule.set(rule.moduleId, {
          moduleId: rule.moduleId,
          moduleName: rule.moduleName,
          rules: [rule],
        });
      }
    }
    return [...byModule.values()]
      .sort((a, b) => a.moduleName.localeCompare(b.moduleName))
      .map((group) => ({
        ...group,
        rules: [...group.rules].sort(
          (a, b) =>
            a.position - b.position ||
            a.name.localeCompare(b.name) ||
            a.id.localeCompare(b.id),
        ),
      }));
  }, [modules, rules, hasMore]);

  const ruledModules = groups.filter((group) => group.rules.length > 0).length;
  const description: ReactNode = loading ? (
    <Skeleton height={10} width={180} />
  ) : error ? undefined : rules.length === 0 ? (
    "No workflows yet"
  ) : (
    `${rules.length} ${rules.length === 1 ? "workflow" : "workflows"} across ${ruledModules} ${ruledModules === 1 ? "module" : "modules"}`
  );

  return (
    <div className="openview-ui slim-ui flex min-h-0 min-w-0 flex-col xl:flex-1">
      <div className="shrink-0">
        <PageHeader
          title={`${departmentName} automations`}
          titleLoading={departmentPending}
          description={description}
        />
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2"
      >
        <LoadingRegion
          loading={loading}
          label="Loading department automations…"
          skeleton={<DepartmentRulesSkeleton />}
        >
          <div className="flex min-w-0 flex-col gap-6 pb-4">
            {updates}
            {approvals}
            {error ? (
              <ReadError
                message="Department automations could not load."
                reference={apiErrorReference(error)}
                onRetry={onRetry}
              />
            ) : groups.length === 0 ? (
              <div className="bg-muted shadow-well border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
                <Zap
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span className="font-medium">
                  No workflows in this department yet
                </span>
              </div>
            ) : (
              <>
                {groups.map((group) => {
                  const groupHeadingId = `${id}-module-${group.moduleId}`;
                  return (
                    <section
                      key={group.moduleId}
                      aria-labelledby={groupHeadingId}
                      className="flex min-w-0 flex-col gap-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2
                          id={groupHeadingId}
                          data-slot="section-title"
                          className="text-base font-semibold"
                        >
                          {group.moduleName}
                        </h2>
                        <Button asChild variant="outline" className="shrink-0">
                          <Link
                            href={
                              `${moduleAutomationsHref(group.moduleId)}&add=rule` as Route
                            }
                            aria-label={`Add a workflow in ${group.moduleName}`}
                          >
                            <Plus aria-hidden="true" />
                            Add a workflow
                          </Link>
                        </Button>
                      </div>

                      {group.rules.length === 0 ? (
                        <p className="bg-muted shadow-well border-border text-muted-foreground rounded-container flex min-h-12 items-center border border-dashed px-4 py-3 text-sm">
                          No workflows yet
                        </p>
                      ) : (
                        <Card className="w-full min-w-0 self-auto overflow-hidden">
                          <ul
                            aria-label={`${group.moduleName} automations`}
                            className="divide-border flex min-w-0 flex-col divide-y"
                          >
                            {group.rules.map((rule) => {
                              const href = moduleAutomationsHref(rule.moduleId);
                              const sentenceId = `${id}-rule-${rule.id}`;
                              const parts = ruleSentenceParts(rule, {
                                moduleName: group.moduleName,
                                fields: fieldsByModule[rule.moduleId] ?? [],
                                targets: targetsByModule[rule.moduleId],
                              });
                              return (
                                <li
                                  key={rule.id}
                                  data-rule-id={rule.id}
                                  tabIndex={-1}
                                  className="min-w-0 outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
                                >
                                  <Link
                                    href={href as Route}
                                    scroll={false}
                                    aria-describedby={sentenceId}
                                    className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11 min-w-0 flex-col gap-2 px-4 py-3 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                                  >
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                                        <Zap
                                          aria-hidden="true"
                                          className="text-muted-foreground size-4 shrink-0"
                                        />
                                        <span className="min-w-0 truncate text-sm font-medium">
                                          {rule.name}
                                        </span>
                                        <RuleRowStatusBadges
                                          rule={rule}
                                          region={region}
                                        />
                                      </div>
                                      <SentencePartsText
                                        id={sentenceId}
                                        parts={parts}
                                        className="text-xs leading-relaxed wrap-anywhere"
                                      />
                                    </div>
                                    <span className="text-action-text inline-flex shrink-0 items-center gap-1 text-xs font-medium">
                                      Open in {group.moduleName}
                                      <ArrowRight
                                        aria-hidden="true"
                                        className="size-3.5"
                                      />
                                    </span>
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        </Card>
                      )}
                    </section>
                  );
                })}

                {end}
              </>
            )}
          </div>
        </LoadingRegion>
      </div>
    </div>
  );
}

/**
 * OpenView department Automations index (`section=automations&department=<id>`).
 * Visible only to department-level managers and administrators (D3, AC-E12).
 */
export default function DepartmentAutomations() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlState = parseOpenViewUrl(`${pathname}?${searchParams.toString()}`);
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);

  const departmentsQuery = useQuery(departmentNavigationOptions());
  const modulesQuery = useQuery(catalogFirstPageOptions());
  const identity = useQuery(authMeOptions());
  const workspaceCalendar = useQuery(workspaceCalendarQueryOptions());
  const displayRegion = useDisplayRegion(workspaceCalendar.data);

  const hasAutomations = useHasFeature("automations");
  const automationsReady = useFeatureReady("automations");

  const departmentNames = useMemo(
    () =>
      new Map(
        (departmentsQuery.data?.items ?? []).map((item) => [
          item.id,
          item.name,
        ]),
      ),
    [departmentsQuery.data],
  );
  const readable = useMemo(
    () =>
      departmentsQuery.data && modulesQuery.data
        ? departmentNavigation(
            departmentsQuery.data.items,
            modulesQuery.data.items,
          )
        : null,
    [departmentsQuery.data, modulesQuery.data],
  );

  const firstManagedDepartmentId = useMemo(
    () =>
      readable?.find((dept) => canManageOpenView(identity.data, dept.id))?.id ??
      readable?.[0]?.id,
    [readable, identity.data],
  );

  const requestedDepartmentId = urlState.department;
  const effectiveDepartmentId =
    requestedDepartmentId ?? firstManagedDepartmentId ?? "";
  const departmentName =
    departmentNames.get(effectiveDepartmentId) ?? "Department";
  const canManage = canManageOpenView(identity.data, effectiveDepartmentId);

  useEffect(() => {
    if (requestedDepartmentId || !firstManagedDepartmentId) return;
    if (identity.isPending) return;
    if (!canManageOpenView(identity.data, firstManagedDepartmentId)) return;
    router.replace(
      serializeOpenViewUrl({
        section: "automations",
        department: firstManagedDepartmentId,
      }) as Route,
      { scroll: false },
    );
  }, [
    requestedDepartmentId,
    firstManagedDepartmentId,
    identity.isPending,
    identity.data,
    router,
  ]);

  useEffect(() => {
    if (identity.isPending || !effectiveDepartmentId) return;
    if (canManage) return;
    router.replace(dashboardHref(effectiveDepartmentId) as Route, {
      scroll: false,
    });
  }, [identity.isPending, effectiveDepartmentId, canManage, router]);

  const rulesEnabled = Boolean(
    effectiveDepartmentId &&
    canManage &&
    automationsReady &&
    hasAutomations &&
    !suspended,
  );
  const rulesRequest = useMemo(
    () => ({
      limit: DEPARTMENT_RULES_PAGE_SIZE,
      offset: 0,
      sortBy: "module" as const,
      sortOrder: "asc" as const,
    }),
    [],
  );
  const rulesQuery = useQuery(
    departmentRulesOptions(effectiveDepartmentId, rulesRequest, rulesEnabled),
  );
  const firstPage = useMemo<InfinitePage<ModuleAutomation> | null>(() => {
    if (!rulesQuery.data) return null;
    const p = rulesQuery.data.pagination;
    return {
      items: rulesQuery.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [rulesQuery.data]);
  const loadRulesPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<ModuleAutomation>> => {
      const page = await listDepartmentAutomations(effectiveDepartmentId, {
        limit: DEPARTMENT_RULES_PAGE_SIZE,
        offset,
        sortBy: "module",
        sortOrder: "asc",
        signal,
      });
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [effectiveDepartmentId],
  );
  const rulesQueryKey = useMemo(
    () =>
      departmentRulesOptions(effectiveDepartmentId, rulesRequest, false)
        .queryKey,
    [effectiveDepartmentId, rulesRequest],
  );
  const refreshRulesFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = client
      .getQueryCache()
      .find({ queryKey: rulesQueryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await rulesQuery.refetch();
    if (result.isError) throw result.error;
  }, [client, rulesQuery, rulesQueryKey]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(
        client,
        [openViewKeys.departmentRules(effectiveDepartmentId)],
        error,
      );
    },
    [client, effectiveDepartmentId],
  );
  const focusRule = useCallback((id: string) => {
    const row = [
      ...document.querySelectorAll<HTMLElement>("[data-rule-id]"),
    ].find((item) => item.dataset.ruleId === id);
    row?.focus();
  }, []);
  const handleFocusItem = useCallback(
    (id: string) => focusRule(id),
    [focusRule],
  );
  const list = useInfiniteList<ModuleAutomation>({
    resetKey: JSON.stringify({
      departmentId: effectiveDepartmentId,
      limit: DEPARTMENT_RULES_PAGE_SIZE,
    }),
    firstPage,
    firstPageError: rulesQuery.error,
    readAt: readStamp(rulesQuery),
    getId: (rule) => rule.id,
    loadPage: loadRulesPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More workflows could not be loaded.",
    onRefresh: refreshRulesFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: rulesEnabled,
    onFocusItem: handleFocusItem,
  });
  const notifyUpdateRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyUpdateRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" && event.entity === "automations")
        )
          void notifyUpdateRef.current({
            ownable: event.type === "invalidate",
          });
      },
      () => {
        if (!subscribing) void notifyUpdateRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const ids = list.items.map((rule) => rule.id);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    if (newId) focusRule(newId);
  }, [focusRule, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
  const rules = list.items;

  const moduleIds = useMemo(
    () => [...new Set(rules.map((rule) => rule.moduleId))],
    [rules],
  );

  const fieldQueries = useQueries({
    queries: moduleIds.map((modId) => ({
      ...allFieldsOptions(modId),
      enabled: Boolean(modId && canManage && hasAutomations),
    })),
  });
  const targetQueries = useQueries({
    queries: moduleIds.map((modId) => ({
      ...ruleTargetsOptions(
        modId,
        Boolean(modId && canManage && hasAutomations),
      ),
    })),
  });

  const fieldsByModule = useMemo(() => {
    const map: Record<string, readonly OpenViewDataSourceField[]> = {};
    moduleIds.forEach((modId, index) => {
      const data = fieldQueries[index]?.data;
      if (data) map[modId] = data;
    });
    return map;
  }, [moduleIds, fieldQueries]);

  const targetsByModule = useMemo(() => {
    const map: Record<string, AutomationTargets | undefined> = {};
    moduleIds.forEach((modId, index) => {
      const data = targetQueries[index]?.data;
      if (data) map[modId] = data;
    });
    return map;
  }, [moduleIds, targetQueries]);

  if (identity.isPending || !effectiveDepartmentId || !canManage) {
    return null;
  }

  if (
    (automationsReady && !hasAutomations) ||
    isEditionRefusal(rulesQuery.error)
  ) {
    return <EditionPreview feature="automations" />;
  }

  const reloadFirst = () => {
    if (list.accessLost) void rulesQuery.refetch();
    else void list.refresh();
  };
  const end = (
    <InfiniteListEnd
      hasMore={list.hasMore}
      loadingMore={list.loadingMore}
      error={list.error}
      loadedPages={list.loadedPages}
      itemCount={rules.length}
      stalled={list.stalled}
      hasUpdates={list.hasUpdates}
      sentinelRef={list.sentinelRef}
      loadMoreButtonRef={list.loadMoreButtonRef}
      containerRef={list.endContainerRef}
      statusRef={list.statusRef}
      endRef={list.endRef}
      retryTargetRef={list.retryTargetRef}
      onLoadMore={() => {
        endFocusRef.current = endFocus();
        void list.loadMore();
      }}
      onRetry={() => {
        endFocusRef.current = endFocus();
        void list.retry();
      }}
      onRefresh={reloadFirst}
    />
  );

  return (
    <DepartmentAutomationsBody
      departmentName={departmentName}
      departmentPending={
        departmentsQuery.isPending &&
        !departmentNames.has(effectiveDepartmentId)
      }
      modules={
        readable?.find((dept) => dept.id === effectiveDepartmentId)?.modules
      }
      rules={rules}
      fieldsByModule={fieldsByModule}
      targetsByModule={targetsByModule}
      approvals={
        <DepartmentAutomationApprovals
          departmentId={effectiveDepartmentId}
          enabled={Boolean(canManage && automationsReady && hasAutomations)}
        />
      }
      loading={rulesQuery.isPending || modulesQuery.isPending}
      error={list.accessLost ?? (rulesQuery.isError ? rulesQuery.error : null)}
      region={displayRegion}
      hasMore={list.hasMore}
      onRetry={() => void rulesQuery.refetch()}
      end={
        list.hasMore ||
        list.loadingMore ||
        Boolean(list.error) ||
        list.loadedPages > 1 ||
        list.stalled
          ? end
          : null
      }
      updates={
        list.hasUpdates ? (
          <InfiniteListUpdates onRefresh={() => void list.refresh()} />
        ) : null
      }
      scrollRef={setScrollElement}
    />
  );
}
