import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  answeredCode,
  answeredHeaders,
  authMeBody,
  defaultOrganization,
  expect,
  test,
  type Locator,
  type Page,
  type Route,
  isEventStream,
} from "./helpers/test";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { keysetPageOf, keysetStart, pageOf } from "../helpers/pagination";
import { emptyWireQuery } from "../helpers/query-definitions";
import { wireField, wireRecord, wireView } from "../helpers/wire";
import { openedSheet } from "./helpers/settled";

const userId = "00000000-0000-4000-8000-000000000001";
const departmentId = "00000000-0000-4000-8000-000000000011";
const sourceModuleId = "00000000-0000-4000-8000-000000000010";
const targetModuleId = "00000000-0000-4000-8000-000000000020";
const viewId = "00000000-0000-4000-8000-000000000030";
const recordId = "00000000-0000-4000-8000-000000000040";
const targetRecordId = "00000000-0000-4000-8000-000000000050";
const sourceNameFieldId = "00000000-0000-4000-8000-000000000060";
const targetNameFieldId = "00000000-0000-4000-8000-000000000061";
const relationshipFieldId = "00000000-0000-4000-8000-000000000062";
const relationshipId = "00000000-0000-4000-8000-000000000070";
const handoverFieldId = "00000000-0000-4000-8000-000000000063";
const handoverRecordId = "00000000-0000-4000-8000-000000000051";
const handoverRelationshipId = "00000000-0000-4000-8000-000000000071";
const otherDepartmentId = "00000000-0000-4000-8000-000000000012";
const incomingFieldId = "00000000-0000-4000-8000-000000000064";
const incomingRelationshipId = "00000000-0000-4000-8000-000000000072";
const temporaryFieldId = "00000000-0000-4000-8000-000000000065";

type Relationship = {
  id: string;
  field_id: string;
  source_record_id: string;
  target_record_id: string;
  created_at: string;
  visibility: "available";
};

type WriteMode = "success" | "busy-committed" | "busy-not-committed";

type HarnessOptions = {
  initialLink?: boolean;
  createModes?: WriteMode[];
  deleteModes?: WriteMode[];
  failedRelationshipReads?: number;
  failedRelationshipReadStatus?: number;
  handoverLink?: boolean;
  /** Put the linked data source in a second department. */
  targetInOtherDepartment?: boolean;
  /** Add a link from a Service visit to the open record. */
  incomingLink?: boolean;
  /** Leave Service visits out of the readable data sources. */
  targetUnreadable?: boolean;
  incomingCount?: number;
  singleSource?: boolean;
  occupiedTarget?: boolean;
  targetCount?: number;
  /** One-based create calls the server refuses with a conflict. */
  refusedCreates?: number[];
  /** The link field holds at most one target. */
  singleTarget?: boolean;
  otherDepartmentOffPage?: boolean;
  targetSourceOffPage?: boolean;
  homeSourceOffPage?: boolean;
  pagedFields?: boolean;
  offPageSavedField?: boolean;
  temporaryFieldOffPage?: boolean;
};

function record(id: string, moduleId: string, name: string) {
  const fieldId =
    moduleId === sourceModuleId ? sourceNameFieldId : targetNameFieldId;
  return wireRecord({
    id,
    module_id: moduleId,
    data: { [fieldId]: name },
    created_at: "2026-09-30T08:00:00Z",
    updated_at: "2026-09-30T08:00:00Z",
    performed_by: userId,
  });
}

const sourceRecord = record(
  recordId,
  sourceModuleId,
  "Loading Bay service review",
);
const targetRecord = record(
  targetRecordId,
  targetModuleId,
  "Loading Bay follow-up visit",
);
const handoverRecord = record(
  handoverRecordId,
  targetModuleId,
  "Loading Bay handover visit",
);

function savedView() {
  return wireView({
    id: viewId,
    module_id: sourceModuleId,
    name: "Service requests",
    is_default: true,
    definition: emptyWireQuery({
      columns: [{ field_id: sourceNameFieldId, expected_type: "text" }],
    }),
    presentation: {
      version: 1,
      layout: "table",
      column_field_ids: [sourceNameFieldId],
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
      card_size: "comfortable",
      primary_field_id: sourceNameFieldId,
      secondary_field_id: null,
      group_by_field_id: null,
    },
    created_at: "2026-09-30T08:00:00Z",
    updated_at: "2026-09-30T08:00:00Z",
  });
}

function relationship(): Relationship {
  return {
    id: relationshipId,
    field_id: relationshipFieldId,
    source_record_id: recordId,
    target_record_id: targetRecordId,
    created_at: "2026-09-30T08:05:00Z",
    visibility: "available",
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function captureReviewState(page: Page, state: string, anchor: Locator) {
  if (process.env.PHASE_1_LINK_SCREENSHOTS !== "1") return;
  const directory = resolve(process.cwd(), "../.agent-runtime/phase-1-screens");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const viewport of [
    { width: 1440, height: 900, suffix: "1440x900" },
    { width: 390, height: 844, suffix: "390x844" },
  ]) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await anchor.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(directory, `record-link-${state}-${viewport.suffix}.png`),
    });
  }
}

async function installLinksApi(page: Page, options: HarnessOptions = {}) {
  await installOpenViewEventSource(page);
  const state = {
    relationshipRequests: [] as string[],
    targetRequests: [] as number[],
    recordWrites: [] as Record<string, unknown>[],
    recordQueries: [] as Record<string, unknown>[],
    links: [
      ...Array.from({ length: options.incomingCount ?? 0 }, (_, index) => ({
        ...relationship(),
        id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        field_id: incomingFieldId,
        source_record_id: handoverRecordId,
        target_record_id: recordId,
      })),
      ...(options.occupiedTarget
        ? [{ ...relationship(), source_record_id: handoverRecordId }]
        : []),
      ...(options.initialLink ? [relationship()] : []),
      ...(options.handoverLink
        ? [
            {
              ...relationship(),
              id: handoverRelationshipId,
              field_id: handoverFieldId,
              target_record_id: handoverRecordId,
            },
          ]
        : []),
      ...(options.incomingLink
        ? [
            {
              ...relationship(),
              id: incomingRelationshipId,
              field_id: incomingFieldId,
              source_record_id: handoverRecordId,
              target_record_id: recordId,
            },
          ]
        : []),
    ] as Relationship[],
    createCount: 0,
    deleteCount: 0,
    relationshipReads: 0,
    readFailuresRemaining: options.failedRelationshipReads ?? 0,
    holdNextRead: false,
    readStarted: deferred(),
    releaseRead: deferred(),
  };
  let currentSourceRecord: Omit<typeof sourceRecord, "data"> & {
    data: Record<string, unknown>;
  } = options.pagedFields
    ? {
        ...sourceRecord,
        data: {
          ...sourceRecord.data,
          [incomingFieldId]: "Preserve off-page value",
          ...(options.temporaryFieldOffPage
            ? { [temporaryFieldId]: "Temporary-only value" }
            : {}),
        },
      }
    : sourceRecord;
  const createModes = options.createModes ?? ["success"];
  const deleteModes = options.deleteModes ?? ["success"];

  await page.route("**/api/**", async (route: Route) => {
    if (isEventStream(route)) return route.fallback();
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.pathname === "/api/auth/session")
      return route.fulfill({
        json: {
          authenticated: true,
          user_id: userId,
          organization_id: defaultOrganization.org_id,
          setup_required: false,
          default_organization_blocked: null,
        },
      });
    if (url.pathname === "/api/auth/me")
      return route.fulfill({
        json: authMeBody({
          id: userId,
          role: "admin",
          access: [],
          default_organization_blocked: null,
        }),
      });
    if (url.pathname === "/api/departments")
      return route.fulfill({
        json: pageOf(
          [
            [departmentId, "Field service"],
            ...(!options.otherDepartmentOffPage
              ? [[otherDepartmentId, "Dispatch"]]
              : []),
          ].map(([id, name]) => ({
            id,
            department_name: name,
            created_at: "2026-09-30T08:00:00Z",
            updated_at: "2026-09-30T08:00:00Z",
            deleted_at: null,
            is_deleted: false,
            performed_by: userId,
          })),
          { limit: 100 },
        ),
      });
    if (url.pathname === `/api/departments/${otherDepartmentId}`)
      return route.fulfill({
        json: {
          id: otherDepartmentId,
          department_name: "Dispatch",
          created_at: "2026-09-30T08:00:00Z",
          updated_at: "2026-09-30T08:00:00Z",
          deleted_at: null,
          is_deleted: false,
          performed_by: userId,
        },
      });
    if (url.pathname === `/api/modules/${targetModuleId}`)
      return route.fulfill(
        options.targetUnreadable
          ? { status: 404, json: { detail: "Not found" } }
          : {
              json: {
                id: targetModuleId,
                module_name: "Service visits",
                department_id: options.targetInOtherDepartment
                  ? otherDepartmentId
                  : departmentId,
                title_field_id: targetNameFieldId,
                is_deleted: false,
              },
            },
      );
    if (url.pathname === `/api/modules/${sourceModuleId}`)
      return route.fulfill({
        json: {
          id: sourceModuleId,
          module_name: "Service requests",
          department_id: departmentId,
          title_field_id: sourceNameFieldId,
          is_deleted: false,
        },
      });
    if (
      url.pathname === `/api/fields/${incomingFieldId}` ||
      (options.temporaryFieldOffPage &&
        url.pathname === `/api/fields/${temporaryFieldId}`)
    )
      return route.fulfill({
        json: {
          id: url.pathname.split("/").at(-1),
          module_id: sourceModuleId,
          name: url.pathname.endsWith(temporaryFieldId)
            ? "Temporary-only detail"
            : "Off-page detail",
          type: "text",
          required: false,
          position: url.pathname.endsWith(temporaryFieldId) ? 101 : 100,
          config: {},
          is_deleted: false,
        },
      });
    if (url.pathname === `/api/records/${recordId}` && method === "GET")
      return route.fulfill({ json: currentSourceRecord });
    if (url.pathname === `/api/records/${recordId}` && method === "PATCH") {
      const body = request.postDataJSON() as { data: Record<string, unknown> };
      state.recordWrites.push(body.data);
      currentSourceRecord = { ...currentSourceRecord, data: body.data };
      return route.fulfill({ json: currentSourceRecord });
    }
    if (url.pathname === "/api/views/data-sources")
      return route.fulfill({
        json: pageOf(
          [
            ...(!options.homeSourceOffPage
              ? [
                  {
                    id: sourceModuleId,
                    name: "Service requests",
                    department_id: departmentId,
                    title_field_id: sourceNameFieldId,
                  },
                ]
              : []),
            ...(options.targetUnreadable || options.targetSourceOffPage
              ? []
              : [
                  {
                    id: targetModuleId,
                    name: "Service visits",
                    department_id: options.targetInOtherDepartment
                      ? otherDepartmentId
                      : departmentId,
                    title_field_id: targetNameFieldId,
                  },
                ]),
          ],
          { limit: 100 },
        ),
      });
    if (
      url.pathname.startsWith("/api/views/data-sources/") &&
      url.pathname.endsWith("/fields")
    ) {
      const moduleId = url.pathname.split("/")[4];
      const isSource = moduleId === sourceModuleId;
      if (isSource && options.pagedFields) {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 100);
        const catalog = Array.from(
          { length: options.temporaryFieldOffPage ? 102 : 101 },
          (_, index) =>
            wireField({
              id:
                index === 0
                  ? sourceNameFieldId
                  : index === 100
                    ? incomingFieldId
                    : index === 101
                      ? temporaryFieldId
                      : `40000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              module_id: sourceModuleId,
              name:
                index === 0
                  ? "Request title"
                  : index === 100
                    ? "Off-page detail"
                    : index === 101
                      ? "Temporary-only detail"
                      : `Extra field ${index}`,
              type: "text",
              position: index,
            }),
        );
        const items = catalog.slice(offset, offset + limit);
        return route.fulfill({
          json: pageOf(items, { limit, offset, total: catalog.length }),
        });
      }
      return route.fulfill({
        json: pageOf(
          [
            wireField({
              id: isSource ? sourceNameFieldId : targetNameFieldId,
              module_id: moduleId,
              name: isSource ? "Request title" : "Visit title",
              type: "text",
              required: true,
              position: 0,
            }),
          ],
          { limit: 100 },
        ),
      });
    }
    const selectedView = savedView();
    if (options.offPageSavedField) {
      selectedView.definition.columns.push({
        field_id: incomingFieldId,
        expected_type: "text",
      });
      selectedView.presentation.column_field_ids.push(incomingFieldId);
    }
    if (url.pathname === "/api/views" && method === "GET")
      return route.fulfill({ json: pageOf([selectedView], { limit: 100 }) });
    if (url.pathname === `/api/views/${viewId}` && method === "GET")
      return route.fulfill({ json: selectedView });
    if (url.pathname === "/api/fields")
      return route.fulfill({
        json: pageOf(
          [
            {
              id: relationshipFieldId,
              module_id: sourceModuleId,
              name: "Follow-up visit",
              type: "relationship",
              is_deleted: false,
              position: 1,
              relationship_target_module_id: targetModuleId,
              relationship_multiple_targets: !options.singleTarget,
              relationship_multiple_sources: !options.singleSource,
            },
            ...(options.handoverLink
              ? [
                  {
                    id: handoverFieldId,
                    module_id: sourceModuleId,
                    name: "Handover visit",
                    type: "relationship",
                    is_deleted: false,
                    position: 2,
                    relationship_target_module_id: targetModuleId,
                    relationship_multiple_targets: true,
                    relationship_multiple_sources: true,
                  },
                ]
              : []),
          ],
          { limit: 100 },
        ),
      });
    if (url.pathname === "/api/relationships" && method === "GET") {
      state.relationshipReads += 1;
      state.relationshipRequests.push(request.url());
      const checkingWriteResult = state.createCount + state.deleteCount > 0;
      if (state.holdNextRead && checkingWriteResult) {
        state.holdNextRead = false;
        state.readStarted.resolve();
        await state.releaseRead.promise;
      }
      if (checkingWriteResult && state.readFailuresRemaining > 0) {
        state.readFailuresRemaining -= 1;
        return route.fulfill({
          status: options.failedRelationshipReadStatus ?? 503,
          json: { detail: "Relationship status could not be checked." },
        });
      }
      const incident = url.searchParams.get("incident_record_id");
      const field = url.searchParams.get("field_id");
      const source = url.searchParams.get("source_record_id");
      const target = url.searchParams.get("target_record_id");
      const links = state.links.filter(
        (link) =>
          (!incident ||
            link.source_record_id === incident ||
            link.target_record_id === incident) &&
          (!field || link.field_id === field) &&
          (!source || link.source_record_id === source) &&
          (!target || link.target_record_id === target),
      );
      const { offset, cursorPage } = keysetStart(url.searchParams);
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const items = links.slice(offset, offset + limit);
      return route.fulfill({
        json: keysetPageOf(items, {
          limit,
          offset,
          total: links.length,
          cursorPage,
        }),
      });
    }
    if (url.pathname === "/api/relationships" && method === "POST") {
      state.createCount += 1;
      const mode = createModes[state.createCount - 1] ?? "success";
      if (options.refusedCreates?.includes(state.createCount))
        return route.fulfill({
          status: 409,
          json: { detail: "That link is not allowed." },
        });
      const body = request.postDataJSON() as {
        field_id: string;
        source_record_id: string;
        target_record_id: string;
      };
      const next = {
        ...relationship(),
        ...body,
        id: `40000000-0000-4000-8000-${String(state.createCount).padStart(12, "0")}`,
      };
      if (mode === "busy-committed") {
        state.links.push(next);
        return route.fulfill({
          status: 503,
          json: {
            detail: "Relationship operation is temporarily unavailable",
          },
        });
      }
      if (mode === "busy-not-committed")
        return route.fulfill({
          status: 503,
          json: {
            detail: "Relationship operation is temporarily unavailable",
          },
        });
      state.links.push(next);
      return route.fulfill({ status: 201, json: next });
    }
    if (url.pathname.startsWith("/api/relationships/") && method === "DELETE") {
      state.deleteCount += 1;
      const mode = deleteModes[state.deleteCount - 1] ?? "success";
      const removedId = url.pathname.split("/").at(-1);
      const remove = () => {
        state.links = state.links.filter((link) => link.id !== removedId);
      };
      if (mode === "busy-committed") remove();
      if (mode !== "success")
        return route.fulfill({
          status: 503,
          json: {
            detail: "Relationship operation is temporarily unavailable",
          },
        });
      remove();
      return route.fulfill({ status: 204, body: "" });
    }
    if (url.pathname === "/api/records/query" && method === "POST") {
      state.recordQueries.push(
        request.postDataJSON() as Record<string, unknown>,
      );
      const body = request.postDataJSON() as {
        module_id: string;
        limit?: number;
        offset?: number;
      };
      if (body.module_id === targetModuleId && options.targetCount) {
        const offset = body.offset ?? 0;
        const limit = body.limit ?? 50;
        state.targetRequests.push(offset);
        const items = Array.from(
          { length: Math.min(limit, options.targetCount - offset) },
          (_, index) =>
            record(
              `30000000-0000-4000-8000-${String(offset + index + 1).padStart(12, "0")}`,
              targetModuleId,
              `Visit ${offset + index + 1}`,
            ),
        );
        return route.fulfill({
          json: pageOf(items, { limit, offset, total: options.targetCount }),
        });
      }
      return route.fulfill({
        json: pageOf(
          [
            body.module_id === targetModuleId
              ? targetRecord
              : currentSourceRecord,
          ],
          { limit: 100 },
        ),
      });
    }
    if (url.pathname === `/api/records/${targetRecordId}` && method === "GET")
      return route.fulfill({ json: targetRecord });
    if (url.pathname === `/api/records/${handoverRecordId}` && method === "GET")
      return route.fulfill({ json: handoverRecord });
    return route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  return {
    state,
    pauseNextRelationshipRead() {
      state.holdNextRead = true;
      state.readStarted = deferred();
      state.releaseRead = deferred();
    },
    waitForRelationshipRead() {
      return state.readStarted.promise;
    },
    releaseRelationshipRead() {
      state.releaseRead.resolve();
    },
  };
}

async function openLinksPanel(page: Page) {
  await page.goto(
    `/openview?section=views&module=${sourceModuleId}&view=${viewId}&record=${recordId}`,
  );
  await expect(
    page.getByRole("dialog", { name: "Record details" }),
  ).toBeVisible();
  await openedSheet(page.getByRole("dialog", { name: "Record details" }));
  await page.getByRole("tab", { name: "Linked records" }).click();
  await expect(
    page.getByRole("heading", { name: "Follow-up visit" }),
  ).toBeVisible();
}

async function chooseFollowUp(page: Page) {
  await linkField(page, "Follow-up visit")
    .getByRole("button", { name: "Add link" })
    .click();
  const search = page.getByRole("textbox", {
    name: "Find a record in Service visits",
  });
  await search.fill("Loading Bay");
  await page
    .getByRole("button", { name: "Search records", exact: true })
    .click();
  return {
    search,
    link: page.getByRole("button", {
      name: "Link Loading Bay follow-up visit",
    }),
  };
}

function linkField(page: Page, name: string) {
  // Link fields have a heading but no named region; use its nearest section,
  // excluding the encompassing OpenView section that contains every field.
  return page
    .getByRole("heading", { name, exact: true })
    .locator("xpath=ancestor::section[1]");
}

test("a busy link save is reconciled before it is reported as saved", async ({
  page,
}) => {
  const api = await installLinksApi(page, { createModes: ["busy-committed"] });
  await openLinksPanel(page);
  const { link } = await chooseFollowUp(page);
  api.pauseNextRelationshipRead();

  await link.click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Checking whether the link was saved" }),
  ).toBeVisible();
  await expect(
    page.getByText("Checking whether the link was saved…", { exact: true }),
  ).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await api.waitForRelationshipRead();
  const checking = page.getByRole("button", {
    name: "Checking whether Loading Bay follow-up visit was saved",
  });
  await expect(checking).toBeDisabled();
  expect(api.state.createCount).toBe(1);
  await captureReviewState(page, "busy-check", checking);

  api.releaseRelationshipRead();
  await expect(page.getByText("Loading Bay follow-up visit")).toBeVisible();
  await expect(page.getByText("Linked in Follow-up visit.")).toBeVisible();
  expect(api.state.createCount).toBe(1);
  await captureReviewState(
    page,
    "saved",
    page.getByText("Loading Bay follow-up visit", { exact: true }),
  );
});

test("a missing busy link offers an explicit retry and keeps the search", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    createModes: ["busy-not-committed", "success"],
  });
  await openLinksPanel(page);
  const { search, link } = await chooseFollowUp(page);

  await link.click();
  const retry = page.getByRole("button", { name: /^Try again to link/ });
  await expect(retry).toBeEnabled();
  await expect(search).toHaveValue("Loading Bay");
  await expect(
    page.getByRole("alert").filter({ hasText: "The link was not saved" }),
  ).toHaveText("The link was not saved. Try again.");
  expect(api.state.createCount).toBe(1);
  await captureReviewState(
    page,
    "missing",
    page.getByRole("button", { name: /^Try again to link/ }),
  );

  await retry.click();
  await expect(page.getByText("Loading Bay follow-up visit")).toBeVisible();
  expect(api.state.createCount).toBe(2);
});

test("Cancel after a missing-link retry releases other Add and Remove controls", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    handoverLink: true,
    createModes: ["busy-not-committed", "busy-not-committed", "success"],
  });
  await openLinksPanel(page);
  const followUp = linkField(page, "Follow-up visit");
  const handover = linkField(page, "Handover visit");
  const { link } = await chooseFollowUp(page);

  await link.click();
  const retry = followUp.getByRole("button", { name: /Try again to link/ });
  await expect(retry).toBeEnabled();
  expect(api.state.createCount).toBe(1);
  expect(api.state.deleteCount).toBe(0);

  await retry.click();
  await expect.poll(() => api.state.createCount).toBe(2);
  await expect(retry).toBeEnabled();
  expect(api.state.createCount).toBe(2);
  expect(api.state.deleteCount).toBe(0);
  await followUp.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(followUp.getByRole("textbox")).toHaveCount(0);
  await expect(
    followUp.getByRole("button", { name: "Add link" }),
  ).toBeFocused();
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Linked records" }).click();
  await expect(followUp.getByRole("textbox")).toHaveCount(0);
  const addHandover = handover.getByRole("button", { name: "Add link" });
  const removeHandover = handover
    .getByRole("row")
    .filter({ has: page.getByRole("cell") })
    .filter({ hasText: "Loading Bay handover visit" })
    .getByRole("button", { name: "Remove link" });
  await expect(addHandover).toBeEnabled();
  await expect(removeHandover).toBeEnabled();
  expect(api.state.createCount).toBe(2);
  expect(api.state.deleteCount).toBe(0);

  await addHandover.click();
  await handover.getByRole("textbox").fill("Loading Bay");
  await handover
    .getByRole("button", { name: "Search records", exact: true })
    .click();
  await handover
    .getByRole("button", {
      name: "Link Loading Bay follow-up visit",
      exact: true,
    })
    .click();
  await expect(page.getByText("Linked in Handover visit.")).toBeVisible();
  expect(api.state.createCount).toBe(3);
  expect(api.state.deleteCount).toBe(0);
  await expect(removeHandover).toBeEnabled();
  await removeHandover.click();
  await expect(
    page.getByText("Link removed from Handover visit."),
  ).toBeVisible();
  expect(api.state.createCount).toBe(3);
  expect(api.state.deleteCount).toBe(1);
});

test("a failed status check offers a read-only check again action", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    createModes: ["busy-not-committed"],
    failedRelationshipReads: 1,
    failedRelationshipReadStatus: 403,
    handoverLink: true,
  });
  await openLinksPanel(page);
  const { search, link } = await chooseFollowUp(page);

  await link.click();
  const checkAgain = page.getByRole("button", { name: "Check again" });
  await expect(checkAgain).toBeEnabled();
  await expect(search).toHaveValue("Loading Bay");
  await expect(link).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeDisabled();
  const handover = linkField(page, "Handover visit");
  await expect(
    handover.getByRole("button", { name: "Add link" }),
  ).toBeDisabled();
  await expect(
    handover.getByRole("button", { name: "Remove link" }),
  ).toBeDisabled();
  expect(api.state.createCount).toBe(1);

  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Linked records" }).click();
  await expect(search).toHaveValue("Loading Bay");
  await expect(link).toBeDisabled();
  await expect(page.getByRole("button", { name: "Check again" })).toBeEnabled();
  await expect(
    handover.getByRole("button", { name: "Add link" }),
  ).toBeDisabled();
  await expect(
    handover.getByRole("button", { name: "Remove link" }),
  ).toBeDisabled();

  await checkAgain.click();
  const tryLinkAgain = page.getByRole("button", {
    name: "Try again to link Loading Bay follow-up visit",
    exact: true,
  });
  await expect(tryLinkAgain).toBeEnabled();
  await expect(
    handover.getByRole("button", { name: "Add link" }),
  ).toBeEnabled();
  await expect(
    handover.getByRole("button", { name: "Remove link" }),
  ).toBeEnabled();
  expect(api.state.createCount).toBe(1);
});

test("a busy removal is reconciled when the link is already gone", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    initialLink: true,
    deleteModes: ["busy-committed"],
  });
  await openLinksPanel(page);
  await expect(page.getByText("Loading Bay follow-up visit")).toBeVisible();
  api.pauseNextRelationshipRead();
  await page.getByRole("button", { name: "Remove link" }).click();
  await api.waitForRelationshipRead();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Checking whether the link was removed…" }),
  ).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(api.state.deleteCount).toBe(1);
  api.releaseRelationshipRead();

  await expect(page.getByText("No linked records.")).toBeVisible();
  await expect(
    page.getByText("Link removed from Follow-up visit."),
  ).toBeVisible();
  expect(api.state.deleteCount).toBe(1);
});

test("a busy removal still present can be retried explicitly", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    initialLink: true,
    deleteModes: ["busy-not-committed", "success"],
  });
  await openLinksPanel(page);
  await expect(page.getByText("Loading Bay follow-up visit")).toBeVisible();
  await page.getByRole("button", { name: "Remove link" }).click();
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeEnabled();
  expect(api.state.deleteCount).toBe(1);

  await retry.click();
  await expect(page.getByText("No linked records.")).toBeVisible();
  expect(api.state.deleteCount).toBe(2);
});

test("a link to another department names that department beside the record", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    initialLink: true,
    incomingLink: true,
    targetInOtherDepartment: true,
  });
  await openLinksPanel(page);

  // The open record is in Field service; Service visits is in Dispatch.
  const followUp = linkField(page, "Follow-up visit");
  await expect(
    followUp.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toContainText("Loading Bay follow-up visitService visits · Dispatch");
  const linkedFrom = page
    .getByRole("heading", { name: "Linked from", exact: true })
    .locator("xpath=ancestor::section[1]");
  await expect(
    linkedFrom.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toContainText("Loading Bay handover visitService visits · Dispatch");

  const add = followUp.getByRole("button", { name: "Add link" });
  await add.click();
  const search = page.getByRole("textbox", {
    name: "Find a record in Service visits · Dispatch",
    exact: true,
  });
  await search.fill("Loading Bay");

  // Leaving mid-search writes nothing and returns to Add link.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(search).toHaveCount(0);
  await expect(add).toBeFocused();
  expect(api.state.createCount).toBe(0);
  await expect(
    followUp.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toHaveCount(1);
});

test("a link inside the record's department shows no department name", async ({
  page,
}) => {
  await installLinksApi(page, { initialLink: true });
  await openLinksPanel(page);

  await expect(
    linkField(page, "Follow-up visit")
      .getByRole("row")
      .filter({ has: page.getByRole("cell") }),
  ).toContainText("Loading Bay follow-up visitService visits");
  // The sheet's meta line names the record's own department; the links
  // panel does not repeat it.
  await expect(
    page
      .getByRole("dialog", { name: "Record details" })
      .getByRole("tabpanel")
      .getByText(/· Field service/),
  ).toHaveCount(0);
  await linkField(page, "Follow-up visit")
    .getByRole("button", { name: "Add link" })
    .click();
  await expect(
    page.getByRole("textbox", {
      name: "Find a record in Service visits",
      exact: true,
    }),
  ).toBeVisible();
});

test("a link field into a data source the person cannot read offers no Add link", async ({
  page,
}) => {
  const api = await installLinksApi(page, { targetUnreadable: true });
  await openLinksPanel(page);

  const followUp = linkField(page, "Follow-up visit");
  await expect(followUp.getByText("No linked records.")).toBeVisible();
  await expect(
    followUp.getByRole("button", { name: /^(Add|Replace) link$/ }),
  ).toHaveCount(0);
  expect(api.state.createCount).toBe(0);
});

test("incident links load later pages only on request", async ({ page }) => {
  const api = await installLinksApi(page, { incomingCount: 35 });
  await openLinksPanel(page);
  const incoming = page
    .getByRole("heading", { name: "Linked from", exact: true })
    .locator("..");
  const incomingRows = incoming
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
  await expect(incomingRows).toHaveCount(20);
  expect(
    api.state.relationshipRequests.filter((url) =>
      new URL(url).searchParams.has("cursor"),
    ),
  ).toHaveLength(0);
  await page
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(incomingRows).toHaveCount(35);
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  // The next page sends the cursor of the page before, not an offset.
  expect(
    api.state.relationshipRequests
      .map((url) => new URL(url).searchParams)
      .filter((query) => query.has("cursor"))
      .map((query) => [query.get("cursor"), query.get("offset")]),
  ).toEqual([["after-20", null]]);
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
});

test("a refused later links page clears the loaded rows and Try again recovers", async ({
  page,
}) => {
  const api = await installLinksApi(page, { incomingCount: 25 });
  await openLinksPanel(page);
  const dialog = page.getByRole("dialog", { name: "Record details" });
  const incoming = page
    .getByRole("heading", { name: "Linked from", exact: true })
    .locator("..");
  const incomingRows = incoming
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
  await expect(incomingRows).toHaveCount(20);
  const failLinks = (url: URL) => url.pathname === "/api/relationships";
  let refuse = true;
  let refuseAll = false;
  await page.route(failLinks, (route) => {
    const isCursor = new URL(route.request().url()).searchParams.has("cursor");
    if (refuse && (isCursor || refuseAll)) {
      refuseAll = true;
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    }
    return route.fallback();
  });
  await page
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("Linked records could not be loaded."),
  ).toBeVisible();
  await expect(incomingRows).toHaveCount(0);
  // Revisiting the tab while still refused must stay denied instead of showing cached page 1.
  await dialog.getByRole("tab", { name: "Details", exact: true }).click();
  await dialog
    .getByRole("tab", { name: "Linked records", exact: true })
    .click();
  await expect(
    page.getByText("Linked records could not be loaded."),
  ).toBeVisible();
  await expect(incomingRows).toHaveCount(0);
  refuse = false;
  refuseAll = false;
  await dialog.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(incomingRows).toHaveCount(20);
  expect(api.state.relationshipRequests.length).toBeGreaterThan(0);
});

test("a 404 on one record's links keeps the module's link fields available for another record", async ({
  page,
}) => {
  const secondRecordId = "00000000-0000-4000-8000-000000000049";
  const secondSourceRecord = record(
    secondRecordId,
    sourceModuleId,
    "Dock gate inspection",
  );
  await installLinksApi(page, { incomingCount: 25 });
  let fieldReads = 0;
  await page.route(
    (url) =>
      url.pathname === "/api/fields" &&
      url.searchParams.get("type") === "relationship",
    (route) => {
      fieldReads += 1;
      return route.fallback();
    },
  );
  await page.route("**/api/records/query", (route) => {
    const body = route.request().postDataJSON() as { module_id?: string };
    if (body.module_id === sourceModuleId) {
      return route.fulfill({
        json: pageOf([sourceRecord, secondSourceRecord], { limit: 100 }),
      });
    }
    return route.fallback();
  });
  await page.route(
    (url) => url.pathname === `/api/records/${secondRecordId}`,
    (route) => route.fulfill({ json: secondSourceRecord }),
  );
  let refuseRecordOne = false;
  await page.route(
    (url) =>
      url.pathname === "/api/relationships" &&
      url.searchParams.get("incident_record_id") === recordId,
    (route) => {
      const isCursor = new URL(route.request().url()).searchParams.has(
        "cursor",
      );
      if (isCursor || refuseRecordOne) {
        refuseRecordOne = true;
        return route.fulfill({ status: 404, json: { detail: "Not found" } });
      }
      return route.fallback();
    },
  );
  await openLinksPanel(page);
  await expect(linkField(page, "Follow-up visit")).toBeVisible();
  const fieldReadsAfterFirst = fieldReads;
  await page
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("Linked records could not be loaded."),
  ).toBeVisible();
  // Switching to another record in the same module keeps cached relationship fields.
  const dialog = page.getByRole("dialog", { name: "Record details" });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Dock gate inspection", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("tab", { name: "Linked records", exact: true })
    .click();
  await expect(linkField(page, "Follow-up visit")).toBeVisible();
  expect(fieldReads).toBe(fieldReadsAfterFirst);
});

test("a refused later link search page clears results on reopen", async ({
  page,
}) => {
  await installLinksApi(page, { targetCount: 35 });
  await openLinksPanel(page);
  const followUp = linkField(page, "Follow-up visit");
  await followUp.getByRole("button", { name: "Add link" }).click();
  await followUp.getByRole("button", { name: "Search records" }).click();
  await expect(
    followUp.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toHaveCount(25);
  let refuseAll = false;
  await page.route("**/api/records/query", (route) => {
    const body = route.request().postDataJSON() as {
      module_id?: string;
      offset?: number;
    };
    if (
      body.module_id === targetModuleId &&
      ((body.offset ?? 0) > 0 || refuseAll)
    ) {
      refuseAll = true;
      return route.fulfill({ status: 404, json: { detail: "Not found" } });
    }
    return route.fallback();
  });
  await followUp
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(followUp.getByRole("alert")).toBeVisible();
  await expect(
    followUp.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toHaveCount(0);
  // Closing and reopening the picker while still refused shows no cached results.
  await followUp.getByRole("button", { name: "Cancel" }).click();
  await followUp.getByRole("button", { name: "Add link" }).click();
  await followUp.getByRole("button", { name: "Search records" }).click();
  await expect(followUp.getByRole("alert")).toBeVisible();
  await expect(
    followUp.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toHaveCount(0);
});

test("a busy write beyond the visible incident page is checked by exact relationship filters", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    incomingCount: 25,
    createModes: ["busy-committed"],
  });
  await openLinksPanel(page);
  const { link } = await chooseFollowUp(page);
  await link.click();
  await expect(
    linkField(page, "Follow-up visit").getByRole("button", {
      name: "Add link",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    linkField(page, "Follow-up visit")
      .getByRole("row")
      .filter({ has: page.getByRole("cell") }),
  ).toContainText("Loading Bay follow-up visit");
  expect(api.state.createCount).toBe(1);
  expect(
    api.state.relationshipRequests.some((raw) => {
      const query = new URL(raw).searchParams;
      return (
        query.get("field_id") === relationshipFieldId &&
        query.get("source_record_id") === recordId &&
        query.get("target_record_id") === targetRecordId
      );
    }),
  ).toBe(true);
});

test("a single-source picker checks current candidates without crawling field links", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    singleSource: true,
    occupiedTarget: true,
  });
  await openLinksPanel(page);
  const followUp = linkField(page, "Follow-up visit");
  await followUp.getByRole("button", { name: "Add link" }).click();
  await followUp
    .getByRole("button", { name: "Search records", exact: true })
    .click();
  await expect(
    followUp.getByText(
      "No records to link. Records already linked from another record are not listed. Try another search.",
    ),
  ).toBeVisible();
  expect(
    api.state.relationshipRequests.filter((raw) => {
      const query = new URL(raw).searchParams;
      return query.has("field_id") && !query.has("target_record_id");
    }),
  ).toHaveLength(0);
  expect(api.state.createCount).toBe(0);
});

test("a failed link target search shows an error block with its code", async ({
  page,
}) => {
  await installLinksApi(page, { targetCount: 1 });
  await openLinksPanel(page);
  await page.route("**/api/records/query", (route) =>
    route.fulfill({
      status: 500,
      headers: answeredHeaders,
      json: { detail: "Unavailable" },
    }),
  );
  const followUp = linkField(page, "Follow-up visit");
  await followUp.getByRole("button", { name: "Add link" }).click();
  await followUp
    .getByRole("button", { name: "Search records", exact: true })
    .click();
  const failure = followUp.locator('[data-slot="alert"]');
  await expect(failure).toHaveAttribute("data-variant", "destructive");
  await expect(answeredCode(failure)).toBeVisible();
});

test("link target search exposes an explicit continuation", async ({
  page,
}) => {
  const api = await installLinksApi(page, { targetCount: 35 });
  await openLinksPanel(page);
  const followUp = linkField(page, "Follow-up visit");
  await followUp.getByRole("button", { name: "Add link" }).click();
  await followUp
    .getByRole("button", { name: "Search records", exact: true })
    .click();
  await expect(
    followUp.getByRole("row").filter({ has: page.getByRole("cell") }),
  ).toHaveCount(25);
  expect(api.state.targetRequests).toEqual([0]);
  await followUp
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    followUp.getByRole("button", { name: "Link Visit 35", exact: true }),
  ).toBeVisible();
  expect(api.state.targetRequests).toEqual([0, 20]);
});

test("a linked source and department beyond the first pages retain their labels", async ({
  page,
}) => {
  await installLinksApi(page, {
    initialLink: true,
    targetInOtherDepartment: true,
    targetSourceOffPage: true,
    otherDepartmentOffPage: true,
  });
  await openLinksPanel(page);
  await expect(
    linkField(page, "Follow-up visit")
      .getByRole("row")
      .filter({ has: page.getByRole("cell") }),
  ).toContainText("Service visits · Dispatch");
  await page.reload();
  await page.getByRole("tab", { name: "Linked records" }).click();
  await expect(
    linkField(page, "Follow-up visit")
      .getByRole("row")
      .filter({ has: page.getByRole("cell") }),
  ).toContainText("Service visits · Dispatch");
});

test("a selected data source beyond the catalog page resolves after reload", async ({
  page,
}) => {
  await installLinksApi(page, { homeSourceOffPage: true });
  await openLinksPanel(page);
  // The module page names its module (OD1); the open record dialog hides
  // the page from the accessibility tree, so the title is found by its tag.
  const title = page.locator("h1", { hasText: "Service requests" });
  await expect(title).toBeVisible();
  await page.reload();
  await expect(title).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Record details" }),
  ).toBeVisible();
});

test("an off-page source refusal recovers through Retry catalog", async ({
  page,
}) => {
  const api = await installLinksApi(page, { homeSourceOffPage: true });
  let denied = true;
  let sourceReads = 0;
  const recovery = deferred();
  await page.route(`**/api/modules/${sourceModuleId}`, async (route) => {
    sourceReads += 1;
    if (denied)
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    await recovery.promise;
    return route.fulfill({
      json: {
        id: sourceModuleId,
        module_name: "Service requests",
        department_id: departmentId,
        title_field_id: sourceNameFieldId,
        is_deleted: false,
      },
    });
  });
  await page.goto(
    `/openview?section=views&module=${sourceModuleId}&view=${viewId}`,
  );
  const denial = page.getByText(
    "OpenView data is unavailable. Sign in or ask for access, then retry.",
    { exact: true },
  );
  const sourceLabel = page.getByRole("heading", {
    level: 1,
    name: "Service requests",
  });
  await expect(denial).toBeVisible();
  await expect(sourceLabel).toHaveCount(0);

  denied = false;
  // The regional settings of this page fail as well.
  await page
    .getByRole("button", {
      name: "Try again",
      description: /^OpenView data is unavailable/,
      exact: true,
    })
    .click();
  try {
    await expect.poll(() => sourceReads).toBe(2);
    await expect(sourceLabel).toHaveCount(0);
  } finally {
    recovery.resolve();
  }
  await expect(sourceLabel).toBeVisible();
  await expect(denial).toHaveCount(0);
  expect(api.state.recordWrites).toEqual([]);
});

test("record editing waits for complete fields and preserves an off-page value", async ({
  page,
}) => {
  const api = await installLinksApi(page, { pagedFields: true });
  await openLinksPanel(page);
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await expect(
    inspector.getByRole("button", { name: "Edit record", exact: true }),
  ).toBeDisabled();
  await inspector
    .getByRole("button", { name: "Load more fields for editing", exact: true })
    .click();
  await expect(
    inspector.getByRole("button", { name: "Edit record", exact: true }),
  ).toBeEnabled();
  await inspector
    .getByRole("button", { name: "Edit record", exact: true })
    .click();
  await expect(
    inspector.getByLabel("Off-page detail", { exact: true }),
  ).toHaveValue("Preserve off-page value");
  await inspector
    .getByLabel("Request title", { exact: true })
    .fill("Changed title");
  await inspector
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect.poll(() => api.state.recordWrites.length).toBe(1);
  expect(api.state.recordWrites[0]?.[incomingFieldId]).toBe(
    "Preserve off-page value",
  );
});

test("UF-C2.1 Edit pressed on Linked records, Files or History opens the Details tab with the form", async ({
  page,
}) => {
  await installLinksApi(page);
  await openLinksPanel(page);
  const inspector = page.getByRole("dialog", { name: "Record details" });
  const details = inspector.getByRole("tab", { name: "Details", exact: true });
  const edit = inspector.getByRole("button", {
    name: "Edit record",
    exact: true,
  });
  for (const tab of ["Linked records", "Files", "History"]) {
    await inspector.getByRole("tab", { name: tab, exact: true }).click();
    await expect(details).toHaveAttribute("aria-selected", "false");
    await edit.click();
    await expect(details).toHaveAttribute("aria-selected", "true");
    // DR-2.1: focus moves to the first field of the visible form.
    await expect(
      inspector.getByRole("textbox", {
        name: "Request title (required)",
        exact: true,
      }),
    ).toBeFocused();
    await expect(
      inspector.getByRole("button", { name: "Save changes", exact: true }),
    ).toBeVisible();
    await inspector
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  }
});

test("record editing preserves page-two values after metadata refresh", async ({
  page,
}) => {
  const api = await installLinksApi(page, { pagedFields: true });
  await openLinksPanel(page);
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await inspector
    .getByRole("button", { name: "Load more fields for editing", exact: true })
    .click();
  await inspector
    .getByRole("button", { name: "Edit record", exact: true })
    .click();
  const title = inspector.getByLabel("Request title", { exact: true });
  await title.fill("Keep this edited title");
  await expect(
    inspector.getByLabel("Off-page detail", { exact: true }),
  ).toHaveValue("Preserve off-page value");

  const [refresh] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === `/api/views/data-sources/${sourceModuleId}/fields` &&
        url.searchParams.get("offset") === "0"
      );
    }),
    sendOpenViewEvent(page, "invalidate", {
      entity: "saved_views",
      module_id: sourceModuleId,
    }),
  ]);
  await refresh.finished();
  const save = inspector.getByRole("button", {
    name: "Save changes",
    exact: true,
  });
  await expect(save).toBeDisabled();
  await expect(title).toHaveValue("Keep this edited title");
  await expect(
    inspector.getByLabel("Off-page detail", { exact: true }),
  ).toHaveValue("Preserve off-page value");
  expect(api.state.recordWrites).toEqual([]);
  await inspector
    .getByRole("button", { name: "Load more fields for editing", exact: true })
    .click();
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => api.state.recordWrites.length).toBe(1);
  expect(api.state.recordWrites[0]).toMatchObject({
    [sourceNameFieldId]: "Keep this edited title",
    [incomingFieldId]: "Preserve off-page value",
  });
});

test("temporary off-page fields wait for detail hydration and survive reload", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    pagedFields: true,
    offPageSavedField: true,
    temporaryFieldOffPage: true,
  });
  const changes = Buffer.from(
    JSON.stringify({
      d: {
        columns: [sourceNameFieldId, incomingFieldId, temporaryFieldId].map(
          (fieldId) => ({ fieldId, expectedType: "text" }),
        ),
        filters: [
          {
            fieldId: temporaryFieldId,
            expectedType: "text",
            operator: "contains",
            value: "Temporary-only",
          },
        ],
      },
      p: {
        columnFieldIds: [sourceNameFieldId, incomingFieldId, temporaryFieldId],
      },
    }),
  ).toString("base64url");
  let detailGate = deferred();
  const detailReads: string[] = [];
  const viewWrites: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith("/api/views") &&
      request.method() !== "GET"
    )
      viewWrites.push(request.method());
  });
  await page.route("**/api/fields/**", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    if (id !== incomingFieldId && id !== temporaryFieldId)
      return route.fallback();
    detailReads.push(id);
    const gate = detailGate;
    await gate.promise;
    return route.fallback();
  });
  const assertPendingAddress = async () => {
    try {
      await expect.poll(() => detailReads).toContain(incomingFieldId);
      await expect
        .poll(() => new URL(page.url()).searchParams.get("changes"))
        .toBe(changes);
      await expect.poll(() => detailReads).toContain(temporaryFieldId);
    } finally {
      detailGate.resolve();
    }
  };
  const assertRestored = async () => {
    await expect(
      page.getByRole("columnheader", { name: "Off-page detail", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", {
        name: "Temporary-only detail",
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(() => api.state.recordQueries.at(-1))
      .toMatchObject({
        definition: {
          columns: expect.arrayContaining([
            { field_id: temporaryFieldId, expected_type: "text" },
          ]),
          filters: [
            {
              field_id: temporaryFieldId,
              expected_type: "text",
              operator: "contains",
              value: "Temporary-only",
            },
          ],
        },
      });
    await expect(
      page.getByText("Unsaved changes", { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/[?&]changes=[A-Za-z0-9_-]+/);
  };
  await page.goto(
    `/openview?section=views&module=${sourceModuleId}&view=${viewId}&changes=${changes}`,
  );
  await assertPendingAddress();
  await assertRestored();
  detailGate = deferred();
  detailReads.length = 0;
  await page.reload();
  await assertPendingAddress();
  await assertRestored();
  expect(viewWrites).toEqual([]);
  expect(api.state.recordWrites).toEqual([]);
});

test("selected saved-view columns retain an off-page field label", async ({
  page,
}) => {
  await installLinksApi(page, { pagedFields: true, offPageSavedField: true });
  await page.goto(
    `/openview?section=views&module=${sourceModuleId}&view=${viewId}`,
  );
  await expect(
    page.getByRole("columnheader", { name: "Off-page detail", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "Preserve off-page value", exact: true }),
  ).toBeVisible();
});

async function openPicker(page: Page) {
  await openLinksPanel(page);
  const followUp = linkField(page, "Follow-up visit");
  await followUp.getByRole("button", { name: "Add link" }).click();
  await followUp
    .getByRole("button", { name: "Search records", exact: true })
    .click();
  return followUp;
}

function pickerRows(followUp: Locator) {
  return followUp
    .getByRole("table", { name: "Records to link in Follow-up visit" })
    .getByRole("row")
    .filter({ has: followUp.page().getByRole("cell") });
}

test("LK-1 LK-2 the picker is a table and several picked records link in order", async ({
  page,
}) => {
  const api = await installLinksApi(page, { targetCount: 5 });
  const followUp = await openPicker(page);
  await expect(
    followUp.getByRole("checkbox", {
      name: "Select all loaded linked records",
    }),
  ).toBeVisible();
  await expect(pickerRows(followUp)).toHaveCount(5);
  await followUp
    .getByRole("checkbox", { name: "Select Visit 1", exact: true })
    .check();
  await followUp
    .getByRole("checkbox", { name: "Select Visit 3", exact: true })
    .check();
  await followUp
    .getByRole("checkbox", { name: "Select Visit 2", exact: true })
    .check();
  await expect(followUp.getByText("3 selected")).toBeVisible();
  await followUp.getByRole("button", { name: "Link 3 records" }).click();
  await expect(
    page.getByText("Linked 3 records in Follow-up visit."),
  ).toBeVisible();
  expect(api.state.createCount).toBe(3);
  expect(
    api.state.links.map((link) => link.target_record_id.slice(-1)),
  ).toEqual(["1", "3", "2"]);
  await expect(
    followUp
      .getByRole("table", { name: "Linked records in Follow-up visit" })
      .getByRole("row")
      .filter({ has: page.getByRole("cell") }),
  ).toHaveCount(3);
});

test("LK-3 selection survives loading more records and Clear empties it", async ({
  page,
}) => {
  await installLinksApi(page, { targetCount: 35 });
  const followUp = await openPicker(page);
  await followUp
    .getByRole("checkbox", { name: "Select Visit 1", exact: true })
    .check();
  await followUp
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    followUp.getByRole("checkbox", { name: "Select Visit 35", exact: true }),
  ).toBeVisible();
  await expect(followUp.getByText("1 selected")).toBeVisible();
  await expect(
    followUp.getByRole("checkbox", { name: "Select Visit 1", exact: true }),
  ).toBeChecked();
  await followUp.getByRole("button", { name: "Clear" }).click();
  await expect(followUp.getByText("1 selected")).toHaveCount(0);
});

test("LK-4 a refused link stops the run and keeps the rest selected", async ({
  page,
}) => {
  const api = await installLinksApi(page, {
    targetCount: 3,
    refusedCreates: [2],
  });
  const followUp = await openPicker(page);
  await followUp
    .getByRole("checkbox", { name: "Select all loaded linked records" })
    .check();
  await followUp.getByRole("button", { name: "Link 3 records" }).click();
  await expect(
    followUp.getByText(/Linked 1 of 3\. Visit 2 could not be linked:/),
  ).toBeVisible();
  expect(api.state.createCount).toBe(2);
  await expect(
    followUp.getByRole("checkbox", { name: "Select Visit 1", exact: true }),
  ).toHaveCount(0);
  await expect(
    followUp.getByRole("checkbox", { name: "Select Visit 2", exact: true }),
  ).toBeChecked();
  await expect(
    followUp.getByRole("checkbox", { name: "Select Visit 3", exact: true }),
  ).toBeChecked();
  await expect(followUp.getByText("2 selected")).toBeVisible();
});

test("LK-5 a field that holds one target keeps a single choice", async ({
  page,
}) => {
  await installLinksApi(page, { targetCount: 3, singleTarget: true });
  const followUp = await openPicker(page);
  await expect(followUp.getByRole("checkbox")).toHaveCount(0);
  await expect(
    followUp.getByRole("button", { name: "Link Visit 1", exact: true }),
  ).toBeVisible();
});

test("LK-8 selecting all picks loaded rows only and stops at the cap", async ({
  page,
}) => {
  await installLinksApi(page, { targetCount: 60 });
  const followUp = await openPicker(page);
  const dataRows = followUp
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
  await expect(dataRows).toHaveCount(25);
  const selectAll = followUp.getByRole("checkbox", {
    name: "Select all loaded linked records",
  });
  await selectAll.check();
  // Only the loaded page is selected: no unloaded record is picked.
  await expect(followUp.getByText("25 selected")).toBeVisible();
  await followUp.getByRole("button", { name: "Clear" }).click();
  // Load all pages: 25, then 45, then 60 loaded rows.
  const loadMore = followUp.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.scrollIntoViewIfNeeded();
  await expect(dataRows).toHaveCount(45);
  await followUp
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(dataRows).toHaveCount(60);
  await selectAll.click();
  await expect(followUp.getByText("50 selected")).toBeVisible();
  await expect(
    followUp.getByText("You can link up to 50 records at a time."),
  ).toBeVisible();
  await expect(
    followUp.getByRole("checkbox", { name: "Select Visit 51", exact: true }),
  ).toBeDisabled();
});

for (const moved of [false, true]) {
  test(`Load more in the link search ${moved ? "leaves the focus on the control the person moved to" : "moves the focus to the first new record after its check"}`, async ({
    page,
  }) => {
    // Without the observer only the button loads more, never the short list.
    await page.addInitScript(() =>
      Reflect.deleteProperty(window, "IntersectionObserver"),
    );
    await installLinksApi(page, { targetCount: 35, singleSource: true });
    const followUp = await openPicker(page);
    const dataRows = followUp
      .getByRole("row")
      .filter({ has: page.getByRole("cell") });
    await expect(dataRows).toHaveCount(25);
    // A new record shows only after the read that says it is still free.
    const checking = deferred();
    const checked = deferred();
    await page.route("**/api/relationships?*", async (route) => {
      if (new URL(route.request().url()).searchParams.has("target_record_id")) {
        checking.resolve();
        await checked.promise;
      }
      return route.fallback();
    });
    const loadMore = followUp.getByRole("button", {
      name: "Load more",
      exact: true,
    });
    await loadMore.focus();
    await loadMore.press("Enter");
    await checking.promise;
    await expect(dataRows).toHaveCount(25);
    const first = followUp.getByRole("checkbox", {
      name: "Select Visit 1",
      exact: true,
    });
    if (moved) await first.focus();
    checked.resolve();
    await expect(dataRows).toHaveCount(35);
    await expect(
      moved
        ? first
        : followUp.getByRole("checkbox", {
            name: "Select Visit 26",
            exact: true,
          }),
    ).toBeFocused();
  });
}

test("LK-9 at phone width the linking table stays inside the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installLinksApi(page, { targetCount: 3 });
  const followUp = await openPicker(page);
  await followUp
    .getByRole("checkbox", { name: "Select Visit 1", exact: true })
    .check();
  const box = await followUp
    .getByRole("checkbox", { name: "Select Visit 1", exact: true })
    .locator("xpath=ancestor::label[1]")
    .boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
});
