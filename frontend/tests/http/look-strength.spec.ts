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
