"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import { apiErrorReference } from "@/lib/api-errors";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldErrorText,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { assignableUsersOptions } from "../adapters/openview-queries";
import type { OpenViewDataSourceField } from "../adapters/views-api";
import {
  COMMON_FILTER_OPERATORS,
  operatorLabel,
  operatorsFor,
  type FilterDraft,
  type FilterLogic,
  type FilterOperator,
} from "../domain/chart-query";
import {
  NUMERIC_TYPES,
  openViewEffectiveFieldType,
} from "../domain/record-display";
import { selectOptions } from "../domain/record-form";
import { EMPTY_OPERATORS } from "../domain/server-view-draft";

type ChartFilterControlsProps = {
  moduleId: string;
  filterFields: OpenViewDataSourceField[];
  filters: FilterDraft[];
  filterLogic: FilterLogic;
  filterValidation: FilterDraft | undefined;
  queryLoading: boolean;
  setFilters: Dispatch<SetStateAction<FilterDraft[]>>;
  setFilterLogic: (logic: FilterLogic) => void;
  addFilter: () => void;
};

export function ChartFilterControls({
  moduleId,
  filterFields,
  filters,
  filterLogic,
  filterValidation,
  queryLoading,
  setFilters,
  setFilterLogic,
  addFilter,
}: ChartFilterControlsProps) {
  const [userSearch, setUserSearch] = useState("");
  const hasUserFilter = filters.some((filter) => {
    const field = filterFields.find(
      (candidate) => candidate.id === filter.fieldId,
    );
    return (
      field !== undefined &&
      openViewEffectiveFieldType(field) === "user" &&
      !EMPTY_OPERATORS.has(filter.operator)
    );
  });
  const assignableUsers = useQuery(
    assignableUsersOptions(moduleId, userSearch, hasUserFilter),
  );
  const eligiblePeople =
    assignableUsers.isSuccess && !assignableUsers.isFetching
      ? assignableUsers.data.items
      : [];
  return (
    <fieldset className="flex min-w-0 flex-col gap-4">
      <legend className="sr-only">Filters</legend>
      <p className="text-muted-foreground text-sm">
        Combine up to 10 field filters before aggregation. The separate date
        window is also applied to the matching records.
      </p>
      {hasUserFilter ? (
        <div className="grid max-w-xl gap-2">
          <Field>
            <FieldLabel htmlFor="chart-eligible-user-search">
              Search eligible people
            </FieldLabel>
            <Input
              id="chart-eligible-user-search"
              type="search"
              maxLength={100}
              value={userSearch}
              onChange={(event) => setUserSearch(event.target.value)}
            />
            <FieldDescription>
              Only people who can read this data source can be selected.
            </FieldDescription>
          </Field>
          {assignableUsers.isFetching ? (
            <p role="status" className="text-muted-foreground text-sm">
              Loading eligible people…
            </p>
          ) : null}
          {assignableUsers.isError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-destructive text-sm">
                Eligible people could not be loaded.
                <ErrorReference id={apiErrorReference(assignableUsers.error)} />
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void assignableUsers.refetch()}
                aria-label="Try again: people"
              >
                Try again
              </Button>
            </div>
          ) : null}
          {!assignableUsers.isFetching &&
          !assignableUsers.isError &&
          assignableUsers.data?.pagination.hasMore ? (
            <p className="text-muted-foreground text-sm">
              Showing the first 100 eligible people. Search to narrow the list.
            </p>
          ) : null}
          {!assignableUsers.isFetching &&
          !assignableUsers.isError &&
          assignableUsers.data?.items.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No eligible people match this search.
            </p>
          ) : null}
        </div>
      ) : null}
      <Field className="w-full max-w-56">
        <FieldLabel htmlFor="chart-filter-logic">Chart filter logic</FieldLabel>
        <NativeSelect
          id="chart-filter-logic"
          className="w-full"
          value={filterLogic}
          disabled={queryLoading}
          onChange={(event) =>
            setFilterLogic(event.target.value as FilterLogic)
          }
        >
          <option value="and">Match all filters (AND)</option>
          <option value="or">Match any filter (OR)</option>
        </NativeSelect>
      </Field>
      {filters.map((filter, index) => {
        const field = filterFields.find(
          (candidate) => candidate.id === filter.fieldId,
        );
        // DR-9.3: a stored empty or not_empty stays in the menu.
        const fieldOperators = field
          ? operatorsFor(field, filter.operator)
          : COMMON_FILTER_OPERATORS;
        const type = field && openViewEffectiveFieldType(field);
        const selectChoices = field ? selectOptions(field) : [];
        const selectedUser = eligiblePeople.some(
          (person) => person.id === filter.value,
        );
        const selectedChoice = selectChoices.some(
          (choice) => choice.id === filter.value,
        );
        if (
          filter.operator === "relative_date" ||
          filter.operator === "between"
        ) {
          return (
            <div
              key={filter.id}
              className="bg-muted shadow-well rounded-concentric flex flex-wrap items-center justify-between gap-3 border p-3 [--r-inset:16px] [--r-parent:var(--radius-container)]"
            >
              <p className="text-sm">
                {field?.name ?? "Selected field"}: {filter.value}
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={queryLoading}
                onClick={() =>
                  setFilters((current) =>
                    current.filter((item) => item.id !== filter.id),
                  )
                }
              >
                Remove filter {index + 1}
              </Button>
            </div>
          );
        }
        return (
          <div
            key={filter.id}
            className="bg-muted shadow-well rounded-concentric grid gap-3 border p-3 [--r-inset:16px] [--r-parent:var(--radius-container)] sm:grid-cols-2 lg:grid-cols-4"
          >
            <Field>
              <FieldLabel htmlFor={`chart-filter-${filter.id}-field`}>
                Filter {index + 1} field
              </FieldLabel>
              <NativeSelect
                id={`chart-filter-${filter.id}-field`}
                className="w-full"
                value={filter.fieldId}
                disabled={queryLoading || !filterFields.length}
                onChange={(event) => {
                  const fieldId = event.target.value;
                  setFilters((current) =>
                    current.map((item) =>
                      item.id === filter.id
                        ? {
                            ...item,
                            fieldId,
                            operator: "eq",
                            value: "",
                          }
                        : item,
                    ),
                  );
                }}
              >
                {filterFields.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`chart-filter-${filter.id}-operator`}>
                Filter {index + 1} operator
              </FieldLabel>
              <NativeSelect
                id={`chart-filter-${filter.id}-operator`}
                className="w-full"
                value={filter.operator}
                disabled={queryLoading}
                onChange={(event) => {
                  const operator = event.target.value;
                  setFilters((current) =>
                    current.map((item) =>
                      item.id === filter.id
                        ? {
                            ...item,
                            operator: operator as FilterOperator,
                            value: "",
                          }
                        : item,
                    ),
                  );
                }}
              >
                {fieldOperators.map((operator) => (
                  <option key={operator} value={operator}>
                    {operatorLabel(operator, type)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {!EMPTY_OPERATORS.has(filter.operator) ? (
              <Field>
                <FieldLabel htmlFor={`chart-filter-${filter.id}-value`}>
                  Filter {index + 1} value
                </FieldLabel>
                {type === "select" ? (
                  <NativeSelect
                    id={`chart-filter-${filter.id}-value`}
                    className="w-full"
                    value={filter.value}
                    disabled={queryLoading}
                    onChange={(event) => {
                      const value = event.target.value;
                      setFilters((current) =>
                        current.map((item) =>
                          item.id === filter.id ? { ...item, value } : item,
                        ),
                      );
                    }}
                  >
                    <option value="">Select a value</option>
                    {filter.value && !selectedChoice ? (
                      <option value={filter.value} disabled>
                        Unavailable option
                      </option>
                    ) : null}
                    {selectChoices.map((choice) => (
                      <option key={choice.id} value={choice.id}>
                        {choice.label}
                      </option>
                    ))}
                  </NativeSelect>
                ) : type === "user" ? (
                  <NativeSelect
                    id={`chart-filter-${filter.id}-value`}
                    className="w-full"
                    value={filter.value}
                    disabled={
                      queryLoading ||
                      assignableUsers.isFetching ||
                      assignableUsers.isError
                    }
                    onChange={(event) => {
                      const value = event.target.value;
                      setFilters((current) =>
                        current.map((item) =>
                          item.id === filter.id ? { ...item, value } : item,
                        ),
                      );
                    }}
                  >
                    <option value="">Choose an eligible person</option>
                    {filter.value &&
                    assignableUsers.isSuccess &&
                    !assignableUsers.isFetching &&
                    !selectedUser ? (
                      <option value={filter.value} disabled>
                        Selected person is not in the current results
                      </option>
                    ) : null}
                    {eligiblePeople.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.displayName?.trim() || person.username}
                      </option>
                    ))}
                  </NativeSelect>
                ) : type === "boolean" ? (
                  <NativeSelect
                    id={`chart-filter-${filter.id}-value`}
                    className="w-full"
                    value={filter.value}
                    disabled={queryLoading}
                    onChange={(event) => {
                      const value = event.target.value;
                      setFilters((current) =>
                        current.map((item) =>
                          item.id === filter.id ? { ...item, value } : item,
                        ),
                      );
                    }}
                  >
                    <option value="" disabled>
                      Select a value
                    </option>
                    <option value="true">True</option>
                    <option value="false">False</option>
                  </NativeSelect>
                ) : (
                  <Input
                    id={`chart-filter-${filter.id}-value`}
                    type={
                      type === "decimal"
                        ? "text"
                        : type && NUMERIC_TYPES.has(type)
                          ? "number"
                          : type === "date"
                            ? "date"
                            : type === "datetime"
                              ? "datetime-local"
                              : "text"
                    }
                    step={
                      type === "int" ? 1 : type === "number" ? "any" : undefined
                    }
                    inputMode={type === "decimal" ? "decimal" : undefined}
                    maxLength={type === "decimal" ? 58 : undefined}
                    value={filter.value}
                    disabled={queryLoading}
                    onChange={(event) =>
                      setFilters((current) =>
                        current.map((item) =>
                          item.id === filter.id
                            ? { ...item, value: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                )}
              </Field>
            ) : (
              <p className="text-muted-foreground self-center text-sm">
                This operator does not need a value.
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              className="self-end"
              disabled={queryLoading}
              onClick={() =>
                setFilters((current) =>
                  current.filter((item) => item.id !== filter.id),
                )
              }
            >
              Remove filter {index + 1}
            </Button>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={
            filters.length >= 10 || !filterFields.length || queryLoading
          }
          onClick={addFilter}
        >
          Add filter
        </Button>
      </div>
      {filterValidation ? (
        <FieldErrorText>
          Complete each filter with a value allowed by its field type.
        </FieldErrorText>
      ) : null}
    </fieldset>
  );
}
