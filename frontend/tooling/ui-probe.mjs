// Probes rendered UI routes in a real browser across looks, color modes, and
// widths, recording surface tokens, depth layers, radii, spacing, and flags.
//
// Usage:
//   node tooling/ui-probe.mjs --routes sandbox,boards --look slate \
//     --mode dark --width 1440 --out /tmp/probe [--state modal] [--click "..."]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const PASSWORD_FILE =
  "/Users/ceejayferuelo/.config/openslate-handson/administrator-password.json";
const ADMIN_EMAIL = "admin@harbor.test";
const ORG_NAME = "Harbor Operations Group";
const DEFAULT_ORIGIN = "http://127.0.0.1:3000";
const VALID_LOOKS = new Set(["slate", "whiteboard", "triplicate", "stockroom"]);
const VALID_MODES = new Set(["light", "dark"]);

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const args = {
    routes: [],
    look: "slate",
    mode: "light",
    width: 1440,
    out: "",
    state: "",
    clicks: [],
    origin: DEFAULT_ORIGIN,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (!flag.startsWith("--")) continue;
    if (next === undefined) fail(`Missing value for ${flag}`);

    switch (flag) {
      case "--routes":
        args.routes = next
          .split(",")
          .map((item) => item.trim().replace(/^\/+/, ""))
          .filter(Boolean);
        i += 1;
        break;
      case "--look":
        args.look = next.trim();
        i += 1;
        break;
      case "--mode":
        args.mode = next.trim();
        i += 1;
        break;
      case "--width":
        args.width = Number.parseInt(next, 10);
        i += 1;
        break;
      case "--out":
        args.out = next.trim();
        i += 1;
        break;
      case "--state":
        args.state = next.trim();
        i += 1;
        break;
      case "--click":
        args.clicks.push(next);
        i += 1;
        break;
      case "--origin":
        args.origin = next.trim().replace(/\/+$/, "");
        i += 1;
        break;
      default:
        fail(`Unknown option: ${flag}`);
    }
  }

  if (args.routes.length === 0) {
    fail("Pass --routes with one or more comma-separated routes.");
  }
  if (!VALID_LOOKS.has(args.look)) {
    fail(
      `Invalid --look "${args.look}". Expected: ${[...VALID_LOOKS].join(", ")}`,
    );
  }
  if (!VALID_MODES.has(args.mode)) {
    fail(`Invalid --mode "${args.mode}". Expected: light, dark`);
  }
  if (!Number.isFinite(args.width) || args.width <= 0) {
    fail(`Invalid --width "${args.width}".`);
  }
  if (!args.out) {
    fail("Pass --out <directory>.");
  }

  const parsedOrigin = new URL(args.origin);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(parsedOrigin.hostname)) {
    fail("ui-probe only runs against a local development origin.");
  }

  return args;
}

function readAdminPassword() {
  let raw;
  try {
    raw = readFileSync(PASSWORD_FILE, "utf8");
  } catch (error) {
    fail(
      `Unable to read credentials file at ${PASSWORD_FILE}: ${error.message}`,
    );
  }
  const parsed = JSON.parse(raw);
  if (typeof parsed?.password !== "string" || !parsed.password) {
    fail(
      `Credentials file at ${PASSWORD_FILE} is missing a "password" string.`,
    );
  }
  return parsed.password;
}

function resolveClickLocator(page, spec) {
  if (!spec.startsWith("role=")) {
    return page.locator(spec).first();
  }
  if (spec.includes("[")) {
    return page.locator(spec).first();
  }
  const rest = spec.slice("role=".length);
  const eqIdx = rest.indexOf("=");
  const colonIdx = rest.indexOf(":");
  const sepIdx =
    eqIdx !== -1 && colonIdx !== -1
      ? Math.min(eqIdx, colonIdx)
      : Math.max(eqIdx, colonIdx);
  if (sepIdx !== -1) {
    const role = rest.slice(0, sepIdx).trim();
    const name = rest.slice(sepIdx + 1).trim();
    return page.getByRole(role, { name }).first();
  }
  return page.getByRole(rest.trim()).first();
}

async function signIn(page, origin, password) {
  await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
  const emailInput = page.getByLabel(/email/i);
  await emailInput.waitFor({ state: "visible", timeout: 15000 });
  await emailInput.fill(ADMIN_EMAIL);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();

  const orgOption = page.getByText(ORG_NAME).first();
  try {
    await orgOption.waitFor({ state: "visible", timeout: 10000 });
    await orgOption.click();
    await page.waitForTimeout(1500);
  } catch {
    // If the account already bound a single organization, the login redirect
    // lands directly inside the workspace without showing the picker.
    await page.waitForTimeout(1000);
  }
}

async function applyLookAndMode(page, look, mode) {
  await page.evaluate(
    ({ targetLook, targetMode }) => {
      const root = document.documentElement;
      if (targetLook === "slate") {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = targetLook;
      }
      root.classList.toggle("dark", targetMode === "dark");
      try {
        localStorage.setItem("slateops-org-theme", targetLook);
        localStorage.setItem("slateops-theme", targetMode);
      } catch {
        // Ignore storage restrictions.
      }
    },
    { targetLook: look, targetMode: mode },
  );
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}

async function probeRoute(page, { route, look, mode }) {
  return page.evaluate(
    ({ currentRoute, currentLook, currentMode }) => {
      const TOKEN_NAMES = [
        "--surface-sunken",
        "--surface",
        "--surface-raised",
        "--surface-overlay",
        "--ground",
        "--radius",
        "--radius-container",
        "--radius-overlay",
        "--radius-min",
      ];
      const COLOR_TOKEN_NAMES = [
        "--surface-sunken",
        "--surface",
        "--surface-raised",
        "--surface-overlay",
        "--ground",
      ];
      const RADIUS_TOKEN_NAMES = [
        "--radius",
        "--radius-container",
        "--radius-overlay",
        "--radius-min",
      ];
      const NON_SURFACE_TAGS = new Set([
        "input",
        "textarea",
        "select",
        "button",
        "a",
        "label",
        "span",
        "p",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "strong",
        "em",
        "b",
        "i",
        "small",
        "code",
        "pre",
        "kbd",
        "option",
      ]);
      const NON_SURFACE_ROLES = new Set([
        "button",
        "textbox",
        "combobox",
        "listbox",
        "option",
        "menuitem",
        "tab",
        "switch",
        "checkbox",
        "radio",
        "link",
      ]);
      const SKIP_TAGS = new Set([
        "html",
        "head",
        "meta",
        "link",
        "style",
        "script",
        "noscript",
        "template",
        "nextjs-portal",
        "svg",
        "canvas",
      ]);

      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });

      function parseCssColor(rawColor) {
        if (!rawColor || rawColor === "transparent" || rawColor === "none") {
          return { r: 0, g: 0, b: 0, a: 0 };
        }
        const trimmed = rawColor.trim();
        const rgbMatch = trimmed.match(
          /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:[,/\s]+([0-9.%]+))?\s*\)$/i,
        );
        if (rgbMatch) {
          let a = 1;
          if (rgbMatch[4] !== undefined) {
            a = rgbMatch[4].endsWith("%")
              ? Number.parseFloat(rgbMatch[4]) / 100
              : Number.parseFloat(rgbMatch[4]);
          }
          return {
            r: Number.parseFloat(rgbMatch[1]),
            g: Number.parseFloat(rgbMatch[2]),
            b: Number.parseFloat(rgbMatch[3]),
            a,
          };
        }
        const srgbMatch = trimmed.match(
          /^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.%]+))?\s*\)$/i,
        );
        if (srgbMatch) {
          let a = 1;
          if (srgbMatch[4] !== undefined) {
            a = srgbMatch[4].endsWith("%")
              ? Number.parseFloat(srgbMatch[4]) / 100
              : Number.parseFloat(srgbMatch[4]);
          }
          return {
            r: Number.parseFloat(srgbMatch[1]) * 255,
            g: Number.parseFloat(srgbMatch[2]) * 255,
            b: Number.parseFloat(srgbMatch[3]) * 255,
            a,
          };
        }
        if (!ctx) return { r: 0, g: 0, b: 0, a: 0 };
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "#000000";
        ctx.fillStyle = trimmed;
        ctx.fillRect(0, 0, 1, 1);
        const data = ctx.getImageData(0, 0, 1, 1).data;
        return { r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
      }

      function compositeOver(fg, bg) {
        if (fg.a >= 0.999) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
        if (fg.a <= 0.001) return bg;
        const a = fg.a + bg.a * (1 - fg.a);
        if (a <= 0.001) return { r: 0, g: 0, b: 0, a: 0 };
        return {
          r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
          g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
          b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
          a,
        };
      }

      function formatRgba(c) {
        const r = Math.round(c.r);
        const g = Math.round(c.g);
        const b = Math.round(c.b);
        if (c.a >= 0.999) return `rgb(${r}, ${g}, ${b})`;
        return `rgba(${r}, ${g}, ${b}, ${Number(c.a.toFixed(3))})`;
      }

      function colorsClose(c1, c2, tolerance = 1.5) {
        return (
          Math.abs(c1.r - c2.r) <= tolerance &&
          Math.abs(c1.g - c2.g) <= tolerance &&
          Math.abs(c1.b - c2.b) <= tolerance &&
          Math.abs(c1.a - c2.a) <= 0.02
        );
      }

      function srgbToLinear(channel) {
        const v = Math.max(0, Math.min(255, channel)) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      }

      function relativeLuminance(c) {
        return (
          0.2126 * srgbToLinear(c.r) +
          0.7152 * srgbToLinear(c.g) +
          0.0722 * srgbToLinear(c.b)
        );
      }

      function luminanceRatio(l1, l2) {
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }

      function splitTopLevelCommas(input) {
        const parts = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < input.length; i += 1) {
          const ch = input[i];
          if (ch === "(") depth += 1;
          else if (ch === ")" && depth > 0) depth -= 1;
          else if (ch === "," && depth === 0) {
            parts.push(input.slice(start, i).trim());
            start = i + 1;
          }
        }
        const tail = input.slice(start).trim();
        if (tail) parts.push(tail);
        return parts;
      }

      function parseBoxShadows(boxShadowValue) {
        if (!boxShadowValue || boxShadowValue === "none") return [];
        const layers = splitTopLevelCommas(boxShadowValue);
        const visible = [];
        for (const layer of layers) {
          const isInset = /\binset\b/i.test(layer);
          const colorMatch = layer.match(
            /(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\([^)]*\)|#[0-9a-f]{3,8}\b/i,
          );
          const colorStr = colorMatch ? colorMatch[0] : "rgb(0, 0, 0)";
          const color = parseCssColor(colorStr);
          const withoutColor = layer
            .replace(colorStr, "")
            .replace(/\binset\b/gi, "")
            .trim();
          const lengths = withoutColor
            .split(/\s+/)
            .filter(Boolean)
            .map((token) => Number.parseFloat(token) || 0);
          const offsetX = lengths[0] ?? 0;
          const offsetY = lengths[1] ?? 0;
          const blur = lengths[2] ?? 0;
          const spread = lengths[3] ?? 0;

          if (color.a <= 0.001) continue;
          if (offsetX === 0 && offsetY === 0 && blur === 0 && spread === 0) {
            continue;
          }
          visible.push({
            raw: layer,
            inset: isInset,
            offsetX,
            offsetY,
            blur,
            spread,
            color: formatRgba(color),
            alpha: Number(color.a.toFixed(3)),
            luminance: Number(relativeLuminance(color).toFixed(4)),
          });
        }
        return visible;
      }

      function parseRadii(cs, rect) {
        const cap = (value) => {
          const n = Number.parseFloat(value) || 0;
          if (n <= 0) return 0;
          const limit = Math.min(rect.width / 2, rect.height / 2);
          return n > 500 && limit > 0 ? limit : n;
        };
        const tl = cap(cs.borderTopLeftRadius);
        const tr = cap(cs.borderTopRightRadius);
        const br = cap(cs.borderBottomRightRadius);
        const bl = cap(cs.borderBottomLeftRadius);
        return {
          tl: Number(tl.toFixed(2)),
          tr: Number(tr.toFixed(2)),
          br: Number(br.toFixed(2)),
          bl: Number(bl.toFixed(2)),
          max: Number(Math.max(tl, tr, br, bl).toFixed(2)),
        };
      }

      function resolvePageTokens() {
        const rootStyle = getComputedStyle(document.documentElement);
        const raw = {};
        for (const name of TOKEN_NAMES) {
          raw[name] = rootStyle.getPropertyValue(name).trim();
        }
        const probe = document.createElement("div");
        probe.style.position = "fixed";
        probe.style.visibility = "hidden";
        probe.style.pointerEvents = "none";
        document.body.appendChild(probe);

        const colors = {};
        const colorObjects = {};
        const radiiPx = {};
        try {
          for (const name of COLOR_TOKEN_NAMES) {
            probe.style.backgroundColor = `var(${name})`;
            const computed = getComputedStyle(probe).backgroundColor;
            const parsed = parseCssColor(computed);
            colors[name] = formatRgba(parsed);
            colorObjects[name] = parsed;
          }
          for (const name of RADIUS_TOKEN_NAMES) {
            probe.style.borderTopLeftRadius = `var(${name})`;
            const computed = getComputedStyle(probe).borderTopLeftRadius;
            radiiPx[name] = Number(
              (Number.parseFloat(computed) || 0).toFixed(2),
            );
          }
        } finally {
          probe.remove();
        }
        return { raw, colors, colorObjects, radiiPx };
      }

      function effectiveBgAt(el, fallbackColor) {
        const layers = [];
        let cursor = el;
        while (cursor) {
          const cs = getComputedStyle(cursor);
          const bg = parseCssColor(cs.backgroundColor);
          if (bg.a > 0.001) {
            layers.push({ el: cursor, bg, cs });
            if (bg.a >= 0.999) break;
          }
          cursor = cursor.parentElement;
        }
        let acc = fallbackColor;
        for (let i = layers.length - 1; i >= 0; i -= 1) {
          acc = compositeOver(layers[i].bg, acc);
        }
        return { color: acc, topLayer: layers[0] ?? null };
      }

      function findNearestPaintedAncestor(el, groundColor) {
        let cursor = el.parentElement;
        while (cursor) {
          const cs = getComputedStyle(cursor);
          const bg = parseCssColor(cs.backgroundColor);
          if (bg.a > 0.001) {
            const effective = effectiveBgAt(cursor, groundColor).color;
            return { el: cursor, color: effective, cs };
          }
          cursor = cursor.parentElement;
        }
        return {
          el: document.documentElement,
          color: groundColor,
          cs: getComputedStyle(document.documentElement),
        };
      }

      function isOffGridValue(val) {
        if (!Number.isFinite(val)) return false;
        const abs = Math.abs(val);
        if (abs <= 2) return false;
        const remainder = abs % 4;
        return remainder > 0.25 && Math.abs(4 - remainder) > 0.25;
      }

      function round2(n) {
        return Number(n.toFixed(2));
      }

      const tokens = resolvePageTokens();
      const groundColor = tokens.colorObjects["--ground"];
      const sunkenColor = tokens.colorObjects["--surface-sunken"];
      const radiusMin = tokens.radiiPx["--radius-min"] ?? 0;

      const elements = [];
      const allElements = document.body
        ? Array.from(document.body.querySelectorAll("*"))
        : [];

      for (const el of allElements) {
        const tag = el.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) continue;
        if (el instanceof SVGElement) continue;
        if (el.closest("nextjs-portal")) continue;

        const cs = getComputedStyle(el);
        if (
          cs.display === "none" ||
          cs.visibility === "hidden" ||
          Number.parseFloat(cs.opacity) === 0
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;

        const ownBgParsed = parseCssColor(cs.backgroundColor);
        const paintedParent = findNearestPaintedAncestor(el, groundColor);
        const effectiveOwnBg =
          ownBgParsed.a > 0.001
            ? compositeOver(ownBgParsed, paintedParent.color)
            : paintedParent.color;

        const hasOwnBg =
          ownBgParsed.a > 0.001 &&
          !colorsClose(effectiveOwnBg, paintedParent.color);

        const borderWidth = {
          top: round2(Number.parseFloat(cs.borderTopWidth) || 0),
          right: round2(Number.parseFloat(cs.borderRightWidth) || 0),
          bottom: round2(Number.parseFloat(cs.borderBottomWidth) || 0),
          left: round2(Number.parseFloat(cs.borderLeftWidth) || 0),
        };
        borderWidth.max = round2(
          Math.max(
            borderWidth.top,
            borderWidth.right,
            borderWidth.bottom,
            borderWidth.left,
          ),
        );

        const borderRadius = parseRadii(cs, rect);
        const hasBorderAndRadius = borderWidth.max > 0 && borderRadius.max > 0;

        if (!hasOwnBg && !hasBorderAndRadius) continue;

        const ownLuminance = relativeLuminance(effectiveOwnBg);
        const parentLuminance = relativeLuminance(paintedParent.color);
        const lumRatio = luminanceRatio(ownLuminance, parentLuminance);

        const visibleBoxShadowLayers = parseBoxShadows(cs.boxShadow);
        const outerLayers = visibleBoxShadowLayers.filter(
          (layer) => !layer.inset,
        );
        const insetLayers = visibleBoxShadowLayers.filter(
          (layer) => layer.inset,
        );
        const hasInsetHighlight = insetLayers.some(
          (layer) =>
            layer.offsetY >= 0 &&
            layer.offsetY <= 2 &&
            layer.blur <= 1 &&
            layer.luminance >= 0.5,
        );

        const parentEl = el.parentElement;
        let parentRadius = { tl: 0, tr: 0, br: 0, bl: 0, max: 0 };
        let parentBorderMax = 0;
        let inset = null;
        let cornerChecks = [];

        if (parentEl && parentEl.tagName.toLowerCase() !== "html") {
          const parentCs = getComputedStyle(parentEl);
          const parentRect = parentEl.getBoundingClientRect();
          parentRadius = parseRadii(parentCs, parentRect);
          const pbTop = Number.parseFloat(parentCs.borderTopWidth) || 0;
          const pbRight = Number.parseFloat(parentCs.borderRightWidth) || 0;
          const pbBottom = Number.parseFloat(parentCs.borderBottomWidth) || 0;
          const pbLeft = Number.parseFloat(parentCs.borderLeftWidth) || 0;
          parentBorderMax = Math.max(pbTop, pbRight, pbBottom, pbLeft);

          const dLeft = rect.left - (parentRect.left + pbLeft);
          const dTop = rect.top - (parentRect.top + pbTop);
          const dRight = parentRect.right - pbRight - rect.right;
          const dBottom = parentRect.bottom - pbBottom - rect.bottom;

          const corners = [
            {
              corner: "tl",
              cornerInset: Math.max(dTop, dLeft),
              childR: borderRadius.tl,
              parentR: parentRadius.tl,
              parentBorder: Math.max(pbTop, pbLeft),
            },
            {
              corner: "tr",
              cornerInset: Math.max(dTop, dRight),
              childR: borderRadius.tr,
              parentR: parentRadius.tr,
              parentBorder: Math.max(pbTop, pbRight),
            },
            {
              corner: "br",
              cornerInset: Math.max(dBottom, dRight),
              childR: borderRadius.br,
              parentR: parentRadius.br,
              parentBorder: Math.max(pbBottom, pbRight),
            },
            {
              corner: "bl",
              cornerInset: Math.max(dBottom, dLeft),
              childR: borderRadius.bl,
              parentR: parentRadius.bl,
              parentBorder: Math.max(pbBottom, pbLeft),
            },
          ];

          const nonNegative = corners
            .map((c) => c.cornerInset)
            .filter((val) => val >= -0.5);
          if (nonNegative.length > 0) {
            inset = round2(Math.max(0, Math.min(...nonNegative)));
          } else {
            inset = round2(Math.min(...corners.map((c) => c.cornerInset)));
          }
          cornerChecks = corners;
        }

        const padding = {
          top: round2(Number.parseFloat(cs.paddingTop) || 0),
          right: round2(Number.parseFloat(cs.paddingRight) || 0),
          bottom: round2(Number.parseFloat(cs.paddingBottom) || 0),
          left: round2(Number.parseFloat(cs.paddingLeft) || 0),
        };
        const margin = {
          top: round2(Number.parseFloat(cs.marginTop) || 0),
          right: round2(Number.parseFloat(cs.marginRight) || 0),
          bottom: round2(Number.parseFloat(cs.marginBottom) || 0),
          left: round2(Number.parseFloat(cs.marginLeft) || 0),
        };
        const gap = {
          row:
            cs.rowGap === "normal"
              ? null
              : round2(Number.parseFloat(cs.rowGap) || 0),
          column:
            cs.columnGap === "normal"
              ? null
              : round2(Number.parseFloat(cs.columnGap) || 0),
        };
        const minHeight =
          cs.minHeight === "auto"
            ? null
            : round2(Number.parseFloat(cs.minHeight) || 0);

        const role = el.getAttribute("role");
        const isInputButtonText =
          NON_SURFACE_TAGS.has(tag) ||
          (role !== null && NON_SURFACE_ROLES.has(role)) ||
          el.isContentEditable;
        const isCardPanelSized = rect.width > 120 && rect.height > 48;
        const isSunkenBg =
          ownBgParsed.a > 0.95 && colorsClose(effectiveOwnBg, sunkenColor);
        const isWellShadow =
          insetLayers.length > 0 &&
          outerLayers.length === 0 &&
          !hasInsetHighlight;

        const flags = [];
        const flagDetails = {};

        // 1. flat-surface
        if (
          (hasBorderAndRadius || (hasOwnBg && lumRatio >= 1.02)) &&
          !isInputButtonText &&
          visibleBoxShadowLayers.length === 0 &&
          isCardPanelSized
        ) {
          flags.push("flat-surface");
          flagDetails["flat-surface"] = {
            lumRatio: round2(lumRatio),
            hasBorderAndRadius,
          };
        }

        // 2. thin-depth
        if (
          visibleBoxShadowLayers.length > 0 &&
          outerLayers.length < 2 &&
          !hasInsetHighlight &&
          isCardPanelSized &&
          !isInputButtonText &&
          !(isSunkenBg && isWellShadow)
        ) {
          flags.push("thin-depth");
          flagDetails["thin-depth"] = {
            outerLayers: outerLayers.length,
            hasInsetHighlight,
            totalLayers: visibleBoxShadowLayers.length,
          };
        }

        // 3. well-no-inset
        if (isSunkenBg && insetLayers.length === 0) {
          flags.push("well-no-inset");
          flagDetails["well-no-inset"] = {
            ownBg: formatRgba(effectiveOwnBg),
          };
        }

        // 4. radius-mismatch
        const mismatchedCorners = [];
        for (const check of cornerChecks) {
          const ci = Math.max(0, check.cornerInset);
          if (check.parentR <= 0) continue;
          if (check.cornerInset < -0.5 || ci >= check.parentR) continue;
          const expected = Math.max(
            radiusMin,
            check.parentR - ci - check.parentBorder,
          );
          const diff = Math.abs(check.childR - expected);
          if (diff > 0.75) {
            mismatchedCorners.push({
              corner: check.corner,
              childR: round2(check.childR),
              expected: round2(expected),
              parentR: round2(check.parentR),
              inset: round2(ci),
              parentBorder: round2(check.parentBorder),
              diff: round2(diff),
            });
          }
        }
        if (mismatchedCorners.length > 0) {
          flags.push("radius-mismatch");
          flagDetails["radius-mismatch"] = mismatchedCorners;
        }

        // 5. off-grid
        const isIcon =
          el.getAttribute("aria-hidden") === "true" &&
          rect.width <= 24 &&
          rect.height <= 24;
        if (!isIcon && rect.height > 24) {
          const offGridProps = [];
          const spacingChecks = [
            ["padding-top", padding.top],
            ["padding-right", padding.right],
            ["padding-bottom", padding.bottom],
            ["padding-left", padding.left],
            ["margin-top", margin.top],
            ["margin-right", margin.right],
            ["margin-bottom", margin.bottom],
            ["margin-left", margin.left],
            ["row-gap", gap.row],
            ["column-gap", gap.column],
            ["min-height", minHeight],
          ];
          // Check height only when it is not obviously auto-sized multi-line
          // flow content (single-line controls / fixed bars / compact surfaces)
          // or when min-height is unset and element has explicit height-like role.
          const hasBlockFlowChildren = Array.from(el.children).some((child) => {
            const d = getComputedStyle(child).display;
            return d === "block" || d === "flex" || d === "grid";
          });
          if (!hasBlockFlowChildren && el.children.length <= 2) {
            spacingChecks.push(["height", round2(rect.height)]);
          }
          for (const [prop, val] of spacingChecks) {
            if (val !== null && isOffGridValue(val)) {
              offGridProps.push({ prop, value: val });
            }
          }
          if (offGridProps.length > 0) {
            flags.push("off-grid");
            flagDetails["off-grid"] = offGridProps;
          }
        }

        // 6. tier-inversion (dark mode only)
        if (currentMode === "dark") {
          const parentTag = paintedParent.el.tagName.toLowerCase();
          const parentSkin = paintedParent.el.getAttribute("data-skin");
          const parentIsPageGround =
            parentTag === "html" ||
            parentTag === "body" ||
            parentSkin === "page" ||
            colorsClose(paintedParent.color, groundColor);
          const parentRect = paintedParent.el.getBoundingClientRect();
          const parentIsCardPanel =
            !parentIsPageGround &&
            parentRect.width > 120 &&
            parentRect.height > 48;

          const isRecessedWell = isSunkenBg || isWellShadow;
          const isBadgeOrChip =
            el.getAttribute("data-slot") === "badge" ||
            (rect.height <= 28 && rect.width <= 140);

          if (isRecessedWell) {
            if (ownLuminance > parentLuminance + 0.0005) {
              flags.push("tier-inversion");
              flagDetails["tier-inversion"] = {
                reason: "recessed-well-lighter-than-parent",
                ownLuminance: Number(ownLuminance.toFixed(4)),
                parentLuminance: Number(parentLuminance.toFixed(4)),
              };
            }
          } else if (
            parentIsCardPanel &&
            !isInputButtonText &&
            !isBadgeOrChip &&
            rect.width > 48 &&
            rect.height > 24 &&
            ownLuminance <= parentLuminance + 0.0001
          ) {
            flags.push("tier-inversion");
            flagDetails["tier-inversion"] = {
              reason: "nested-surface-not-lighter-than-parent",
              ownLuminance: Number(ownLuminance.toFixed(4)),
              parentLuminance: Number(parentLuminance.toFixed(4)),
            };
          }
        }

        const classes =
          typeof el.className === "string"
            ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 6)
            : [];

        elements.push({
          tag,
          dataSlot: el.getAttribute("data-slot") || null,
          classes,
          route: currentRoute,
          boundingBox: {
            x: round2(rect.x),
            y: round2(rect.y),
            width: round2(rect.width),
            height: round2(rect.height),
          },
          ownBg: formatRgba(effectiveOwnBg),
          paintedParentBg: formatRgba(paintedParent.color),
          ownLuminance: Number(ownLuminance.toFixed(4)),
          paintedParentLuminance: Number(parentLuminance.toFixed(4)),
          luminanceRatio: round2(lumRatio),
          visibleBoxShadowLayers,
          borderRadius,
          parentRadius,
          parentBorderWidth: round2(parentBorderMax),
          inset,
          borderWidth,
          padding,
          margin,
          gap,
          height: round2(rect.height),
          minHeight,
          flags,
          flagDetails,
        });
      }

      return {
        route: currentRoute,
        look: currentLook,
        mode: currentMode,
        url: window.location.href,
        tokens: {
          raw: tokens.raw,
          colors: tokens.colors,
          radiiPx: tokens.radiiPx,
        },
        surfaceCount: elements.length,
        elements,
      };
    },
    { currentRoute: route, currentLook: look, currentMode: mode },
  );
}

function formatTarget(el) {
  const slot = el.dataSlot ? `[data-slot="${el.dataSlot}"]` : "";
  const cls = el.classes.length > 0 ? ` .${el.classes.join(".")}` : "";
  return `${el.tag}${slot}${cls}`;
}

function formatFlagNote(flag, el) {
  const detail = el.flagDetails?.[flag];
  if (!detail) return "";
  if (flag === "flat-surface") {
    return `lumRatio=${detail.lumRatio}, border+radius=${detail.hasBorderAndRadius}, bg=${el.ownBg}, parent=${el.paintedParentBg}`;
  }
  if (flag === "thin-depth") {
    return `outer=${detail.outerLayers}, insetHighlight=${detail.hasInsetHighlight}`;
  }
  if (flag === "well-no-inset") {
    return `bg=${detail.ownBg}`;
  }
  if (flag === "radius-mismatch") {
    return detail
      .map(
        (d) =>
          `${d.corner}: ${d.childR}px != ${d.expected}px (parent=${d.parentR}, inset=${d.inset}, border=${d.parentBorder})`,
      )
      .join("; ");
  }
  if (flag === "off-grid") {
    return detail.map((d) => `${d.prop}=${d.value}px`).join(", ");
  }
  if (flag === "tier-inversion") {
    return `${detail.reason} (own=${detail.ownLuminance}, parent=${detail.parentLuminance})`;
  }
  return "";
}

function scoreOffender(flag, el) {
  const area = el.boundingBox.width * el.boundingBox.height;
  if (flag === "radius-mismatch") {
    const maxDiff = Math.max(
      ...(el.flagDetails?.[flag] ?? []).map((d) => d.diff),
      0,
    );
    return maxDiff * 100000 + area;
  }
  if (flag === "off-grid") {
    return (el.flagDetails?.[flag]?.length ?? 1) * 100000 + area;
  }
  return area;
}

function buildSummaryMarkdown(reports, meta) {
  const FLAGS = [
    "flat-surface",
    "thin-depth",
    "well-no-inset",
    "radius-mismatch",
    "off-grid",
    "tier-inversion",
  ];
  const lines = [
    `# UI Probe Summary`,
    ``,
    `- Look: \`${meta.look}\``,
    `- Mode: \`${meta.mode}\``,
    `- Width: \`${meta.width}\``,
    ...(meta.state ? [`- State: \`${meta.state}\``] : []),
    `- Routes: ${reports.map((r) => `\`${r.route}\``).join(", ")}`,
    ``,
    `## Flag Counts by Route`,
    ``,
    `| Route | Surfaces | ${FLAGS.join(" | ")} |`,
    `| --- | ---: | ${FLAGS.map(() => "---:").join(" | ")} |`,
  ];

  const allOffenders = Object.fromEntries(FLAGS.map((flag) => [flag, []]));

  for (const report of reports) {
    const counts = Object.fromEntries(FLAGS.map((flag) => [flag, 0]));
    for (const el of report.elements) {
      for (const flag of el.flags) {
        counts[flag] = (counts[flag] ?? 0) + 1;
        if (allOffenders[flag]) {
          allOffenders[flag].push(el);
        }
      }
    }
    lines.push(
      `| ${report.route} | ${report.surfaceCount} | ${FLAGS.map((f) => counts[f]).join(" | ")} |`,
    );
  }

  for (const flag of FLAGS) {
    const list = allOffenders[flag]
      .slice()
      .sort((a, b) => scoreOffender(flag, b) - scoreOffender(flag, a))
      .slice(0, 25);

    lines.push(``, `## ${flag} (top ${list.length})`, ``);
    if (list.length === 0) {
      lines.push(`No offenders.`);
      continue;
    }
    for (let idx = 0; idx < list.length; idx += 1) {
      const el = list[idx];
      const size = `${Math.round(el.boundingBox.width)}x${Math.round(el.boundingBox.height)}`;
      const note = formatFlagNote(flag, el);
      lines.push(
        `${idx + 1}. \`${el.route}\` \`${formatTarget(el)}\` (${size})${note ? ` — ${note}` : ""}`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const password = readAdminPassword();
  mkdirSync(args.out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const reports = [];

  try {
    const context = await browser.newContext({
      viewport: { width: args.width, height: 900 },
      colorScheme: args.mode,
    });
    const page = await context.newPage();

    await signIn(page, args.origin, password);

    for (const route of args.routes) {
      const targetUrl = `${args.origin}/${route}`;
      await page.goto(targetUrl, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      await applyLookAndMode(page, args.look, args.mode);

      for (const clickSpec of args.clicks) {
        await resolveClickLocator(page, clickSpec).click();
        await page.waitForTimeout(400);
        await applyLookAndMode(page, args.look, args.mode);
      }

      const report = await probeRoute(page, {
        route,
        look: args.look,
        mode: args.mode,
      });
      reports.push(report);

      const safeRoute = route.replaceAll("/", "_");
      const suffix = args.state ? `-${args.state}` : "";
      const jsonPath = path.join(
        args.out,
        `${safeRoute}-${args.look}-${args.mode}-${args.width}${suffix}.json`,
      );
      writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
      console.log(`Wrote ${jsonPath} (${report.surfaceCount} surfaces)`);
    }

    const summaryPath = path.join(args.out, "summary.md");
    writeFileSync(summaryPath, buildSummaryMarkdown(reports, args), "utf8");
    console.log(`Wrote ${summaryPath}`);
  } finally {
    await browser.close();
  }
}

await main();
