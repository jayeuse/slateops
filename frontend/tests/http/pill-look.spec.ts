import { expect, test, type Locator, type Page } from "./helpers/test";
import { calendarHref, installCalendarApi } from "./helpers/board-calendar-api";
import {
  defaultStages,
  installKanbanApi,
  kanbanHref,
  stageIds,
  wireCard,
} from "./helpers/board-kanban-api";
import { installProfileApi } from "./helpers/profile-api";

// One selection pill (Human Owner, 2026-11-14). Every rail of choices (tabs,
// link tabs, segmented filters, the phone stage switcher and Color mode) has
// the tab look: a sunken rail with an inset --rule hairline and a 4px pad,
// a raised pill with --lift and an inset --rule hairline, concentric with
// the rail (the rail's radius less its 4px pad, never under --radius-min), the chosen label in --action-text at weight 600, and one height.

/** Box shadows without Tailwind's empty ring layers. */
const visibleShadow = (shadow: string) =>
  shadow
    .split(/,(?![^(]*\))/)
    .map((layer) => layer.trim())
    .filter((layer) => !layer.startsWith("rgba(0, 0, 0, 0)"))
    .join(", ");

const railLook = (rail: Locator) =>
  rail.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      fill: style.backgroundColor,
      edge: style.boxShadow,
      corner: style.borderRadius,
      pad: style.padding,
    };
  });

// Found and read in one step: the still pill gives way to the sliding one
// when Motion loads, and a pill that has left the page has no style.
const pillLook = (option: Locator, pill = "[data-pill]") =>
  option.evaluate((node, selector) => {
    const found = node.querySelector(selector);
    if (!found) throw new Error(`No ${selector} in this rail`);
    const style = getComputedStyle(found);
    return {
      fill: style.backgroundColor,
      edge: style.boxShadow,
      corner: style.borderRadius,
    };
  }, pill);

const chosenLook = (option: Locator) =>
  option.evaluate((node) => {
    const style = getComputedStyle(node);
    return { ink: style.color, weight: style.fontWeight };
  });

/** The tab look from the tokens (DESIGN.md, Selection rails and pills). */
const spec = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("div");
    document.body.append(probe);
    const read = (css: Partial<CSSStyleDeclaration>) => {
      Object.assign(probe.style, css);
      const style = getComputedStyle(probe);
      const result = {
        fill: style.backgroundColor,
        edge: style.boxShadow,
        corner: style.borderRadius,
        pad: style.padding,
        ink: style.color,
      };
      probe.removeAttribute("style");
      return result;
    };
    const rail = read({
      backgroundColor: "var(--surface-sunken)",
      boxShadow: "inset 0 0 0 1px var(--rule)",
      borderRadius: "var(--radius)",
      padding: "4px",
    });
    const pill = read({
      backgroundColor: "var(--surface-raised)",
      boxShadow: "var(--lift), inset 0 0 0 1px var(--rule)",
      borderRadius: "max(var(--radius-min), calc(var(--radius) - 4px))",
    });
    const ink = read({ color: "var(--action-text)" }).ink;
    probe.remove();
    return {
      rail: {
        fill: rail.fill,
        edge: rail.edge,
        corner: rail.corner,
        pad: rail.pad,
      },
      pill: {
        fill: pill.fill,
        edge: pill.edge,
        corner: pill.corner,
      },
      chosen: { ink, weight: "600" },
    };
  });

async function expectTabLook(page: Page, rail: Locator, chosen: Locator) {
  const wanted = await spec(page);
  const want = {
    ...wanted,
    pill: { ...wanted.pill, edge: visibleShadow(wanted.pill.edge) },
  };
  const got = { rail: await railLook(rail), pill: await pillLook(chosen) };
  expect({
    rail: { ...got.rail, edge: visibleShadow(got.rail.edge) },
    pill: { ...got.pill, edge: visibleShadow(got.pill.edge) },
    chosen: await chosenLook(chosen),
  }).toEqual(want);
}

test("a segmented control and the tabs on its page share one look and height, in every look", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  const filter = page.getByRole("group", {
    name: "Calendar view",
    exact: true,
  });
  const filterPill = filter.locator('[data-slot="segmented-pill"]');
  const tabs = page.locator('[data-slot="tabs-list"]').first();
  await expect(filterPill).toHaveCount(1);
  await expect(tabs).toBeVisible();

  await expectTabLook(page, filter, filter.locator('[aria-pressed="true"]'));
  const height = (rail: Locator) =>
    rail.evaluate((node) => Math.round(node.getBoundingClientRect().height));
  expect(await height(filter)).toBe(36);
  expect(await height(tabs)).toBe(36);

  // Each look restyles the filter as it restyles its tabs.
  for (const look of ["whiteboard", "stockroom"]) {
    await page.evaluate((name) => {
      document.documentElement.dataset.theme = name;
    }, look);
    expect(await railLook(filter), `${look} rail`).toEqual(
      await railLook(tabs),
    );
    expect(await pillLook(filter), `${look} pill`).toEqual(
      await pillLook(tabs, '[data-slot="tabs-indicator"]'),
    );
  }
});

test("Color mode in Preferences has the tab look and height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await page.goto("/preferences");
  const mode = page.getByRole("radiogroup", { name: "Color mode" });
  await expect(mode).toBeVisible();
  const chosen = mode.locator('[role="radio"][aria-checked="true"]');
  await expectTabLook(page, mode, chosen);
  expect(
    await mode.evaluate((node) =>
      Math.round(node.getBoundingClientRect().height),
    ),
  ).toBe(36);
});

test("the phone stage switcher on a Kanban board has the tab look, keeps counts, and marks an over-limit stage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const stages = defaultStages();
  stages[0] = { ...stages[0]!, wip_limit: 1 };
  await installKanbanApi(page, {
    level: "write",
    stages,
    cards: [
      wireCard("First card", stageIds.todo, 1024),
      wireCard("Second card", stageIds.todo, 2048),
    ],
  });
  await page.goto(kanbanHref());
  const switcher = page.getByRole("navigation", { name: "Stages" });
  const current = switcher.locator('[aria-current="true"]');
  await expect(current).toBeVisible();
  await expectTabLook(page, switcher, current);
  await expect(current).toHaveAccessibleName(
    "To do, 2 cards, over its limit of 1",
  );
  await expect(current).toContainText("2 / 1");
  await expect(current.locator(".text-warn-text")).toHaveText("2 / 1");
});
