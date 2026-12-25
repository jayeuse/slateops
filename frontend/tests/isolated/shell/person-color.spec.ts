import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  PersonAvatar,
  personInitials,
} from "../../../src/components/person-avatar";
import {
  personColorIndex,
  personLineColor,
} from "../../../src/lib/person-color";

function mulberry32(seed: number) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicUuid(next: () => number): string {
  const hex = Array.from({ length: 32 }, () =>
    Math.floor(next() * 16).toString(16),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Break: if color comes from the name, renaming changes a person's color and
// two people named "Maria Santos" collide; if the hash clusters, one color
// swamps the team; if initials vary by call site, names disagree across pages.

test("an account keeps its color across renames and two accounts with the same name differ", () => {
  const firstId = "00000000-0000-4000-8000-000000000101";
  const secondId = "00000000-0000-4000-8000-000000000102";

  const beforeRename = personColorIndex(firstId);
  expect(personInitials("Maria Santos")).toBe("MS");
  expect(personInitials("Clara Diaz")).toBe("CD");
  expect(personColorIndex(firstId)).toBe(beforeRename);
  expect(personLineColor(firstId)).toBe(`var(--person-${beforeRename}-line)`);
  expect(personColorIndex(firstId)).toBeGreaterThanOrEqual(1);
  expect(personColorIndex(firstId)).toBeLessThanOrEqual(8);
  expect(personColorIndex(firstId.toUpperCase())).toBe(beforeRename);

  expect(personColorIndex(secondId)).not.toBe(beforeRename);
});

test("8,000 random account IDs spread between 10% and 15% per color", () => {
  const next = mulberry32(0x51a7e023);
  const counts = Array<number>(8).fill(0);
  for (let index = 0; index < 8_000; index += 1) {
    const color = personColorIndex(deterministicUuid(next));
    expect(color).toBeGreaterThanOrEqual(1);
    expect(color).toBeLessThanOrEqual(8);
    counts[color - 1] += 1;
  }
  for (const count of counts) {
    expect(count).toBeGreaterThanOrEqual(800);
    expect(count).toBeLessThanOrEqual(1_200);
  }
});

test("initials take the first letter of the first and last word and fall back to ?", () => {
  expect(personInitials("Marina De La Cruz")).toBe("MC");
  expect(personInitials("Nico Bautista")).toBe("NB");
  expect(personInitials("Avery")).toBe("A");
  expect(personInitials("   ")).toBe("?");
});

test("words that stand in for a missing name draw the neutral ? circle", () => {
  const icon = (name: string) =>
    renderToStaticMarkup(
      createElement(PersonAvatar, {
        id: "00000000-0000-4000-8000-000000000101",
        name,
        avatarUrl: null,
      }),
    );
  expect(icon("Maria Santos")).toMatch(/data-person-color="[1-8]".*>MS</);
  for (const name of [
    "Former member",
    "Author unavailable",
    "Loading author…",
    "Unavailable person",
    "",
  ])
    expect(icon(name), name).toMatch(/data-person-color="neutral".*>\?</);
});
