import { fixtureBundle } from "./helpers/fixture-bundle";
import { expect, test } from "./helpers/test";

// Choosing another option moves the pill and nothing else (Human Owner,
// 2026-12-23): the rail, its options and their words stay where they are,
// although the chosen label is bolder than the others.

// The export's content policy refuses the injected fixture script.
test.use({ bypassCSP: true });

test("the rail and its words stay still while the pill moves, in every look", async ({
  page,
}) => {
  await page.goto("/login");
  // The rails stand on a real page, for its compiled styles and fonts.
  await page.evaluate(() => {
    const fixture = document.createElement("div");
    fixture.id = "fixture";
    document.body.prepend(fixture);
  });
  await page.addScriptTag({
    content: await fixtureBundle("pill-rails-fixture.tsx"),
  });
  for (const { look, width } of [
    { look: "slate", width: 1440 },
    { look: "whiteboard", width: 1440 },
    { look: "triplicate", width: 1440 },
    { look: "stockroom", width: 1440 },
    // The link tabs fill a phone, with no room to spare.
    { look: "slate", width: 390 },
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(async (name) => {
      document.documentElement.dataset.theme = name;
      await document.fonts.ready;
    }, look);
    for (const name of ["tabs", "link tabs", "segmented filter"]) {
      const moved = await page
        .getByLabel(name, { exact: true })
        .evaluate(async (rail) => {
          const options = [...rail.querySelectorAll("button")];
          /** The left edge and width of the rail, each option, each word. */
          const places = () =>
            [
              rail,
              ...options,
              ...options.map((option) => {
                const text = document
                  .createTreeWalker(option, NodeFilter.SHOW_TEXT)
                  .nextNode()!;
                const words = document.createRange();
                words.setStart(text, 0);
                words.setEnd(text, 1);
                return words;
              }),
            ].map((part, index) => {
              const box = part.getBoundingClientRect();
              return index <= options.length
                ? [box.left, box.width]
                : [box.left];
            });
          const before = places().flat();
          let most = 0;
          for (const option of [...options.slice(1), options[0]!]) {
            option.click();
            const end = performance.now() + 160;
            while (performance.now() < end) {
              await new Promise(requestAnimationFrame);
              places()
                .flat()
                .forEach((value, index) => {
                  most = Math.max(most, Math.abs(value - before[index]!));
                });
            }
          }
          return most;
        });
      expect(moved, `${look}, ${name}, ${width}px`).toBeLessThan(0.05);
    }
  }
});
