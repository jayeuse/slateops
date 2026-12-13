"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ArrowRight, Plus, Zap } from "lucide-react";

import { departmentNavigationOptions } from "@/components/department-navigation";
import {
  dashboardHref,
  departmentNavigation,
} from "@/components/department-navigation-model";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { useDisplayRegion } from "@/components/use-display-region";
import { apiErrorReference, isEditionRefusal } from "@/lib/api-errors";
import type { WorkspaceRegion } from "@/lib/date-time";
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
  extendsRead,
  readStamp,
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
import { SentencePartsText } from "./guard-message-preview";
import { RuleRowStatusBadges } from "./module-rules-section";

const DEPARTMENT_RULES_PAGE_SIZE = 100;
const SKELETON_GROUPS = ["a", "b"] as const;

function moduleAutomationsHref(moduleId: string): string {
  return serializeOpenViewUrl({
    section: "views",
    module: moduleId,
    tab: "automations",
  });
}

function DepartmentRulesSkeleton() {
  return (
    <div aria-hidden="true" className="flex min-w-0 flex-col gap-5">
      {SKELETON_GROUPS.map((group) => (
        <div key={group} className="flex flex-col gap-2">
          <Skeleton className="h-5 w-32" />
          <Card className="w-full min-w-0 self-auto overflow-hidden">
            <ul className="divide-border flex min-w-0 flex-col divide-y">
              <li className="flex flex-col gap-2 px-4 py-3">
                <Skeleton className="h-4 w-48 max-w-full" />
                <Skeleton className="h-3.5 w-72 max-w-full" />
              </li>
              <li className="flex flex-col gap-2 px-4 py-3">
                <Skeleton className="h-4 w-40 max-w-full" />
                <Skeleton className="h-3.5 w-64 max-w-full" />
              </li>
            </ul>
          </Card>
        </div>
      ))}
    </div>
  );
}

export type DepartmentAutomationsBodyProps = {
  departmentName: string;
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
  hasMore?: boolean;
  loadingMore?: boolean;
  onRetry: () => void;
  onLoadMore?: () => void;
};

/** Presentational OpenView department Automations index grouped by module (D3, AC-E12). */
export function DepartmentAutomationsBody({
  departmentName,
  modules = [],
  rules,
  fieldsByModule = {},
  targetsByModule = {},
  approvals,
  loading,
  error,
  region,
  hasMore = false,
  loadingMore = false,
  onRetry,
  onLoadMore,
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
  const description = loading
    ? undefined
    : error
      ? undefined
      : rules.length === 0
        ? "No workflows yet"
        : `${rules.length} ${rules.length === 1 ? "workflow" : "workflows"} across ${ruledModules} ${ruledModules === 1 ? "module" : "modules"}`;

  return (
    <div className="openview-ui slim-ui flex min-h-0 min-w-0 flex-col xl:flex-1">
      <div className="shrink-0">
        <PageHeader
          title={`${departmentName} automations`}
          description={description}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2">
        <LoadingRegion
          loading={loading}
          label="Loading department automations…"
          skeleton={<DepartmentRulesSkeleton />}
        >
          <div className="flex min-w-0 flex-col gap-6 pb-4">
            {approvals}
            {error ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={apiErrorReference(error)}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <span>Department automations could not load.</span>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                  onClick={onRetry}
                >
                  Try again
                </Button>
              </Alert>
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
                        <Button
                          asChild
                          variant="outline"
                          className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                        >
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
                                <li key={rule.id} className="min-w-0">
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

                {hasMore && onLoadMore ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 self-start xl:min-h-9"
                    pending={loadingMore}
                    pendingLabel="Loading more…"
                    onClick={onLoadMore}
                  >
                    Load more workflows
                  </Button>
                ) : null}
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

  const rulesQuery = useQuery(
    departmentRulesOptions(
      effectiveDepartmentId,
      {
        limit: DEPARTMENT_RULES_PAGE_SIZE,
        offset: 0,
        sortBy: "module",
        sortOrder: "asc",
      },
      Boolean(
        effectiveDepartmentId &&
        canManage &&
        automationsReady &&
        hasAutomations,
      ),
    ),
  );

  const [extension, setExtension] = useState<{
    departmentId: string;
    readAt: number;
    items: ModuleAutomation[];
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreLock = useRef(false);

  const firstItems = useMemo(
    () => rulesQuery.data?.items ?? [],
    [rulesQuery.data],
  );
  const activeExtension =
    extension &&
    extension.departmentId === effectiveDepartmentId &&
    extendsRead(extension.readAt, rulesQuery)
      ? extension
      : null;

  const rules = useMemo(() => {
    if (!activeExtension) return firstItems;
    const seen = new Set(firstItems.map((item) => item.id));
    return [
      ...firstItems,
      ...activeExtension.items.filter((item) => !seen.has(item.id)),
    ];
  }, [firstItems, activeExtension]);

  const hasMore = activeExtension
    ? activeExtension.hasMore
    : (rulesQuery.data?.pagination.hasMore ?? false);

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

  const handleLoadMore = async () => {
    if (loadMoreLock.current || loadingMore || !hasMore) return;
    const readAt = readStamp(rulesQuery);
    if (!readAt) return;
    loadMoreLock.current = true;
    setLoadingMore(true);
    try {
      const next = await listDepartmentAutomations(effectiveDepartmentId, {
        limit: DEPARTMENT_RULES_PAGE_SIZE,
        offset: rules.length,
        sortBy: "module",
        sortOrder: "asc",
      });
      setExtension((prev) => {
        const prevItems =
          prev &&
          prev.departmentId === effectiveDepartmentId &&
          prev.readAt === readAt
            ? prev.items
            : [];
        return {
          departmentId: effectiveDepartmentId,
          readAt,
          items: [...prevItems, ...next.items],
          hasMore: next.pagination.hasMore,
        };
      });
    } finally {
      loadMoreLock.current = false;
      setLoadingMore(false);
    }
  };

  return (
    <DepartmentAutomationsBody
      departmentName={departmentName}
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
      error={rulesQuery.isError ? rulesQuery.error : null}
      region={displayRegion}
      hasMore={hasMore}
      loadingMore={loadingMore}
      onRetry={() => void rulesQuery.refetch()}
      onLoadMore={() => void handleLoadMore()}
    />
  );
}
