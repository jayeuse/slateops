import { expect, test } from "@playwright/test";
import type { OpenViewSavedView } from "../../../src/components/systems/openview/adapters/views-api";
import {
  emptyPresentation,
  withSavedView,
} from "../../../src/components/systems/openview/domain/server-view-draft";
import { emptyQuery } from "../../helpers/query-definitions";

const moduleId = "00000000-0000-4000-8000-0000000000d1";
const otherModuleId = "00000000-0000-4000-8000-0000000000d2";

function view(
  id: string,
  patch: Partial<OpenViewSavedView> = {},
): OpenViewSavedView {
  return {
    id,
    moduleId,
    name: `View ${id}`,
    isDefault: false,
    definition: emptyQuery({}),
    presentation: emptyPresentation([]),
    revision: 1,
    isDeleted: false,
    canEdit: true,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
    ...patch,
  };
}

const workspace = { moduleId, fields: ["kept"], views: [view("a"), view("b")] };

test("a newer version replaces its view once, and the rest of the module stays", () => {
  const newer = view("a", { revision: 2, isDeleted: true });
  const next = withSavedView(workspace, newer);
  expect(next?.views.map((item) => [item.id, item.revision])).toEqual([
    ["b", 1],
    ["a", 2],
  ]);
  expect(next?.views[1]).toBe(newer);
  expect(next?.fields).toBe(workspace.fields);
  // The list that the screen still shows is not changed in place.
  expect(workspace.views.map((item) => item.revision)).toEqual([1, 1]);
});

test("a new view joins the list", () => {
  expect(
    withSavedView(workspace, view("c"))?.views.map((item) => item.id),
  ).toEqual(["a", "b", "c"]);
});

test("a view of another module, or no open module, changes nothing", () => {
  const foreign = view("c", { moduleId: otherModuleId });
  expect(withSavedView(workspace, foreign)).toBe(workspace);
  expect(withSavedView(null, view("a"))).toBeNull();
});
