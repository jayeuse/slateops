import { expect, test } from "@playwright/test";
import { counted, countedWithCommas } from "../../../src/lib/counted";
import { boxesOverlap } from "../../../src/lib/sandbox/canvas-geometry";
import { isRecord, isUuidShaped } from "../../../src/lib/value-checks";

test("isUuidShaped takes 8-4-4-4-12 hex digits of any version and case, and nothing around them", () => {
  const id = "0197f3a2-1c4e-7b11-9d02-6f3e5a7b8c9d";
  const cases: [string, boolean][] = [
    [id, true],
    [id.toUpperCase(), true],
    ["00000000-0000-0000-0000-000000000000", true],
    [` ${id}`, false],
    [`${id}\n`, false],
    [id.replaceAll("-", ""), false],
    [id.replace("a", "g"), false],
    ["", false],
  ];
  for (const [value, expected] of cases)
    expect(isUuidShaped(value), JSON.stringify(value)).toBe(expected);
});

test("isRecord takes an object, and refuses a list, null and plain values", () => {
  expect([{}, { a: 1 }].map(isRecord)).toEqual([true, true]);
  expect([[], null, undefined, "text", 1, true].map(isRecord)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});

test("counted writes the number as it is, and countedWithCommas groups thousands", () => {
  const words = (count: number) => [
    counted(count, "row", "rows"),
    countedWithCommas(count, "row", "rows"),
  ];
  expect(words(0)).toEqual(["0 rows", "0 rows"]);
  expect(words(1)).toEqual(["1 row", "1 row"]);
  expect(words(1200)).toEqual(["1200 rows", "1,200 rows"]);
});

test("boxesOverlap needs shared area: boxes that only touch do not overlap", () => {
  const box = { x: 0, y: 0, width: 10, height: 10 };
  const at = (x: number, y: number) =>
    boxesOverlap(box, { x, y, width: 10, height: 10 });
  expect([at(0, 0), at(9, 9), at(-9, 9)]).toEqual([true, true, true]);
  expect([at(10, 0), at(0, 10), at(-10, 0), at(0, -10)]).toEqual([
    false,
    false,
    false,
    false,
  ]);
});
