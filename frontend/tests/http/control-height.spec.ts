import { fixtureBundle } from "./helpers/fixture-bundle";
import { expect, test } from "./helpers/test";

// The one owner of the height of a button and a field (DESIGN.md "Buttons",
// Height). A screen sets no height, so the rule is tested on the parts.

const NAMES = [
  "button",
  "small button",
  "icon button",
  "input",
  "select",
  "native select",
  "input group",
  "search box",
];

for (const { width, height } of [
  { width: 1440, height: 32 },
  { width: 1024, height: 44 },
  { width: 390, height: 44 },
]) {
  test(`buttons and fields are ${height}px tall at ${width}px, on every page and at every density`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/login");
    // The product's compiled styles, without its page.
    const styles = await page.evaluate(() =>
      [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .map((rule) => rule.cssText)
        .join("\n"),
    );
    await page.goto("about:blank");
    await page.setContent('<div id="fixture"></div>');
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({
      content: await fixtureBundle("control-height-fixture.tsx"),
    });
    for (const density of ["compact", "default", "spacious"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.density = value;
      }, density);
      for (const region of ["page", "slim page", "full popup"]) {
        const controls = page.getByRole("region", {
          name: region,
          exact: true,
        });
        const sizes = await controls
          .locator("[aria-label]")
          .evaluateAll((items) =>
            items.map((item) => [
              item.getAttribute("aria-label"),
              (item as HTMLElement).offsetHeight,
            ]),
          );
        expect(sizes, `${density}, ${region}`).toEqual(
          NAMES.map((name) => [name, height]),
        );
        await expect(
          controls.getByRole("button", { name: "icon button", exact: true }),
        ).toHaveCSS("width", `${height}px`);
      }
    }
  });
}
