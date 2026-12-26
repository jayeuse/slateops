import { expect, test } from "@playwright/test";
import {
  fromExport,
  needsMark,
} from "../../../src/components/systems/openview/domain/sheet-import";
import { serializeCsv } from "../../../src/lib/csv";

test("shared CSV serialization preserves quoted cells and neutralizes formulas", () => {
  expect(
    serializeCsv([
      ["Name", "Details", "Count"],
      ["José", 'A "quoted" value\nSecond line', 0],
      ["  =SUM(1,2)", "\t+CMD", null],
      ["-4", "@user", undefined],
    ]),
  ).toBe(
    [
      '"Name","Details","Count"',
      '"José","A ""quoted"" value\nSecond line","0"',
      '"\'  =SUM(1,2)","\'\t+CMD",""',
      '"\'-4","\'@user",""',
    ].join("\r\n"),
  );
});

// The same examples as backend/tests/audit/test_export_text.py.
test("the browser marks the same text as the server's exports", () => {
  for (const [text, written] of [
    ["=1+1", "'=1+1"],
    ["  -2", "'  -2"],
    ["\tcode", "'\tcode"],
    ["\rline", "'\rline"],
    ["\nline", "'\nline"],
    ["\x1f=x", "'\x1f=x"],
    ["\ufeff=1+1", "'\ufeff=1+1"],
    ["\ufeffplain", "\ufeffplain"],
    ["plain", "plain"],
  ])
    expect(serializeCsv([[text]]), JSON.stringify(text)).toBe(`"${written}"`);
});

test("the sheet import takes the mark off text that starts with a byte order mark", () => {
  expect(needsMark("\ufeff=x")).toBe(true);
  expect(fromExport("'\ufeff=x")).toBe("\ufeff=x");
  expect(needsMark("\ufeffplain")).toBe(false);
});
