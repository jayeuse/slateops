import { describe, expect, it } from "vitest";

// WCAG 2.2 AA guard: computed contrast from the Slate tokens (R3 sections
// 1A/1B). Text pairs need 4.5:1, control borders and focus need 3:1.

function luminance(hex: string): number {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const f = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: string, b: string): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const LIGHT = {
  surface: "#f7f8fa",
  ground: "#eceef1",
  sunken: "#e2e5e9",
  ink: "#0f1115",
  muted: "#454d59",
  actionText: "#1d4ed8",
  flowText: "#0f766e",
  warnText: "#8a5300",
  dangerText: "#b42318",
  action: "#2563eb",
  actionInk: "#ffffff",
  flow: "#0f766e",
  flowInk: "#ffffff",
  warn: "#a36600",
  warnInk: "#ffffff",
  danger: "#d92d20",
  dangerInk: "#ffffff",
  flowTint: "#e7f5f3",
  warnTint: "#fcf2de",
  dangerTint: "#fef3f2",
  actionTint: "#eef3fe",
  controlEdge: "#7b8491",
  focus: "#2563eb",
};

const DARK = {
  surface: "#1b1b1b",
  ground: "#121212",
  sunken: "#0c0c0c",
  ink: "#ededed",
  muted: "#a6a6a6",
  actionText: "#8db6ff",
  flowText: "#5ed0bf",
  warnText: "#f6b870",
  dangerText: "#ff9c8f",
  action: "#6ea2ff",
  actionInk: "#0b1220",
  flowTint: "#0f2a27",
  warnTint: "#2b1d0c",
  dangerTint: "#331614",
  actionTint: "#17243b",
  controlEdge: "#6e6e6e",
  focus: "#6ea2ff",
};

describe("Slate contrast (WCAG AA)", () => {
  it("passes 4.5:1 for every text pair in Light", () => {
    expect(contrast(LIGHT.ink, LIGHT.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.muted, LIGHT.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.muted, LIGHT.sunken)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.actionText, LIGHT.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.flowText, LIGHT.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.warnText, LIGHT.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.dangerText, LIGHT.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.actionInk, LIGHT.action)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.flowInk, LIGHT.flow)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.warnInk, LIGHT.warn)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.dangerInk, LIGHT.danger)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.actionText, LIGHT.actionTint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.flowText, LIGHT.flowTint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.warnText, LIGHT.warnTint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(LIGHT.dangerText, LIGHT.dangerTint)).toBeGreaterThanOrEqual(4.5);
  });
  it("passes 4.5:1 for every text pair in Dark", () => {
    expect(contrast(DARK.ink, DARK.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.muted, DARK.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.muted, DARK.sunken)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.actionText, DARK.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.flowText, DARK.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.warnText, DARK.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.dangerText, DARK.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.actionInk, DARK.action)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.actionText, DARK.actionTint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.flowText, DARK.flowTint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.warnText, DARK.warnTint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK.dangerText, DARK.dangerTint)).toBeGreaterThanOrEqual(4.5);
  });
  it("passes 3:1 for borders and focus in both modes", () => {
    expect(contrast(LIGHT.controlEdge, LIGHT.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(LIGHT.focus, LIGHT.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(DARK.controlEdge, DARK.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(DARK.focus, DARK.surface)).toBeGreaterThanOrEqual(3);
  });
});
