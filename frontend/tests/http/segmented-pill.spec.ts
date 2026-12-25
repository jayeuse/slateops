import { expect, test, type Locator, type Page } from "./helpers/test";
import { calendarHref, installCalendarApi } from "./helpers/board-calendar-api";
import {
  defaultStages,
  installKanbanApi,
  kanbanHref,
  stageIds,
  wireCard,
} from "./helpers/board-kanban-api";
import { installListApi, listIds } from "./helpers/openview-list-api";
import { installSheetsApi } from "./helpers/openview-sheets-api";
import { installProfileApi } from "./helpers/profile-api";

// A segmented filter or link tab rail has one raised pill that moves to the
// chosen option (Human Owner, 2026-11-13: rules 9 and 20, ease-in-out for
// moves and one shared element). Under Reduce motion it jumps; the choice
// still reads.

/**
 * Presses the first idle option and samples the pill's left edge and count on
 * each frame. Returns where it started, where the option is, every frame, and
 * every pill count observed while moving.
 */
const choose = (
  group: Locator,
  pillSelector = '[data-slot="segmented-pill"]',
  idleSelector = '[aria-pressed="false"]',
) =>
  group.evaluate(
    async (root, { pillSelector: ps, idleSelector: is }) => {
      const pills = () => [...root.querySelectorAll<HTMLElement>(ps)];
      const target = root.querySelector<HTMLElement>(is)!;
      const from = pills()[0]!.getBoundingClientRect().left;
      const to = target.getBoundingClientRect().left;
      target.click();
      const frames: number[] = [];
      const counts: number[] = [];
      for (let frame = 0; frame < 40; frame += 1) {
        await new Promise(requestAnimationFrame);
        const current = pills();
        counts.push(current.length);
        if (current[0]) frames.push(current[0].getBoundingClientRect().left);
      }
      return { from, to, frames, counts };
    },
    { pillSelector, idleSelector },
  );

const glided = ({ from, to, frames }: Awaited<ReturnType<typeof choose>>) =>
  frames.some(
    (left) => Math.min(from, to) + 2 < left && left < Math.max(from, to) - 2,
  );

async function expectGlidesAndJumps(
  page: Page,
  rail: Locator,
  pillSelector: string,
  activeSelector: string,
  idleSelector: string,
  reduceInApp: () => Promise<void> = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          document.documentElement.dataset.motion = "reduced";
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    ),
  clearReduceInApp: () => Promise<void> = () =>
    page.evaluate(() => {
      delete document.documentElement.dataset.motion;
    }),
) {
  const pill = rail.locator(pillSelector);
  await expect(pill).toHaveCount(1);
  await expect(rail.locator(`${activeSelector} ${pillSelector}`)).toHaveCount(
    1,
  );

  // The Motion pill loads after the first paint; once loaded, every choice
  // moves that one pill through the space between options with never two.
  await expect
    .poll(async () => {
      const result = await choose(rail, pillSelector, idleSelector);
      return glided(result) && result.counts.every((count) => count === 1);
    })
    .toBe(true);
  for (let choice = 0; choice < 2; choice += 1) {
    const result = await choose(rail, pillSelector, idleSelector);
    expect(glided(result)).toBe(true);
    expect(result.counts.every((count) => count === 1)).toBe(true);
  }
  await expect(rail.locator(`${activeSelector} ${pillSelector}`)).toHaveCount(
    1,
  );

  // Reduce motion (Appearance) makes the pill jump with never two.
  await reduceInApp();
  const jump = await choose(rail, pillSelector, idleSelector);
  expect(glided(jump)).toBe(false);
  expect(jump.counts.every((count) => count === 1)).toBe(true);
  expect(Math.round(jump.frames.at(-1)!)).toBe(Math.round(jump.to));

  // So does the device's own reduced-motion setting, with Appearance off.
  await clearReduceInApp();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() =>
      page.evaluate(
        () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const deviceJump = await choose(rail, pillSelector, idleSelector);
  expect(glided(deviceJump)).toBe(false);
  expect(deviceJump.counts.every((count) => count === 1)).toBe(true);
  expect(Math.round(deviceJump.frames.at(-1)!)).toBe(Math.round(deviceJump.to));
}

test("a segmented control's pill glides to the chosen option, and jumps under Reduce motion", async ({
  page,
}) => {
  await installCalendarApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(calendarHref());
  const control = page.getByRole("group", {
    name: "Calendar view",
    exact: true,
  });
  const pill = control.locator('[data-slot="segmented-pill"]');

  // One pill, inside the pressed option.
  await expect(pill).toHaveCount(1);
  await expect(
    control.locator('[aria-pressed="true"] [data-slot="segmented-pill"]'),
  ).toHaveCount(1);

  // The Motion pill loads after the first paint (a still pill stands in);
  // once it is in, every choice moves the pill through the space between
  // the two options, never a jump.
  await expect.poll(async () => glided(await choose(control))).toBe(true);
  for (let choice = 0; choice < 4; choice += 1)
    expect(glided(await choose(control))).toBe(true);
  await expect(
    control.locator('[aria-pressed="true"] [data-slot="segmented-pill"]'),
  ).toHaveCount(1);

  // On its way the pill passes under the other options' words, never over
  // them. The move is slowed through the look's token to hold a mid frame.
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--motion-base", "2000ms"),
  );
  const far = control.locator('[aria-pressed="false"]').last();
  await far.click();
  await expect
    .poll(() =>
      control.evaluate((root) => {
        const pill = root
          .querySelector('[data-slot="segmented-pill"]')!
          .getBoundingClientRect();
        // Every idle option that the moving pill covers still shows its words.
        const covered = [
          ...root.querySelectorAll<HTMLElement>('[aria-pressed="false"]'),
        ].flatMap((item) => {
          const box = item.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          if (x < pill.left || x > pill.right) return [];
          return [item.contains(document.elementFromPoint(x, y))];
        });
        if (!covered.length) return "the pill covers no option yet";
        return covered.every(Boolean) ? "words show" : "the pill hides words";
      }),
    )
    .toBe("words show");
  await page.evaluate(() =>
    document.documentElement.style.removeProperty("--motion-base"),
  );
  await expect(
    control.locator('[aria-pressed="true"] [data-slot="segmented-pill"]'),
  ).toHaveCount(1);

  // Reduce motion (Appearance) makes the pill jump to the choice.
  await page.evaluate(() => {
    document.documentElement.dataset.motion = "reduced";
  });
  const jump = await choose(control);
  expect(glided(jump)).toBe(false);
  expect(Math.round(jump.frames.at(-1)!)).toBe(Math.round(jump.to));

  // So does the device's own reduced-motion setting, with Appearance off.
  await page.evaluate(() => {
    delete document.documentElement.dataset.motion;
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() =>
      page.evaluate(
        () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const deviceJump = await choose(control);
  expect(glided(deviceJump)).toBe(false);
  expect(Math.round(deviceJump.frames.at(-1)!)).toBe(Math.round(deviceJump.to));
});

test("OpenView module tabs slide one highlight under the words, and jump under Reduce motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { viewer: "reader" });
  await installSheetsApi(page, { live: [] });
  await page.goto(`/openview?section=views&module=${listIds.module}`);
  const tabs = page.getByRole("navigation", { name: "Contacts page" });
  await expect(tabs.locator('[data-slot="tabs-indicator"]')).toHaveCount(1);
  await expectGlidesAndJumps(
    page,
    tabs,
    '[data-slot="tabs-indicator"]',
    "[data-active]",
    "a:not([data-active])",
  );
});

test("Boards tabs slide one highlight under the words, and jump under Reduce motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, { level: "write" });
  await page.goto(kanbanHref());
  const tabs = page.getByRole("navigation", {
    name: "Live operations board announcements views",
  });
  await expect(tabs.locator('[data-slot="tabs-indicator"]')).toHaveCount(1);
  await expectGlidesAndJumps(
    page,
    tabs,
    '[data-slot="tabs-indicator"]',
    "[data-active]",
    "a:not([data-active])",
  );
});

test("Color mode in Preferences slides one highlight, and jumps under Reduce motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await page.goto("/preferences");
  const mode = page.getByRole("radiogroup", { name: "Color mode" });
  await expect(mode.locator("[data-pill]")).toHaveCount(1);
  await expectGlidesAndJumps(
    page,
    mode,
    "[data-pill]",
    '[role="radio"][aria-checked="true"]',
    '[role="radio"][aria-checked="false"]',
    async () => {
      // Wait for any in-flight Color mode save so the Reduce motion switch is enabled.
      const reduceSwitch = page.getByRole("switch", { name: "Reduce motion" });
      await expect(reduceSwitch).toBeEnabled();
      await reduceSwitch.click();
      await expect(reduceSwitch).toBeChecked();
      await expect(page.locator("html")).toHaveAttribute(
        "data-motion",
        "reduced",
      );
      await expect(mode.locator('[role="radio"]').first()).toBeEnabled();
    },
    async () => {
      const reduceSwitch = page.getByRole("switch", { name: "Reduce motion" });
      await expect(reduceSwitch).toBeEnabled();
      await reduceSwitch.click();
      await expect(reduceSwitch).not.toBeChecked();
      await expect(page.locator("html")).not.toHaveAttribute(
        "data-motion",
        "reduced",
      );
      await expect(mode.locator('[role="radio"]').first()).toBeEnabled();
    },
  );
});

test("the Kanban phone stage switcher slides one highlight, and jumps under Reduce motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installKanbanApi(page, {
    level: "write",
    stages: defaultStages(),
    cards: [wireCard("First task", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  const switcher = page.getByRole("navigation", { name: "Stages" });
  await expect(switcher.locator("[data-pill]")).toHaveCount(1);
  await expectGlidesAndJumps(
    page,
    switcher,
    "[data-pill]",
    '[aria-current="true"]',
    '[data-pill-option]:not([aria-current="true"])',
  );
});
