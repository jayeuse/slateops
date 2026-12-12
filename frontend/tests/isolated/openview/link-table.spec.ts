import { expect, test } from "@playwright/test";
import {
  LINK_EXTRA_COLUMNS,
  linkCellText,
  linkDoneMessage,
  linkExtraFields,
  linkQueue,
  linkStopMessage,
} from "../../../src/components/systems/openview/domain/link-table";

const field = (id: string, type: string) => ({ id, type });

test("LK-T1 extra columns skip the title and unreadable types and stop at three", () => {
  const fields = [
    field("title", "text"),
    field("notes", "long_text"),
    field("link", "relationship"),
    field("a", "number"),
    field("b", "date"),
    field("c", "select"),
    field("d", "user"),
  ];
  expect(linkExtraFields(fields, "title").map((item) => item.id)).toEqual([
    "a",
    "b",
    "c",
  ]);
  expect(LINK_EXTRA_COLUMNS).toBe(3);
});

test("LK-T2 a cell reads a value or a dash", () => {
  expect(linkCellText("  ")).toBe("—");
  expect(linkCellText("Dock 4")).toBe("Dock 4");
  expect(linkCellText(12)).toBe("12");
  expect(linkCellText(true)).toBe("Yes");
  expect(linkCellText(null)).toBe("—");
  expect(linkCellText(Number.NaN)).toBe("—");
});

test("LK-T3 the queue keeps the pick order and drops linked records", () => {
  expect(linkQueue(["c", "a", "b"], new Set(["a"]))).toEqual(["c", "b"]);
});

test("LK-T4 the messages name the count, the stop and the reason", () => {
  expect(linkDoneMessage(1, "Visits")).toBe("Linked in Visits.");
  expect(linkDoneMessage(3, "Visits")).toBe("Linked 3 records in Visits.");
  expect(
    linkStopMessage({ saved: 1, total: 3, title: "Visit 2", reason: "No." }),
  ).toBe("Linked 1 of 3. Visit 2 could not be linked: No.");
  expect(
    linkStopMessage({ saved: 0, total: 2, title: "Visit 1", reason: null }),
  ).toBe("Linked 0 of 2. Stopped at Visit 1.");
});
