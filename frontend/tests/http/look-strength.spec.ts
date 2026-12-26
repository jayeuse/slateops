import { expect, test, type Page } from "./helpers/test";
import { mockAccessApi } from "./helpers/access-api";
import {
  installKanbanApi,
  kanbanHref,
  stageIds,
  wireCard,
} from "./helpers/board-kanban-api";
import { seedTimeline } from "./helpers/comms-timeline-fixture";
import { installListApi, listIds } from "./helpers/openview-list-api";
import { installProfileApi } from "./helpers/profile-api";
import { openAuthenticatedSandbox } from "./helpers/sandbox-api";
import { configuredSandboxDesign } from "../helpers/sandbox-fixtures";
import type { Design } from "../../src/components/systems/sandbox/domain/model";

type Look = "slate" | "whiteboard" | "stockroom";
type Mode = "light" | "dark";
type PartKind = "button" | "field" | "pill" | "table-head" | "label";

type Measurement = {
  key: string;
  kind: PartKind;
  text: string;
  height: number;
  edgeWidth: number;
  fillStrength: number;
  edgeStrength: number;
};

type TitleGap = {
  titleLines: number;
  gap: number;
  controlText: string;
};

const LOOKS: readonly Look[] = ["slate", "whiteboard", "stockroom"];
const MODES: readonly Mode[] = ["light", "dark"];
const COMPARED: readonly Exclude<Look, "slate">[] = ["whiteboard", "stockroom"];

const SURFACES: readonly {
  name: string;
  open: (page: Page) => Promise<void>;
  scope?: string;
}[] = [
  {
    name: "people",
    open: async (page) => {
      await mockAccessApi(page);
      await page.goto("/access?view=people");
      await expect(
        page.getByRole("row").filter({ hasText: "Ben Cruz" }),
      ).toBeVisible();
    },
  },
  {
    name: "groups",
    open: async (page) => {
      await mockAccessApi(page);
      await page.goto("/access?view=groups");
      await expect(
        page.getByRole("table").locator("tbody tr").first(),
      ).toBeVisible();
    },
  },
  {
    name: "boards",
    open: async (page) => {
      await installKanbanApi(page, {
        level: "manage",
        cards: [wireCard("Book booth", stageIds.todo, 1024)],
      });
      await page.goto(kanbanHref());
      await expect(
        page.getByRole("button", { name: "Card actions for Book booth" }),
      ).toBeVisible();
    },
  },
  {
    name: "comms",
    open: async (page) => {
      await seedTimeline(page, 2);
      await page.goto("/comms");
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeEnabled();
      await expect(page.getByRole("article")).toHaveCount(2);
    },
  },
  {
    name: "records",
    open: async (page) => {
      await installListApi(page, { viewer: "writer" });
      await page.goto(
        `/openview?section=views&module=${listIds.module}&view=${listIds.view}`,
      );
      await expect(
        page
          .getByRole("table")
          .getByRole("row")
          .filter({ hasText: "Ben Ortiz" }),
      ).toBeVisible();
    },
  },
  {
    name: "form-dialog",
    scope: '[role="dialog"]',
    open: async (page) => {
      await installListApi(page, { viewer: "writer" });
      await page.goto(
        `/openview?section=views&module=${listIds.module}&view=${listIds.view}`,
      );
      await expect(
        page
          .getByRole("table")
          .getByRole("row")
          .filter({ hasText: "Ben Ortiz" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "New record" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    name: "account-settings",
    open: async (page) => {
      await installProfileApi(page);
      await page.goto("/settings");
      await expect(
        page.getByRole("heading", { level: 1, name: "Account settings" }),
      ).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: /display name/i }),
      ).toBeVisible();
    },
  },
];

const preferencesPattern =
  /\/api\/users\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/preferences$/;

// The signed-in shell saves a personal color mode. Every surface here sets
// its color mode through the device scheme, so make the preferences read
// "system": otherwise a late preference read can flip dark back to light.
async function serveSystemColorMode(page: Page) {
  await page.route(preferencesPattern, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const userId = new URL(route.request().url()).pathname.split("/")[3];
    return route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: {
        user_id: userId,
        theme: "system",
        appearance: { motion: "system", keyboard_shortcuts: true },
      },
    });
  });
  const answered = page
    .waitForResponse(
      (response) =>
        preferencesPattern.test(new URL(response.url()).pathname) &&
        response.request().method() === "GET",
      { timeout: 5_000 },
    )
    .catch(() => null);
  await page.evaluate(() => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: "slateops-theme" }),
    );
  });
  await answered;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function applyLook(page: Page, look: Look, mode: Mode) {
  await page.emulateMedia({ colorScheme: mode });
  await page.evaluate(
    async ({ nextLook, nextMode }) => {
      const root = document.documentElement;
      const nextFrame = () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      if (nextLook === "slate") {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = nextLook;
      }
      root.classList.toggle("dark", nextMode === "dark");
      await document.fonts.ready;
      await nextFrame();
      // A theme switch starts color transitions on controls. Wait until
      // every finite transition and animation has finished, so the
      // measurement reads the resting look, never a color midway across.
      for (let pass = 0; pass < 4; pass += 1) {
        const running = document.getAnimations().filter((animation) => {
          const timing = animation.effect?.getTiming();
          return timing !== undefined && timing.iterations !== Infinity;
        });
        if (running.length === 0) break;
        await Promise.all(
          running.map((animation) => animation.finished.catch(() => undefined)),
        );
        await nextFrame();
      }
    },
    { nextLook: look, nextMode: mode },
  );
}

async function measureParts(
  page: Page,
  scopeSelector?: string,
): Promise<Measurement[]> {
  return page.evaluate((selector) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    type Rgba = [number, number, number, number];
    const cache = new Map<string, Rgba>();
    const toRgba = (raw: string): Rgba => {
      const known = cache.get(raw);
      if (known) return known;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = raw;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      const rgba: Rgba = [data[0]!, data[1]!, data[2]!, data[3]! / 255];
      cache.set(raw, rgba);
      return rgba;
    };
    const over = (fg: Rgba, bg: Rgba): Rgba => {
      const a = fg[3] + bg[3] * (1 - fg[3]);
      if (a === 0) return [0, 0, 0, 0];
      return [
        (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
        (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
        (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
        a,
      ];
    };
    const luminance = (c: Rgba) => {
      const ch = [c[0], c[1], c[2]].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
    };
    const contrast = (a: Rgba, b: Rgba) => {
      const la = luminance(a);
      const lb = luminance(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const effectiveBg = (el: Element | null): Rgba => {
      const layers: Rgba[] = [];
      let cur = el;
      while (cur) {
        const bg = toRgba(getComputedStyle(cur).backgroundColor);
        if (bg[3] > 0) {
          layers.push(bg);
          if (bg[3] >= 0.999) break;
        }
        cur = cur.parentElement;
      }
      const fallback: Rgba = document.documentElement.classList.contains("dark")
        ? [0, 0, 0, 1]
        : [255, 255, 255, 1];
      let out = fallback;
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        out = over(layers[i]!, out);
      }
      return out;
    };
    const splitShadows = (raw: string) => {
      if (!raw || raw === "none") return [];
      const parts: string[] = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < raw.length; i += 1) {
        if (raw[i] === "(") depth += 1;
        else if (raw[i] === ")") depth -= 1;
        else if (raw[i] === "," && depth === 0) {
          parts.push(raw.slice(start, i).trim());
          start = i + 1;
        }
      }
      parts.push(raw.slice(start).trim());
      return parts;
    };
    const parseInsetBands = (raw: string, baseFill: Rgba) => {
      const bands: { width: number; strength: number }[] = [];
      for (const layer of splitShadows(raw)) {
        if (!/\binset\b/.test(layer)) continue;
        const colorMatch = layer.match(
          /(rgba?\([^)]+\)|color\([^)]+\)|oklch\([^)]+\)|oklab\([^)]+\)|hsla?\([^)]+\)|#[0-9a-f]{3,8})/i,
        );
        if (!colorMatch) continue;
        const color = toRgba(colorMatch[0]);
        if (color[3] <= 0.001) continue;
        const lengths = layer
          .replace(colorMatch[0], "")
          .replace(/\binset\b/g, "")
          .trim()
          .split(/\s+/)
          .map((token) => parseFloat(token))
          .filter((value) => Number.isFinite(value));
        const [ox = 0, oy = 0, blur = 0, spread = 0] = lengths;
        if (blur > 0.5) continue;
        const width = Math.max(Math.abs(ox), Math.abs(oy), Math.max(0, spread));
        if (width <= 0) continue;
        const c = contrast(over(color, baseFill), baseFill);
        bands.push({ width, strength: c * width });
      }
      return bands;
    };

    const root = selector ? document.querySelector(selector) : document.body;
    if (!root) return [];

    const specs: { kind: PartKind; selector: string }[] = [
      { kind: "button", selector: '[data-slot="button"]' },
      {
        kind: "field",
        selector:
          'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select, textarea, [data-slot="input-group"]',
      },
      { kind: "pill", selector: '[data-slot="tabs-list"], [data-pill-rail]' },
      { kind: "table-head", selector: '[data-slot="table-head"]' },
      { kind: "label", selector: '[data-slot="badge"]' },
    ];

    const out: Measurement[] = [];
    for (const spec of specs) {
      const nodes = [...root.querySelectorAll(spec.selector)];
      nodes.forEach((node, index) => {
        const rect = node.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return;
        const style = getComputedStyle(node);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          parseFloat(style.opacity) === 0
        ) {
          return;
        }
        const parentBg = effectiveBg(node.parentElement);
        const rawBg = toRgba(style.backgroundColor);
        const fill = rawBg[3] > 0 ? over(rawBg, parentBg) : parentBg;
        const fillStrength = contrast(fill, parentBg);

        let edgeWidth = 0;
        let edgeStrength = 1;
        const sides = [
          ["Top", style.borderTopWidth, style.borderTopColor],
          ["Right", style.borderRightWidth, style.borderRightColor],
          ["Bottom", style.borderBottomWidth, style.borderBottomColor],
          ["Left", style.borderLeftWidth, style.borderLeftColor],
        ] as const;
        for (const [, widthRaw, colorRaw] of sides) {
          const width = parseFloat(widthRaw);
          if (width <= 0) continue;
          const color = toRgba(colorRaw);
          if (color[3] <= 0.001) continue;
          edgeWidth = Math.max(edgeWidth, width);
          const s = contrast(over(color, parentBg), parentBg) * width;
          edgeStrength = Math.max(edgeStrength, s);
        }
        for (const band of parseInsetBands(style.boxShadow, fill)) {
          edgeWidth = Math.max(edgeWidth, band.width);
          edgeStrength = Math.max(edgeStrength, band.strength);
        }

        out.push({
          key: `${spec.kind}#${index}`,
          kind: spec.kind,
          text: (node.textContent ?? "")
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 32),
          height: Math.round(rect.height * 100) / 100,
          edgeWidth: Math.round(edgeWidth * 100) / 100,
          fillStrength: Math.round(fillStrength * 100) / 100,
          edgeStrength: Math.round(edgeStrength * 100) / 100,
        });
      });
    }
    return out;
  }, scopeSelector);
}

async function measureTitleGap(page: Page): Promise<TitleGap | null> {
  return page.evaluate(() => {
    const content = document.querySelector("#main-content");
    if (!content) return null;
    const title = content.querySelector('[data-slot="page-title"]');
    if (!title) return null;
    const titleRect = title.getBoundingClientRect();
    if (titleRect.height < 2) return null;
    const range = document.createRange();
    range.selectNodeContents(title);
    const lineTops = new Set<number>();
    for (const rect of range.getClientRects()) {
      if (rect.width > 1 && rect.height > 1) {
        lineTops.add(Math.round(rect.top / 4));
      }
    }
    const candidates = [
      ...content.querySelectorAll(
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="tab"], [role="combobox"]',
      ),
    ];
    let firstBelow: { top: number; text: string } | null = null;
    for (const el of candidates) {
      if (title.contains(el)) continue;
      const style = getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (rect.top < titleRect.bottom - 1) continue;
      if (!firstBelow || rect.top < firstBelow.top) {
        firstBelow = {
          top: rect.top,
          text: (el.textContent ?? el.getAttribute("aria-label") ?? "")
            .trim()
            .slice(0, 32),
        };
      }
    }
    if (!firstBelow) return null;
    return {
      titleLines: Math.max(1, lineTops.size),
      gap: Math.round((firstBelow.top - titleRect.top) * 100) / 100,
      controlText: firstBelow.text,
    };
  });
}

test("Whiteboard and Stockroom match Slate control sizes, edges and strengths in light and dark", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const failures: string[] = [];
  const baselineSummary: string[] = [];

  for (const surface of SURFACES) {
    await surface.open(page);
    await serveSystemColorMode(page);
    for (const mode of MODES) {
      const results = new Map<Look, Measurement[]>();
      for (const look of LOOKS) {
        await applyLook(page, look, mode);
        results.set(look, await measureParts(page, surface.scope));
      }
      const slateRows = results.get("slate")!;
      const byKey = new Map(slateRows.map((row) => [row.key, row]));
      const counts = new Map<
        PartKind,
        { h: Set<number>; e: Set<number>; fm: number; em: number }
      >();
      for (const row of slateRows) {
        const entry = counts.get(row.kind) ?? {
          h: new Set<number>(),
          e: new Set<number>(),
          fm: 0,
          em: 0,
        };
        entry.h.add(row.height);
        entry.e.add(row.edgeWidth);
        entry.fm = Math.max(entry.fm, row.fillStrength);
        entry.em = Math.max(entry.em, row.edgeStrength);
        counts.set(row.kind, entry);
      }
      baselineSummary.push(
        `${surface.name}|${mode}: ${[...counts.entries()]
          .map(
            ([k, v]) =>
              `${k}(h=${[...v.h].join("/")},ew=${[...v.e].join("/")},fs<=${v.fm},es<=${v.em})`,
          )
          .join(" ")}`,
      );

      for (const look of COMPARED) {
        const lookRows = results.get(look)!;
        if (lookRows.length !== slateRows.length) {
          failures.push(
            `${surface.name}|${mode}|${look}: ${lookRows.length} measured parts vs Slate ${slateRows.length}`,
          );
        }
        for (const row of lookRows) {
          const base = byKey.get(row.key);
          const label = `${surface.name}|${mode}|${look} ${row.key} "${row.text}"`;
          if (!base) {
            failures.push(`${label}: Slate has no matching part`);
            continue;
          }
          if (Math.abs(row.height - base.height) > 0.01) {
            failures.push(
              `${label}: height ${row.height}px vs Slate ${base.height}px`,
            );
          }
          if (Math.abs(row.edgeWidth - base.edgeWidth) > 0.01) {
            failures.push(
              `${label}: edgeWidth ${row.edgeWidth}px vs Slate ${base.edgeWidth}px`,
            );
          }
          const fillCap = Math.max(
            base.fillStrength * 1.25,
            base.fillStrength + 0.5,
          );
          if (row.fillStrength > fillCap + 0.01) {
            failures.push(
              `${label}: fillStrength ${row.fillStrength} > cap ${fillCap.toFixed(2)} (Slate ${base.fillStrength})`,
            );
          }
          const edgeCap = Math.max(
            base.edgeStrength * 1.25,
            base.edgeStrength + 0.5,
          );
          if (row.edgeStrength > edgeCap + 0.01) {
            failures.push(
              `${label}: edgeStrength ${row.edgeStrength} > cap ${edgeCap.toFixed(2)} (Slate ${base.edgeStrength})`,
            );
          }
        }
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }

  console.log("SLATE_BASELINE:\n" + baselineSummary.join("\n"));
  expect(failures, failures.slice(0, 40).join("\n")).toEqual([]);
});

test("changing the look keeps the first control below a page title in place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const failures: string[] = [];

  for (const surface of SURFACES.filter(
    (entry) => entry.name !== "comms" && entry.name !== "form-dialog",
  )) {
    await surface.open(page);
    await serveSystemColorMode(page);
    for (const mode of MODES) {
      await applyLook(page, "slate", mode);
      const slateGap = await measureTitleGap(page);
      expect(slateGap, `${surface.name}|${mode} title gap`).not.toBeNull();
      for (const look of COMPARED) {
        await applyLook(page, look, mode);
        const current = await measureTitleGap(page);
        if (!current) continue;
        if (current.titleLines !== slateGap!.titleLines) continue;
        if (Math.abs(current.gap - slateGap!.gap) > 0.1) {
          failures.push(
            `${surface.name}|${mode}|${look}: first control "${current.controlText}" moved from ${slateGap!.gap}px to ${current.gap}px`,
          );
        }
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }

  expect(failures, failures.join("\n")).toEqual([]);
});

test("Stockroom keeps page titles in normal case and labels in the normal font", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const failures: string[] = [];

  for (const surface of SURFACES) {
    await surface.open(page);
    await serveSystemColorMode(page);
    for (const mode of MODES) {
      await applyLook(page, "stockroom", mode);
      const problems = await page.evaluate(() => {
        const found: string[] = [];
        for (const el of document.querySelectorAll(
          '[data-slot="page-title"], [data-slot="page-title"] > button',
        )) {
          const style = getComputedStyle(el);
          if (style.textTransform === "uppercase") {
            found.push(`uppercase title: "${(el.textContent ?? "").trim()}"`);
          }
        }
        for (const el of document.querySelectorAll('[data-slot="badge"]')) {
          const style = getComputedStyle(el);
          if (/mono|martian|courier/i.test(style.fontFamily)) {
            found.push(
              `mono label: "${(el.textContent ?? "").trim()}" (${style.fontFamily})`,
            );
          }
        }
        return found;
      });
      for (const problem of problems) {
        failures.push(`${surface.name}|${mode}: ${problem}`);
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }

  expect(failures, failures.join("\n")).toEqual([]);
});

function canvasDesignWithHandoff(): Design {
  const design = structuredClone(configuredSandboxDesign);
  design.relationships.push({
    id: "sample-billing",
    name: "Bills customer",
    source: "sample-requests",
    target: "sample-customers",
    cardinality: "One-to-many",
    fieldMappings: [],
  });
  return design;
}

function fourDepartmentDesign(): Design {
  const field = (id: string, name: string) => ({
    id,
    name,
    type: "Text" as const,
    required: true,
    value: "",
    options: "",
    closed: false,
  });
  return {
    departments: [
      { id: "sample-dept-1", name: "Operations", closed: false },
      { id: "sample-dept-2", name: "Commercial", closed: false },
      { id: "sample-dept-3", name: "Finance", closed: false },
      { id: "sample-dept-4", name: "Support", closed: false },
    ],
    modules: [
      {
        id: "sample-mod-1",
        department: "sample-dept-1",
        name: "Requests",
        closed: false,
        fields: [field("sample-f-1", "Number")],
        x: 0,
        y: 0,
      },
      {
        id: "sample-mod-2",
        department: "sample-dept-2",
        name: "Customers",
        closed: false,
        fields: [field("sample-f-2", "Name")],
        x: 384,
        y: 0,
      },
      {
        id: "sample-mod-3",
        department: "sample-dept-3",
        name: "Invoices",
        closed: false,
        fields: [field("sample-f-3", "Total")],
        x: 0,
        y: 220,
      },
      {
        id: "sample-mod-4",
        department: "sample-dept-4",
        name: "Tickets",
        closed: false,
        fields: [field("sample-f-4", "Summary")],
        x: 384,
        y: 220,
      },
    ],
    relationships: [],
    rules: [],
  };
}

type CanvasMeasure = {
  frameShadow: string;
  fieldTypeFont: string;
  fieldNameFont: string;
  departments: {
    id: string;
    fillStrength: number;
    edgeWidth: number;
    edgeStrength: number;
    filter: string;
  }[];
  bands: {
    id: string;
    fillStrength: number;
    nameContrast: number;
    countContrast: number;
  }[];
  modules: {
    id: string;
    fillStrength: number;
    edgeWidth: number;
    edgeStrength: number;
    filter: string;
  }[];
  headers: {
    id: string;
    fillStrength: number;
  }[];
  lines: {
    id: string;
    kind: string;
    edgeWidth: number;
    edgeContrast: number;
    edgeStrength: number;
    strokeDasharray: string;
  }[];
  labels: {
    id: string;
    fillStrength: number;
    edgeWidth: number;
    edgeStrength: number;
  }[];
};

async function measureCanvas(
  page: Page,
  moduleDepartment: Record<string, string>,
): Promise<CanvasMeasure> {
  return page.evaluate((modDept) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    type Rgba = [number, number, number, number];
    const toRgba = (raw: string): Rgba => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = raw;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0]!, data[1]!, data[2]!, data[3]! / 255];
    };
    const over = (fg: Rgba, bg: Rgba): Rgba => {
      const a = fg[3] + bg[3] * (1 - fg[3]);
      if (a === 0) return [0, 0, 0, 0];
      return [
        (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
        (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
        (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
        a,
      ];
    };
    const luminance = (c: Rgba) => {
      const ch = [c[0], c[1], c[2]].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
    };
    const contrast = (a: Rgba, b: Rgba) => {
      const la = luminance(a);
      const lb = luminance(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const effectiveBg = (el: Element | null): Rgba => {
      const layers: Rgba[] = [];
      let cur = el;
      while (cur) {
        const bg = toRgba(getComputedStyle(cur).backgroundColor);
        if (bg[3] > 0) {
          layers.push(bg);
          if (bg[3] >= 0.999) break;
        }
        cur = cur.parentElement;
      }
      const fallback: Rgba = document.documentElement.classList.contains("dark")
        ? [0, 0, 0, 1]
        : [255, 255, 255, 1];
      let out = fallback;
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        out = over(layers[i]!, out);
      }
      return out;
    };
    const round = (v: number) => Math.round(v * 100) / 100;

    const frame = document.querySelector('[data-skin="canvas-frame"]');
    if (!frame) throw new Error("Missing [data-skin='canvas-frame']");
    const frameShadow = getComputedStyle(frame, "::after").boxShadow;
    const canvasRoot = frame.querySelector(".sandbox-flow") ?? frame;
    const canvasBg = effectiveBg(canvasRoot);

    const deptFills = new Map<string, Rgba>();
    const departments = [
      ...frame.querySelectorAll(
        '[data-sandbox-node] [data-sandbox-kind="department"]',
      ),
    ].map((el) => {
      const id = el
        .closest("[data-sandbox-node]")!
        .getAttribute("data-sandbox-node")!;
      const style = getComputedStyle(el);
      const fill = over(toRgba(style.fill), canvasBg);
      const stroke = over(toRgba(style.stroke), canvasBg);
      const edgeWidth = parseFloat(style.strokeWidth);
      deptFills.set(id, fill);
      return {
        id,
        fillStrength: round(contrast(fill, canvasBg)),
        edgeWidth: round(edgeWidth),
        edgeStrength: round(contrast(stroke, canvasBg) * edgeWidth),
        filter: style.filter,
      };
    });

    const bands = [
      ...frame.querySelectorAll(
        '[data-sandbox-node] [data-sandbox-part="band"]',
      ),
    ].map((el) => {
      const node = el.closest("[data-sandbox-node]")!;
      const id = node.getAttribute("data-sandbox-node")!;
      const deptFill = deptFills.get(id) ?? canvasBg;
      const fill = over(toRgba(getComputedStyle(el).fill), deptFill);
      const nameEl = node.querySelector(
        '[data-sandbox-part="department-name"]',
      );
      const countEl = node.querySelector('[data-sandbox-part="module-count"]');
      const nameInk = nameEl
        ? over(toRgba(getComputedStyle(nameEl).fill), fill)
        : fill;
      const countInk = countEl
        ? over(toRgba(getComputedStyle(countEl).fill), fill)
        : fill;
      return {
        id,
        fillStrength: round(contrast(fill, deptFill)),
        nameContrast: round(contrast(nameInk, fill)),
        countContrast: round(contrast(countInk, fill)),
      };
    });

    const moduleFills = new Map<string, Rgba>();
    const modules = [
      ...frame.querySelectorAll(
        '[data-sandbox-node] [data-sandbox-kind="module"]',
      ),
    ].map((el) => {
      const id = el
        .closest("[data-sandbox-node]")!
        .getAttribute("data-sandbox-node")!;
      const deptFill = deptFills.get(modDept[id] ?? "") ?? canvasBg;
      const style = getComputedStyle(el);
      const fill = over(toRgba(style.fill), deptFill);
      const stroke = over(toRgba(style.stroke), deptFill);
      const edgeWidth = parseFloat(style.strokeWidth);
      moduleFills.set(id, fill);
      return {
        id,
        fillStrength: round(contrast(fill, deptFill)),
        edgeWidth: round(edgeWidth),
        edgeStrength: round(contrast(stroke, deptFill) * edgeWidth),
        filter: style.filter,
      };
    });

    const headers = [
      ...frame.querySelectorAll(
        '[data-sandbox-node] [data-sandbox-part="header"]',
      ),
    ].map((el) => {
      const id = el
        .closest("[data-sandbox-node]")!
        .getAttribute("data-sandbox-node")!;
      const moduleFill = moduleFills.get(id) ?? canvasBg;
      const fill = over(toRgba(getComputedStyle(el).fill), moduleFill);
      return {
        id,
        fillStrength: round(contrast(fill, moduleFill)),
      };
    });

    const lines = [
      ...frame.querySelectorAll("[data-sandbox-edge] [data-sandbox-line]"),
    ].map((el) => {
      const id = el
        .closest("[data-sandbox-edge]")!
        .getAttribute("data-sandbox-edge")!;
      const style = getComputedStyle(el);
      const stroke = over(toRgba(style.stroke), canvasBg);
      const edgeWidth = parseFloat(style.strokeWidth);
      const edgeContrast = contrast(stroke, canvasBg);
      return {
        id,
        kind: el.getAttribute("data-sandbox-edge-kind") ?? "",
        edgeWidth: round(edgeWidth),
        edgeContrast: round(edgeContrast),
        edgeStrength: round(edgeContrast * edgeWidth),
        strokeDasharray: style.strokeDasharray,
      };
    });

    const labels = [
      ...frame.querySelectorAll(
        '[data-sandbox-edge-label] [data-sandbox-part="line-label"]',
      ),
    ].map((el) => {
      const id = el
        .closest("[data-sandbox-edge-label]")!
        .getAttribute("data-sandbox-edge-label")!;
      const style = getComputedStyle(el);
      const fill = over(toRgba(style.fill), canvasBg);
      const stroke = over(toRgba(style.stroke), canvasBg);
      const edgeWidth = parseFloat(style.strokeWidth);
      return {
        id,
        fillStrength: round(contrast(fill, canvasBg)),
        edgeWidth: round(edgeWidth),
        edgeStrength: round(contrast(stroke, canvasBg) * edgeWidth),
      };
    });

    const fieldTypeEl = frame.querySelector('[data-sandbox-part="field-type"]');
    const fieldNameEl = frame.querySelector('[data-sandbox-part="field-name"]');
    return {
      frameShadow,
      fieldTypeFont: fieldTypeEl
        ? getComputedStyle(fieldTypeEl).fontFamily
        : "",
      fieldNameFont: fieldNameEl
        ? getComputedStyle(fieldNameEl).fontFamily
        : "",
      departments,
      bands,
      modules,
      headers,
      lines,
      labels,
    };
  }, moduleDepartment);
}

test("Sandbox canvas parts match Slate sizes, edges and strengths in light and dark", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const design = canvasDesignWithHandoff();
  const moduleDepartment = Object.fromEntries(
    design.modules.map((mod) => [mod.id, mod.department]),
  );
  await openAuthenticatedSandbox(page, design);
  await serveSystemColorMode(page);
  const frame = page.locator('[data-skin="canvas-frame"]');
  await expect(
    frame.locator('[data-sandbox-node="sample-operations"]'),
  ).toBeVisible();
  await expect(
    frame.locator('[data-sandbox-node="sample-commercial"]'),
  ).toBeVisible();
  await expect(
    frame.locator('[data-sandbox-edge="sample-uses"] [data-sandbox-line]'),
  ).toBeAttached();
  await expect(
    frame.locator('[data-sandbox-edge="sample-billing"] [data-sandbox-line]'),
  ).toBeAttached();

  const failures: string[] = [];
  const slateSummary: string[] = [];
  const cap = (base: number) => Math.max(base * 1.25, base + 0.5);

  for (const mode of MODES) {
    const byLook = new Map<Look, CanvasMeasure>();
    for (const look of LOOKS) {
      await applyLook(page, look, mode);
      byLook.set(look, await measureCanvas(page, moduleDepartment));
    }
    const slate = byLook.get("slate")!;
    slateSummary.push(
      `${mode}: frameShadow=${slate.frameShadow} ` +
        `dept(fs=${Math.max(...slate.departments.map((d) => d.fillStrength))},ew=${slate.departments[0]?.edgeWidth},es=${Math.max(...slate.departments.map((d) => d.edgeStrength))}) ` +
        `band(fs=${Math.max(...slate.bands.map((b) => b.fillStrength))}) ` +
        `mod(fs=${Math.max(...slate.modules.map((m) => m.fillStrength))},ew=${slate.modules[0]?.edgeWidth},es=${Math.max(...slate.modules.map((m) => m.edgeStrength))},filter=${slate.modules[0]?.filter}) ` +
        `head(fs=${Math.max(...slate.headers.map((h) => h.fillStrength))}) ` +
        `lines(${slate.lines.map((l) => `${l.kind}:ew=${l.edgeWidth},ec=${l.edgeContrast},es=${l.edgeStrength},dash=${l.strokeDasharray}`).join(",")}) ` +
        `label(fs=${Math.max(...slate.labels.map((l) => l.fillStrength))},ew=${slate.labels[0]?.edgeWidth},es=${Math.max(...slate.labels.map((l) => l.edgeStrength))})`,
    );

    for (const look of LOOKS) {
      const cur = byLook.get(look)!;
      const prefix = `sandbox|${mode}|${look}`;
      for (const band of cur.bands) {
        if (band.nameContrast < 4.5) {
          failures.push(
            `${prefix} band ${band.id}: nameContrast ${band.nameContrast} < 4.5`,
          );
        }
        if (band.countContrast < 4.5) {
          failures.push(
            `${prefix} band ${band.id}: countContrast ${band.countContrast} < 4.5`,
          );
        }
      }
      for (const line of cur.lines) {
        if (line.kind === "relationship" && line.strokeDasharray === "none") {
          failures.push(
            `${prefix} line ${line.id}: relationship must be dashed`,
          );
        }
        if (line.kind === "handoff" && line.strokeDasharray !== "none") {
          failures.push(
            `${prefix} line ${line.id}: handoff must be solid (${line.strokeDasharray})`,
          );
        }
        if (line.edgeContrast < 3) {
          failures.push(
            `${prefix} line ${line.id}: contrast ${line.edgeContrast} < 3.0`,
          );
        }
      }
      if (look === "stockroom") {
        if (/mono|martian|courier/i.test(cur.fieldTypeFont)) {
          failures.push(
            `${prefix} field-type uses code font (${cur.fieldTypeFont})`,
          );
        }
        if (cur.fieldTypeFont !== cur.fieldNameFont) {
          failures.push(
            `${prefix} field-type font (${cur.fieldTypeFont}) differs from field-name (${cur.fieldNameFont})`,
          );
        }
      }
    }

    for (const look of COMPARED) {
      const cur = byLook.get(look)!;
      const prefix = `sandbox|${mode}|${look}`;
      if (cur.frameShadow !== slate.frameShadow) {
        failures.push(
          `${prefix} canvas-frame shadow ${cur.frameShadow} vs Slate ${slate.frameShadow}`,
        );
      }
      for (const d of cur.departments) {
        const base = slate.departments.find((item) => item.id === d.id)!;
        if (Math.abs(d.edgeWidth - base.edgeWidth) > 0.01) {
          failures.push(
            `${prefix} dept ${d.id}: edgeWidth ${d.edgeWidth} vs Slate ${base.edgeWidth}`,
          );
        }
        if (d.fillStrength > cap(base.fillStrength) + 0.01) {
          failures.push(
            `${prefix} dept ${d.id}: fillStrength ${d.fillStrength} > cap ${cap(base.fillStrength).toFixed(2)} (Slate ${base.fillStrength})`,
          );
        }
        if (d.edgeStrength > cap(base.edgeStrength) + 0.01) {
          failures.push(
            `${prefix} dept ${d.id}: edgeStrength ${d.edgeStrength} > cap ${cap(base.edgeStrength).toFixed(2)} (Slate ${base.edgeStrength})`,
          );
        }
        if (d.filter !== base.filter) {
          failures.push(
            `${prefix} dept ${d.id}: filter ${d.filter} vs Slate ${base.filter}`,
          );
        }
      }
      for (const b of cur.bands) {
        const base = slate.bands.find((item) => item.id === b.id)!;
        if (b.fillStrength > cap(base.fillStrength) + 0.01) {
          failures.push(
            `${prefix} band ${b.id}: fillStrength ${b.fillStrength} > cap ${cap(base.fillStrength).toFixed(2)} (Slate ${base.fillStrength})`,
          );
        }
      }
      for (const m of cur.modules) {
        const base = slate.modules.find((item) => item.id === m.id)!;
        if (Math.abs(m.edgeWidth - base.edgeWidth) > 0.01) {
          failures.push(
            `${prefix} module ${m.id}: edgeWidth ${m.edgeWidth} vs Slate ${base.edgeWidth}`,
          );
        }
        if (m.fillStrength > cap(base.fillStrength) + 0.01) {
          failures.push(
            `${prefix} module ${m.id}: fillStrength ${m.fillStrength} > cap ${cap(base.fillStrength).toFixed(2)} (Slate ${base.fillStrength})`,
          );
        }
        if (m.edgeStrength > cap(base.edgeStrength) + 0.01) {
          failures.push(
            `${prefix} module ${m.id}: edgeStrength ${m.edgeStrength} > cap ${cap(base.edgeStrength).toFixed(2)} (Slate ${base.edgeStrength})`,
          );
        }
        if (m.filter !== base.filter) {
          failures.push(
            `${prefix} module ${m.id}: filter ${m.filter} vs Slate ${base.filter}`,
          );
        }
      }
      for (const h of cur.headers) {
        const base = slate.headers.find((item) => item.id === h.id)!;
        if (h.fillStrength > cap(base.fillStrength) + 0.01) {
          failures.push(
            `${prefix} header ${h.id}: fillStrength ${h.fillStrength} > cap ${cap(base.fillStrength).toFixed(2)} (Slate ${base.fillStrength})`,
          );
        }
      }
      for (const l of cur.lines) {
        const base = slate.lines.find((item) => item.id === l.id)!;
        if (Math.abs(l.edgeWidth - base.edgeWidth) > 0.01) {
          failures.push(
            `${prefix} line ${l.id}: edgeWidth ${l.edgeWidth} vs Slate ${base.edgeWidth}`,
          );
        }
        if (l.edgeStrength > cap(base.edgeStrength) + 0.01) {
          failures.push(
            `${prefix} line ${l.id}: edgeStrength ${l.edgeStrength} > cap ${cap(base.edgeStrength).toFixed(2)} (Slate ${base.edgeStrength})`,
          );
        }
      }
      for (const lb of cur.labels) {
        const base = slate.labels.find((item) => item.id === lb.id)!;
        if (Math.abs(lb.edgeWidth - base.edgeWidth) > 0.01) {
          failures.push(
            `${prefix} label ${lb.id}: edgeWidth ${lb.edgeWidth} vs Slate ${base.edgeWidth}`,
          );
        }
        if (lb.fillStrength > cap(base.fillStrength) + 0.01) {
          failures.push(
            `${prefix} label ${lb.id}: fillStrength ${lb.fillStrength} > cap ${cap(base.fillStrength).toFixed(2)} (Slate ${base.fillStrength})`,
          );
        }
        if (lb.edgeStrength > cap(base.edgeStrength) + 0.01) {
          failures.push(
            `${prefix} label ${lb.id}: edgeStrength ${lb.edgeStrength} > cap ${cap(base.edgeStrength).toFixed(2)} (Slate ${base.edgeStrength})`,
          );
        }
      }
    }
  }

  console.log("SLATE_CANVAS_BASELINE:\n" + slateSummary.join("\n"));
  expect(failures, failures.slice(0, 60).join("\n")).toEqual([]);
});

test("selected, moving and drop-target canvas items draw a thicker outline than resting items in every look", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAuthenticatedSandbox(page, canvasDesignWithHandoff());
  await serveSystemColorMode(page);
  const frame = page.locator('[data-skin="canvas-frame"]');
  const opsBody = frame.locator(
    '[data-sandbox-node="sample-operations"] [data-sandbox-kind="department"]',
  );
  const comBody = frame.locator(
    '[data-sandbox-node="sample-commercial"] [data-sandbox-kind="department"]',
  );
  const eqBody = frame.locator(
    '[data-sandbox-node="sample-equipment"] [data-sandbox-kind="module"]',
  );
  const eqHeader = frame.locator(
    '[data-sandbox-node="sample-equipment"] [data-sandbox-part="header"]',
  );
  await expect(opsBody).toBeVisible();
  await expect(comBody).toBeVisible();
  await expect(eqBody).toBeVisible();

  const strokeWidthOf = (selector: string) =>
    page.evaluate((sel) => {
      const el = document.querySelector(`[data-skin="canvas-frame"] ${sel}`);
      if (!el) throw new Error(`Missing ${sel}`);
      return parseFloat(getComputedStyle(el).strokeWidth);
    }, selector);

  const failures: string[] = [];

  for (const mode of MODES) {
    for (const look of LOOKS) {
      await applyLook(page, look, mode);
      const prefix = `${mode}|${look}`;

      // Clear selection on an open spot clear of the minimap and Key.
      const frameBox = (await frame.boundingBox())!;
      await page.mouse.click(frameBox.x + frameBox.width - 20, frameBox.y + 20);
      await expect(opsBody).toHaveAttribute("data-selected", "false");
      await expect(eqBody).toHaveAttribute("data-selected", "false");

      const restDeptWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-operations"] [data-sandbox-kind="department"]',
      );
      const restDropDeptWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-commercial"] [data-sandbox-kind="department"]',
      );
      const restModWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-equipment"] [data-sandbox-kind="module"]',
      );

      // Selected department.
      const opsBox = (await opsBody.boundingBox())!;
      await page.mouse.click(opsBox.x + 60, opsBox.y + 20);
      await expect(opsBody).toHaveAttribute("data-selected", "true");
      const selectedDeptWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-operations"] [data-sandbox-kind="department"]',
      );
      if (selectedDeptWidth <= restDeptWidth) {
        failures.push(
          `${prefix}: selected dept (${selectedDeptWidth}px) <= resting (${restDeptWidth}px)`,
        );
      }

      // Selected module.
      await eqHeader.click();
      await expect(eqBody).toHaveAttribute("data-selected", "true");
      const selectedModWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-equipment"] [data-sandbox-kind="module"]',
      );
      if (selectedModWidth <= restModWidth) {
        failures.push(
          `${prefix}: selected module (${selectedModWidth}px) <= resting (${restModWidth}px)`,
        );
      }

      // Drag Equipment over Commercial so Equipment is moving and Commercial is drop target.
      const eqStart = (await eqHeader.boundingBox())!;
      const comBox = (await comBody.boundingBox())!;
      const startX = eqStart.x + eqStart.width / 2;
      const startY = eqStart.y + eqStart.height / 2;
      const targetX = comBox.x + comBox.width / 2;
      const targetY = comBox.y + comBox.height * 0.72;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(targetX, targetY, { steps: 12 });
      await expect(eqBody).toHaveAttribute("data-feedback", "moving");
      await expect(comBody).toHaveAttribute("data-feedback", "drop");
      const movingModWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-equipment"] [data-sandbox-kind="module"]',
      );
      const dropDeptWidth = await strokeWidthOf(
        '[data-sandbox-node="sample-commercial"] [data-sandbox-kind="department"]',
      );
      if (movingModWidth <= restModWidth) {
        failures.push(
          `${prefix}: moving module (${movingModWidth}px) <= resting (${restModWidth}px)`,
        );
      }
      if (dropDeptWidth <= restDropDeptWidth) {
        failures.push(
          `${prefix}: drop-target dept (${dropDeptWidth}px) <= resting (${restDropDeptWidth}px)`,
        );
      }
      // Return Equipment inside Operations before releasing the pointer.
      await page.mouse.move(startX, startY, { steps: 12 });
      await page.mouse.up();
      await expect(eqBody).toHaveAttribute("data-feedback", "");
      await expect(comBody).toHaveAttribute("data-feedback", "");
      // Clicking the pane clears selection; Undo restores the layout move.
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(eqBody).toBeVisible();
      await expect(comBody).toBeVisible();
    }
  }

  expect(failures, failures.join("\n")).toEqual([]);
});

test("the four departments keep violet, teal, amber, rose order and show full color only in the square and the top edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAuthenticatedSandbox(page, fourDepartmentDesign());
  await serveSystemColorMode(page);
  const frame = page.locator('[data-skin="canvas-frame"]');
  await expect(
    frame.locator('[data-sandbox-node="sample-dept-4"]'),
  ).toBeVisible();

  const failures: string[] = [];
  for (const mode of MODES) {
    for (const look of LOOKS) {
      await applyLook(page, look, mode);
      const problems = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const toRgb = (raw: string): [number, number, number] => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = "rgba(0, 0, 0, 0)";
          ctx.fillStyle = raw;
          ctx.fillRect(0, 0, 1, 1);
          const data = ctx.getImageData(0, 0, 1, 1).data;
          return [data[0]!, data[1]!, data[2]!];
        };
        const dist = (
          a: [number, number, number],
          b: [number, number, number],
        ) =>
          Math.max(
            Math.abs(a[0] - b[0]),
            Math.abs(a[1] - b[1]),
            Math.abs(a[2] - b[2]),
          );
        const hue = ([r, g, b]: [number, number, number]) => {
          const [rn, gn, bn] = [r / 255, g / 255, b / 255];
          const max = Math.max(rn, gn, bn);
          const delta = max - Math.min(rn, gn, bn);
          if (delta === 0) return 0;
          const raw =
            max === rn
              ? ((gn - bn) / delta) % 6
              : max === gn
                ? (bn - rn) / delta + 2
                : (rn - gn) / delta + 4;
          return (raw * 60 + 360) % 360;
        };
        const inRange = (h: number, min: number, max: number) =>
          min <= max ? h >= min && h <= max : h >= min || h <= max;
        const expected: [string, number, number][] = [
          ["violet", 235, 295],
          ["teal", 145, 200],
          ["amber", 15, 60],
          ["rose", 315, 15],
        ];
        const frameEl = document.querySelector('[data-skin="canvas-frame"]')!;
        const rootStyle = getComputedStyle(document.documentElement);
        const found: string[] = [];

        for (let i = 0; i < 4; i += 1) {
          const n = i + 1;
          const deptNode = frameEl.querySelector(
            `[data-sandbox-node="sample-dept-${n}"]`,
          )!;
          const modNode = frameEl.querySelector(
            `[data-sandbox-node="sample-mod-${n}"]`,
          )!;
          const tokenColor = toRgb(
            rootStyle.getPropertyValue(`--dept-${n}`).trim(),
          );
          const identity = toRgb(
            getComputedStyle(
              deptNode.querySelector('[data-sandbox-part="identity"]')!,
            ).fill,
          );
          if (dist(identity, tokenColor) > 2) {
            found.push(
              `dept-${n} identity square (${identity.join(",")}) != --dept-${n} (${tokenColor.join(",")})`,
            );
          }
          const h = hue(identity);
          const [name, min, max] = expected[i]!;
          if (!inRange(h, min, max)) {
            found.push(`dept-${n} hue ${h.toFixed(1)} is not ${name}`);
          }
          // Check head band, department body, module body, and module header
          // do not carry the full department color. (The 3px top edge inherits
          // Slate's [data-sandbox-part="edge"] rule in all looks.)
          const others: [string, Element][] = [
            ["band", deptNode.querySelector('[data-sandbox-part="band"]')!],
            [
              "department body",
              deptNode.querySelector('[data-sandbox-kind="department"]')!,
            ],
            [
              "module body",
              modNode.querySelector('[data-sandbox-kind="module"]')!,
            ],
            [
              "module header",
              modNode.querySelector('[data-sandbox-part="header"]')!,
            ],
          ];
          for (const [label, el] of others) {
            const fill = toRgb(getComputedStyle(el).fill);
            if (dist(fill, tokenColor) <= 15) {
              found.push(
                `dept-${n} ${label} carries the full department color (${fill.join(",")})`,
              );
            }
          }
        }
        return found;
      });
      for (const problem of problems) {
        failures.push(`${mode}|${look}: ${problem}`);
      }
    }
  }

  expect(failures, failures.join("\n")).toEqual([]);
});

// bug V3B1: with less than 16px text, iOS Safari zooms the page on focus.
test("a select box has 16px text on a phone and 14px on a desktop", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/access?view=people");
  await page.getByRole("button", { name: "Invite person" }).click();
  const role = page.getByRole("dialog").getByLabel("Role", { exact: true });
  await expect(role).toHaveCSS("font-size", "16px");
  await expect(role).toHaveCSS("height", "44px");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(role).toHaveCSS("font-size", "14px");
  await expect(role).toHaveCSS("height", "32px");
});

test("an invalid select box shows the same error edge as an invalid input in every look", async ({
  page,
}) => {
  await SURFACES.find(({ name }) => name === "form-dialog")!.open(page);
  const dialog = page.getByRole("dialog");
  const edges = (slot: string) =>
    dialog
      .locator(`[data-slot="${slot}"]`)
      .first()
      .evaluate((element) => {
        element.setAttribute("aria-invalid", "true");
        element.style.transition = "none";
        const { borderBottomColor, borderTopColor, boxShadow } =
          getComputedStyle(element);
        return { borderBottomColor, borderTopColor, boxShadow };
      });
  for (const look of LOOKS)
    for (const mode of MODES) {
      await applyLook(page, look, mode);
      expect(await edges("select"), `${look} ${mode}`).toEqual(
        await edges("input"),
      );
    }
});
