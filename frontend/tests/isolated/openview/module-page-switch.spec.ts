import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ModulePageSwitch } from "../../../src/components/systems/openview/components/module-page-switch";

const baseProps = {
  moduleName: "Paylist",
  recordsHref: "/openview?section=views&module=m1&tab=records",
  reportsHref: "/openview?section=views&module=m1&tab=reports",
  sheetsHref: "/openview?section=views&module=m1&tab=sheets",
  recordCount: 12,
  reportCount: 2,
  sheetCount: 1,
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

test("renders Automations after Sheets with its count and active page state when automationsHref is provided", () => {
  const automationsHref = "/openview?section=views&module=m1&tab=automations";
  const html = renderToStaticMarkup(
    createElement(ModulePageSwitch, {
      ...baseProps,
      view: "automations",
      automationsHref,
      automationsCount: 3,
    }),
  );

  const sheetsIndex = html.indexOf("Sheets");
  const automationsIndex = html.indexOf("Automations");
  expect(sheetsIndex).toBeGreaterThan(-1);
  expect(automationsIndex).toBeGreaterThan(sheetsIndex);
  expect(html).toContain(
    'href="/openview?section=views&amp;module=m1&amp;tab=automations"',
  );
  expect(html).toMatch(/Automations[\s\S]*?>3</);
  expect(html).toMatch(
    /href="\/openview\?section=views&amp;module=m1&amp;tab=automations"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/openview\?section=views&amp;module=m1&amp;tab=automations"/,
  );
});

test("shows a zero count on Automations, omits tabular-nums when null, and keeps the count slot reserved", () => {
  const automationsHref = "/openview?section=views&module=m1&tab=automations";
  const zeroHtml = renderToStaticMarkup(
    createElement(ModulePageSwitch, {
      ...baseProps,
      view: "records",
      automationsHref,
      automationsCount: 0,
    }),
  );
  expect(zeroHtml).toMatch(/Automations[\s\S]*?>0</);
  expect(zeroHtml).toContain("min-w-[2ch]");

  const nullHtml = renderToStaticMarkup(
    createElement(ModulePageSwitch, {
      ...baseProps,
      view: "records",
      automationsHref,
      automationsCount: null,
    }),
  );
  const automationsTail = nullHtml.slice(nullHtml.indexOf("Automations"));
  expect(automationsTail).not.toMatch(/tabular-nums/);
  expect(automationsTail).toContain("w-[2ch]");
});
