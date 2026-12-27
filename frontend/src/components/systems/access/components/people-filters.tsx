"use client";

import { useCallback, useState } from "react";

import { Button } from "@/components/ui/button";
import { FieldErrorText } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useLoadNearEnd } from "@/components/ui/use-load-near-end";

import {
  ChoiceFilterList,
  SearchableFilterList,
  type ChoiceFilterOption,
} from "../../shared/components/filter-bar";
import {
  catalogDepartments,
  catalogGroups,
  type AccessCatalogSearch,
} from "../hooks/use-access-catalog";
import { membershipRoleLabels } from "@/lib/auth-api";
import {
  defaultDirectoryFilters,
  inactiveDaysError,
  parseInactiveDays,
  quickStatusFilters,
  rareStatusFilters,
  type DirectoryFilters,
  type DirectoryStatusFilter,
} from "../helpers/people";
import type { AccessUserRole } from "../state/api-contracts";

type Change = (patch: Partial<DirectoryFilters>) => void;

/** The Status choices: the five common statuses with their totals, then the rare ones. */
export function StatusFilterBody({
  status,
  totals,
  onChange,
}: {
  status: DirectoryStatusFilter;
  /** Each status's total as list text (U2), for example "10,000+". */
  totals: Partial<Record<DirectoryStatusFilter, string>>;
  onChange: Change;
}) {
  return (
    <ChoiceFilterList
      idPrefix="people-status"
      mode="single"
      availableHeight
      ariaLabel="Status"
      selectedIds={[status]}
      options={[
        ...quickStatusFilters.map((filter) => ({
          id: filter.status,
          label: filter.label,
          count: totals[filter.status],
          group: "common" as const,
        })),
        ...rareStatusFilters.map((filter) => ({
          id: filter.status,
          label: filter.label,
          group: "rare" as const,
        })),
      ]}
      onSelect={(optionId) => {
        const next = [...quickStatusFilters, ...rareStatusFilters].find(
          (filter) => filter.status === optionId,
        );
        if (next) onChange({ status: next.status });
      }}
    />
  );
}

const roleFilterOptions: readonly {
  id: "all" | AccessUserRole;
  label: string;
}[] = [
  { id: "all", label: "Any role" },
  { id: "admin", label: membershipRoleLabels.admin },
  { id: "member", label: membershipRoleLabels.member },
  { id: "guest", label: membershipRoleLabels.guest },
];

/** Role: any, administrator, member, or guest. */
export function RoleFilterBody({
  role,
  onChange,
}: {
  role: DirectoryFilters["role"];
  onChange: Change;
}) {
  return (
    <ChoiceFilterList
      idPrefix="people-role"
      mode="single"
      availableHeight
      ariaLabel="Role"
      selectedIds={[role]}
      options={roleFilterOptions}
      onSelect={(optionId) => {
        const next = roleFilterOptions.find((option) => option.id === optionId);
        if (next) onChange({ role: next.id });
      }}
    />
  );
}

const twoStepOptions: readonly {
  id: NonNullable<DirectoryFilters["mfa"]>;
  label: string;
}[] = [
  { id: "all", label: "Any" },
  { id: "without", label: "Off (administrators)" },
  { id: "unknown", label: "Unknown (administrators)" },
];

/** Two-step: any, off or unknown for administrators. */
export function TwoStepFilterBody({
  mfa,
  onChange,
}: {
  mfa: NonNullable<DirectoryFilters["mfa"]>;
  onChange: Change;
}) {
  return (
    <ChoiceFilterList
      idPrefix="people-mfa"
      mode="single"
      availableHeight
      ariaLabel="Administrator two-step verification"
      selectedIds={[mfa]}
      options={twoStepOptions}
      onSelect={(optionId) => {
        const next = twoStepOptions.find((option) => option.id === optionId);
        if (next) onChange({ mfa: next.id });
      }}
    />
  );
}

/** The inactivity period of the Activity filter, applied once it is valid. */
function InactiveDaysInput({
  days,
  errorId,
  onApply,
  onError,
}: {
  days: number;
  errorId: string;
  onApply: (days: number) => void;
  onError: (error: string | null) => void;
}) {
  const [draft, setDraft] = useState(String(days));
  const [invalid, setInvalid] = useState(false);
  return (
    <Input
      aria-label="Inactive for (days)"
      inputMode="numeric"
      value={draft}
      aria-invalid={invalid}
      aria-describedby={invalid ? errorId : undefined}
      className="w-16 shrink-0 tabular-nums"
      onChange={(event) => {
        const value = event.target.value;
        setDraft(value);
        const problem = inactiveDaysError(value);
        setInvalid(Boolean(problem));
        onError(problem);
        const parsed = parseInactiveDays(value);
        if (!problem && parsed !== null) onApply(parsed);
      }}
    />
  );
}

const activityOptions: readonly {
  id: NonNullable<DirectoryFilters["history"]>;
  label: string;
}[] = [
  { id: "all", label: "Any" },
  { id: "no-recorded-sign-in", label: "No recorded sign-in" },
  { id: "inactive", label: "Inactive for" },
];

/** Activity: any, no recorded sign-in, or inactive for n days. */
export function ActivityFilterBody({
  filters,
  onChange,
}: {
  filters: DirectoryFilters;
  onChange: Change;
}) {
  const [error, setError] = useState<string | null>(null);
  const history = filters.history ?? "all";
  return (
    <div className="flex flex-col gap-2">
      <ChoiceFilterList
        idPrefix="people-history"
        mode="single"
        availableHeight
        ariaLabel="Activity"
        selectedIds={[history]}
        options={activityOptions}
        onSelect={(optionId) => {
          const next = activityOptions.find((option) => option.id === optionId);
          if (!next) return;
          setError(null);
          onChange({ history: next.id });
        }}
      />
      {history === "inactive" ? (
        <>
          <div className="flex items-center gap-2 px-2">
            <InactiveDaysInput
              days={
                filters.inactiveDays ?? defaultDirectoryFilters.inactiveDays!
              }
              errorId="people-inactive-days-error"
              onApply={(inactiveDays) => onChange({ inactiveDays })}
              onError={setError}
            />
            <span aria-hidden="true" className="text-muted-foreground text-sm">
              days
            </span>
          </div>
          {error ? (
            <div className="px-2">
              <FieldErrorText id="people-inactive-days-error">
                {error}
              </FieldErrorText>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Fixed options first, kept only while they match the typed search. */
function withFixed(
  fixed: readonly ChoiceFilterOption[],
  search: string,
  rest: readonly ChoiceFilterOption[],
): ChoiceFilterOption[] {
  const needle = search.trim().toLowerCase();
  return [
    ...fixed.filter(
      (option) => !needle || option.label.toLowerCase().includes(needle),
    ),
    ...rest,
  ];
}

const anyGroup = { id: "all", label: "Any group" };
const noGroup = { id: "none", label: "In no group" };
const anyDepartment = { id: "all", label: "Any department" };

/** Connects a portal filter list's footer button to its options scroll box. */
export function FilterScrollLoadMore({
  loading,
  loadingMore,
  error,
  hasMore,
  contentKey,
  onLoadMore,
  disabled = false,
}: {
  loading: boolean;
  loadingMore: boolean;
  error: string;
  hasMore: boolean;
  contentKey: number;
  onLoadMore: () => void;
  disabled?: boolean;
}) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const setFooterRef = useCallback((node: HTMLElement | null) => {
    setScroller(
      node?.closest<HTMLElement>('[data-filter-group="options"]') ?? null,
    );
  }, []);
  const canAutoLoad =
    Boolean(scroller) &&
    hasMore &&
    !loading &&
    !loadingMore &&
    !error &&
    !disabled;
  const { sentinelRef, loadMoreButtonRef } = useLoadNearEnd({
    root: scroller,
    enabled: canAutoLoad,
    onLoad: onLoadMore,
    rootMargin: "120px 0px",
    contentKey,
  });
  if (!hasMore || error) return null;
  return (
    <div ref={setFooterRef} className="px-2 py-1">
      {canAutoLoad ? (
        <div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
      ) : null}
      <Button
        ref={loadMoreButtonRef}
        type="button"
        variant="outline"
        disabled={disabled || loading || loadingMore}
        onClick={onLoadMore}
      >
        {loadingMore ? "Loading more…" : "Load more"}
      </Button>
    </div>
  );
}

/** Group search inside its chip. */
export function GroupFilterBody({
  groupId,
  groups,
  onChange,
}: {
  groupId: string;
  groups: AccessCatalogSearch;
  onChange: Change;
}) {
  const groupOptions = catalogGroups(groups.combined).map((group) => ({
    id: group.id,
    label: group.name,
    description: `${group.member_ids.length} ${group.member_ids.length === 1 ? "member" : "members"}`,
  }));
  return (
    <SearchableFilterList
      idPrefix="people-group"
      searchLabel="Search groups"
      searchValue={groups.search}
      onSearchChange={groups.onSearchChange}
      searchPlaceholder="Search groups"
      options={withFixed([anyGroup, noGroup], groups.search, groupOptions)}
      selectedIds={[groupId]}
      mode="single"
      loading={groups.loading}
      loadingText="Loading options…"
      errorText={groups.error || undefined}
      errorReference={groups.reference}
      onRetry={() => void groups.retry()}
      retryLabel="Try again"
      emptyText="No groups match."
      onSelect={(optionId) => onChange({ groupId: optionId })}
      footer={
        <FilterScrollLoadMore
          loading={groups.loading}
          loadingMore={groups.loadingMore}
          error={groups.error}
          hasMore={groups.hasMore}
          contentKey={groups.combined.length}
          onLoadMore={() => void groups.loadMore()}
        />
      }
    />
  );
}

/** Department search inside its chip. */
export function DepartmentFilterBody({
  departmentId,
  departments,
  onChange,
}: {
  departmentId: string;
  departments: AccessCatalogSearch;
  onChange: Change;
}) {
  const departmentOptions = catalogDepartments(departments.combined).map(
    (department) => ({
      id: department.id,
      label: department.department_name,
    }),
  );
  return (
    <SearchableFilterList
      idPrefix="people-department"
      searchLabel="Search departments"
      searchValue={departments.search}
      onSearchChange={departments.onSearchChange}
      searchPlaceholder="Search departments"
      options={withFixed(
        [anyDepartment],
        departments.search,
        departmentOptions,
      )}
      selectedIds={[departmentId]}
      mode="single"
      loading={departments.loading}
      loadingText="Loading options…"
      errorText={departments.error || undefined}
      errorReference={departments.reference}
      onRetry={() => void departments.retry()}
      retryLabel="Try again"
      emptyText="No departments match."
      onSelect={(optionId) => onChange({ departmentId: optionId })}
      footer={
        <FilterScrollLoadMore
          loading={departments.loading}
          loadingMore={departments.loadingMore}
          error={departments.error}
          hasMore={departments.hasMore}
          contentKey={departments.combined.length}
          onLoadMore={() => void departments.loadMore()}
        />
      }
    />
  );
}
