import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ModulePageSwitch } from "../../../src/components/systems/openview/components/module-page-switch";

const baseProps = {
  moduleName: "Paylist",
  recordsHref: "/openview?section=views&module=m1&tab=records",
  reportsHref: "/openview?section=views&module=m1&tab=reports",
  sheetsHref: "/openview?section=views&module=m1&tab=sheets",
} as const;

test("omits the Automations link when automationsHref is not provided", () => {
  const html = renderToStaticMarkup(
    createElement(ModulePageSwitch, {
      ...baseProps,
      view: "records",
    }),
  );

  expect(html).toContain("Records");
  expect(html).toContain("Reports");
  expect(html).toContain("Sheets");
  expect(html).not.toContain("Automations");
});

test("renders Automations after Sheets with no counts and active page state when automationsHref is provided", () => {
  const automationsHref = "/openview?section=views&module=m1&tab=automations";
  const html = renderToStaticMarkup(
    createElement(ModulePageSwitch, {
      ...baseProps,
      view: "automations",
      automationsHref,
    }),
  );

  const sheetsIndex = html.indexOf("Sheets");
  const automationsIndex = html.indexOf("Automations");
  expect(sheetsIndex).toBeGreaterThan(-1);
  expect(automationsIndex).toBeGreaterThan(sheetsIndex);
  expect(html).toContain(
    'href="/openview?section=views&amp;module=m1&amp;tab=automations"',
  );
  expect(html).toMatch(
    /href="\/openview\?section=views&amp;module=m1&amp;tab=automations"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/openview\?section=views&amp;module=m1&amp;tab=automations"/,
  );
  expect(html).not.toMatch(/tabular-nums/);
  expect(html).not.toMatch(/min-w-\[2ch\]|w-\[2ch\]/);
});

test("renders no numbers or reserved count slots on any module tab", () => {
  const html = renderToStaticMarkup(
    createElement(ModulePageSwitch, {
      ...baseProps,
      view: "records",
      automationsHref: "/openview?section=views&module=m1&tab=automations",
    }),
  );
  expect(html).not.toMatch(/tabular-nums/);
  expect(html).not.toMatch(/min-w-\[2ch\]|w-\[2ch\]/);
  expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/\d/);
});
