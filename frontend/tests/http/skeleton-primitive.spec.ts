import { expect, signedInSession, test, type Page } from "./helpers/test";

// The shared Skeleton (react-loading-skeleton behind src/components/ui/skeleton.tsx)
// must fix the library's two layout quirks (a zero-width bar in a flex row and
// a bar that grows with the inherited line height), take its colors from the
// look's tokens, and stop shimmering under Reduce motion. The Boards region
// stands in for any loading region: its request is held, so the skeleton shows.

async function holdBoards(page: Page) {
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        display_name: "Slate Operations",
        mark: "OS",
        logo_file_id: null,
        revision: 1,
        today: "2026-09-23",
        week_start: "monday",
        locale: "en-US",
        timezone: "UTC",
      }),
    }),
  );
  await signedInSession(page, "00000000-0000-4000-8000-000000000022");
  // The request never answers, so the region keeps its skeleton.
  await page.route("**/api/boards**", () => new Promise<void>(() => {}));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/boards");
  await expect(
    page.getByRole("status").filter({ hasText: "Loading boards" }),
  ).toHaveCount(1);
}

test("a skeleton keeps its width in a flex row and its height under any line height", async ({
  page,
}) => {
  await holdBoards(page);
  const wrappers = page.locator(
    '[data-slot="loading-region"] [data-slot="skeleton"]:visible',
  );
  await expect(wrappers.first()).toBeVisible();
  const boxes = await wrappers.evaluateAll((nodes) =>
    nodes.map((node) => {
      const wrapper = node.getBoundingClientRect();
      const bar = node.querySelector(".react-loading-skeleton");
      const inner = bar?.getBoundingClientRect();
      return {
        wrapperWidth: wrapper.width,
        wrapperHeight: wrapper.height,
        barHeight: inner?.height ?? -1,
        barWidth: inner?.width ?? -1,
      };
    }),
  );
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.wrapperWidth).toBeGreaterThan(0);
    expect(box.barWidth).toBeGreaterThan(0);
    // The bar fills its wrapper exactly: no line-height growth around it.
    expect(box.barHeight).toBeCloseTo(box.wrapperHeight, 0);
  }

  // A fixed 32px skeleton under a 64px line height stays 32px tall.
  const height = await page.evaluate(() => {
    const host = document.createElement("div");
    host.style.cssText = "line-height:64px;font-size:32px;display:flex;";
    host.innerHTML =
      '<span data-slot="skeleton" aria-hidden="true" class="block w-full leading-[0]" style="height:32px"><span class="react-loading-skeleton" style="height:100%">&zwnj;</span></span>';
    document.body.append(host);
    const result = host.getBoundingClientRect().height;
    host.remove();
    return result;
  });
  expect(height).toBe(32);
});

test("a skeleton takes the look's tokens, and its sheen stops under Reduce motion", async ({
  page,
}) => {
  await holdBoards(page);
  const bar = page
    .locator('[data-slot="loading-region"] .react-loading-skeleton:visible')
    .first();
  await expect(bar).toBeVisible();
  const colors = await bar.evaluate((node) => {
    const root = getComputedStyle(document.documentElement);
    const probe = document.createElement("span");
    probe.style.backgroundColor = root.getPropertyValue("--skeleton-base");
    document.body.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { actual: getComputedStyle(node).backgroundColor, expected };
  });
  expect(colors.actual).toBe(colors.expected);

  const sheen = () =>
    bar.evaluate((node) => getComputedStyle(node, "::after").display);
  expect(await sheen()).toBe("block");
  // The Appearance switch.
  await page.evaluate(() => {
    document.documentElement.dataset.motion = "reduced";
  });
  expect(await sheen()).toBe("none");
  await page.evaluate(() => {
    delete document.documentElement.dataset.motion;
  });
  expect(await sheen()).toBe("block");
  // The device setting.
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await sheen()).toBe("none");
});
