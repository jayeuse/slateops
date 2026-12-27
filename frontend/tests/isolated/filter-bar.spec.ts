import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  ChoiceFilterList,
  DateRangeFilterBody,
  FilterBar,
  FilterChip,
  partitionPinnedFilterKeys,
} from "../../src/components/systems/shared/components/filter-bar";

test("hides search and + Filter when no search or overflow items are given and shows both chips", () => {
  const html = renderToStaticMarkup(
    createElement(
      FilterBar,
      { label: "Request filters" },
      createElement(FilterChip, {
        label: "Status",
        summary: "Any",
        active: false,
        open: false,
        onOpenChange: () => undefined,
      }),
      createElement(FilterChip, {
        label: "Speed",
        summary: "Slow",
        active: true,
        open: false,
        onOpenChange: () => undefined,
        onRemove: () => undefined,
      }),
    ),
  );

  expect(html).not.toContain('type="search"');
  expect(html).not.toContain(">Filter<");
  expect(html).not.toContain("Sort:");
  expect(html).toContain('aria-label="Status: any"');
  expect(html).toContain('aria-label="Speed: Slow"');
  expect(html).toContain('aria-label="Remove filter: Speed"');
  expect(html).not.toContain('aria-label="Remove filter: Status"');
});

test("renders counts in ChoiceFilterList and a divider between common and rare options", () => {
  const html = renderToStaticMarkup(
    createElement(ChoiceFilterList, {
      idPrefix: "status",
      mode: "single",
      selectedIds: ["active"],
      options: [
        { id: "active", label: "Active", count: 12, group: "common" },
        { id: "deleted", label: "Deleted", group: "rare" },
      ],
    }),
  );

  expect(html).toContain('role="radiogroup"');
  expect(html).toContain('role="separator"');
  expect(html).toContain("12");
  expect(html).toContain('aria-checked="true"');
});

test("renders quick date presets alongside From and To inputs", () => {
  const html = renderToStaticMarkup(
    createElement(DateRangeFilterBody, {
      idPrefix: "due",
      presets: [
        {
          id: "today",
          label: "Today",
          active: false,
          onSelect: () => undefined,
        },
        {
          id: "this_week",
          label: "This week",
          active: true,
          onSelect: () => undefined,
        },
      ],
      from: "2026-12-01",
      to: "2026-12-31",
      onChange: () => undefined,
    }),
  );

  expect(html).toContain("Today");
  expect(html).toContain("This week");
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain("From");
  expect(html).toContain("To");
  expect(html).toContain('value="2026-12-01"');
  expect(html).toContain('value="2026-12-31"');
});

// On a narrow screen the row keeps the active filters, the open one and the
// first one that is not active; "+ Filter" offers the rest.
for (const { state, wide, active, open, visible, overflow } of [
  {
    state: "no filter",
    wide: false,
    active: [],
    open: null,
    visible: ["status"],
    overflow: ["role", "group"],
  },
  {
    state: "an active filter",
    wide: false,
    active: ["role"],
    open: null,
    visible: ["status", "role"],
    overflow: ["group"],
  },
  {
    state: "an open filter that is not active",
    wide: false,
    active: [],
    open: "group",
    visible: ["status", "group"],
    overflow: ["role"],
  },
  {
    state: "all filters active",
    wide: false,
    active: ["status", "role", "group"],
    open: null,
    visible: ["status", "role", "group"],
    overflow: [],
  },
  {
    state: "a wide screen",
    wide: true,
    active: [],
    open: null,
    visible: ["status", "role", "group"],
    overflow: [],
  },
])
  test(`the pinned filters split between the row and the menu: ${state}`, () => {
    expect(
      partitionPinnedFilterKeys(["status", "role", "group"], {
        wide,
        isActive: (key) => (active as string[]).includes(key),
        openFilter: open,
      }),
    ).toEqual({ visible, overflow });
  });
