import {
  authMeBody,
  defaultOrganization,
  expect,
  settleReact,
  test,
  type Locator,
  type Page,
  type Route,
  answeredHeaders,
  expectAnsweredReference,
} from "./helpers/test";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { readFile } from "node:fs/promises";
import { hideDevOverlay } from "./helpers/test-styles";
import { keysetPageOf, pageOf, wirePagination } from "../helpers/pagination";
import { gate } from "./helpers/gate";
import {
  wireField,
  wireRecord,
  wireView,
  wireWorkspace,
} from "../helpers/wire";
import { openedSheet } from "./helpers/settled";
import { rowContentOverHeads } from "./helpers/table-heads";
import { wireSheetSummary } from "./helpers/openview-sheets-api";
import { makeSeededRule } from "./helpers/openview-rules-api";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
} from "./helpers/openview-calculated-fields-api";

const userId = "00000000-0000-4000-8000-000000000001";
test.use({ trace: "off", screenshot: "off", video: "off" });
const moduleId = "00000000-0000-4000-8000-000000000010";
const departmentId = "00000000-0000-4000-8000-000000000011";
const nameFieldId = "00000000-0000-4000-8000-000000000012";
const statusFieldId = "00000000-0000-4000-8000-000000000013";
const inServiceChoiceId = "00000000-0000-4000-8000-000000000031";
const inspectionDueChoiceId = "00000000-0000-4000-8000-000000000032";
const serialFieldId = "00000000-0000-4000-8000-000000000020";
const unselectedQueryFieldId = "00000000-0000-4000-8000-000000000021";
const timelineStartFieldId = "00000000-0000-4000-8000-000000000022";
const timelineEndFieldId = "00000000-0000-4000-8000-000000000023";
const calendarDateFieldId = "00000000-0000-4000-8000-000000000024";
const timelineDeadlineFieldId = "00000000-0000-4000-8000-000000000025";
const timelineProgressFieldId = "00000000-0000-4000-8000-000000000026";
const timelineTimestampDeadlineFieldId = "00000000-0000-4000-8000-000000000027";
const numberFieldId = "00000000-0000-4000-8000-000000000028";
const integerFieldId = "00000000-0000-4000-8000-000000000029";
const viewId = "00000000-0000-4000-8000-000000000014";
const secondViewId = "00000000-0000-4000-8000-000000000019";
const thirdViewId = "00000000-0000-4000-8000-000000000031";
const duplicateViewId = "00000000-0000-4000-8000-000000000030";
const recordOneId = "00000000-0000-4000-8000-000000000015";
const recordTwoId = "00000000-0000-4000-8000-000000000016";

const attachmentId = "00000000-0000-4000-8000-000000000091";
const pendingAttachmentId = "00000000-0000-4000-8000-000000000092";
const otherAccountId = "00000000-0000-4000-8000-000000000093";

function recordAttachment(
  id = attachmentId,
  parent = recordOneId,
  filename = "Equipment guide.pdf",
) {
  return {
    id,
    purpose: "record_attachment",
    record_id: parent,
    department_id: null as string | null,
    board_id: null,
    creator_id: userId,
    filename,
    media_type: "application/pdf" as string | null,
    expected_size: 4,
    actual_size: 4 as number | null,
    state: "ready",
    failure_code: null,
    is_deleted: false,
    created_at: "2026-09-23T00:00:00Z",
    updated_at: "2026-09-23T00:00:00Z",
  };
}

async function installRecordFilesApi(
  page: Page,
  options: { role?: "admin" | "member" | "guest"; deleted?: boolean } = {},
) {
  const viewOptions = {
    disableInitialSearch: true,
    deletedRecord: options.deleted,
  };
  const views = await installViewsApi(page, viewOptions);
  let activeUser = userId;
  const files = [recordAttachment()];
  const calls: { method: string; path: string; body: unknown }[] = [];
  let listStatus = 200;
  let listBroken: "foreign" | "department" | "pagination" | null = null;
  let archiveStatus = 200;
  let downloadBroken = false;
  let uploadMode:
    "ready" | "ready-error" | "awaiting" | "uploading" | "rejected" = "ready";
  let readbackStatus = 200;
  let uploadHold: { started: () => void; wait: Promise<void> } | null = null;
  let archiveHold: { started: () => void; wait: Promise<void> } | null = null;
  const readHold = new Map<string, Promise<void>>();
  const listReads: {
    parent: string | null;
    offset: number;
    account: string;
  }[] = [];
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        organization_id: defaultOrganization.org_id,
        user_id: activeUser,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: activeUser,
        role: options.role ?? "admin",
        default_organization_blocked: null,
        access:
          options.role && options.role !== "admin"
            ? [
                {
                  department_id: departmentId,
                  module_id: moduleId,
                  level: options.role === "guest" ? "write" : "read",
                },
              ]
            : [],
      }),
    }),
  );
  await page.route("**/api/files**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    calls.push({
      method,
      path: url.pathname,
      body:
        method === "PUT"
          ? request.postDataBuffer()?.toString()
          : request.postData()
            ? request.postDataJSON()
            : null,
    });
    if (url.pathname === "/api/files" && method === "GET") {
      const parent = url.searchParams.get("record_id");
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      const account = activeUser;
      listReads.push({ parent, offset, account });
      await readHold.get(parent ?? "");
      if (listStatus !== 200)
        return route.fulfill({
          status: listStatus,
          json: { detail: "Private database path must not be shown" },
        });
      expect(url.searchParams.get("purpose")).toBe("record_attachment");
      expect(url.searchParams.get("deleted")).toBe("exclude");
      const matching = files.filter(
        (file) => file.record_id === parent && !file.is_deleted,
      );
      const available =
        account === userId
          ? matching
          : [
              recordAttachment(
                attachmentId,
                parent ?? recordOneId,
                "Second account guide.pdf",
              ),
            ];
      const items = available.slice(offset, offset + limit);
      const response = pageOf(items, {
        limit,
        offset,
        total: available.length,
      });
      if (listBroken === "foreign")
        response.items = [
          recordAttachment(
            attachmentId,
            recordTwoId,
            "Foreign private file.pdf",
          ),
        ];
      if (listBroken === "pagination")
        response.pagination.count = items.length + 1;
      if (listBroken === "department")
        response.items = items.map((file) => ({
          ...file,
          department_id: departmentId,
          filename: "Foreign private file.pdf",
        }));
      return route.fulfill({ json: response });
    }
    if (url.pathname === "/api/files" && method === "POST") {
      const body = request.postDataJSON() as {
        record_id: string;
        filename: string;
        expected_size: number;
        purpose: string;
      };
      expect(body.purpose).toBe("record_attachment");
      const reserved = {
        ...recordAttachment(pendingAttachmentId, body.record_id, body.filename),
        expected_size: body.expected_size,
        actual_size: null,
        state: "awaiting_upload",
        media_type: null,
      };
      files.push(reserved);
      return route.fulfill({ status: 201, json: reserved });
    }
    const id = url.pathname.split("/")[3];
    const file = files.find((item) => item.id === id);
    if (!file)
      return route.fulfill({ status: 404, json: { detail: "Missing" } });
    if (method === "PUT") {
      const barrier = uploadHold;
      uploadHold = null;
      barrier?.started();
      if (barrier) await barrier.wait;
      file.state =
        uploadMode === "ready-error"
          ? "ready"
          : uploadMode === "awaiting"
            ? "awaiting_upload"
            : uploadMode;
      file.actual_size = file.state === "ready" ? file.expected_size : null;
      if (file.state === "ready") file.media_type = "application/pdf";
      if (uploadMode !== "ready")
        return route.fulfill({
          status: uploadMode === "rejected" ? 422 : 503,
          json: { detail: "Private storage exception must not be shown" },
        });
      return route.fulfill({ json: file });
    }
    if (url.pathname.endsWith("/archive")) {
      const barrier = archiveHold;
      archiveHold = null;
      barrier?.started();
      if (barrier) await barrier.wait;
      if (archiveStatus !== 200)
        return route.fulfill({
          status: archiveStatus,
          json: { detail: "Private archive exception must not be shown" },
        });
      file.is_deleted = true;
      return route.fulfill({ json: file });
    }
    if (url.pathname.endsWith("/content"))
      return route.fulfill({
        contentType: "application/pdf",
        body: Buffer.from("%PDF"),
        headers: {
          "Content-Disposition": 'attachment; filename="Equipment guide.pdf"',
          "X-Content-Type-Options": downloadBroken ? "sniff" : "nosniff",
        },
      });
    if (readbackStatus !== 200)
      return route.fulfill({
        status: readbackStatus,
        json: { detail: "Private status exception must not be shown" },
      });
    return route.fulfill({ json: file });
  });
  const hold = () => {
    const held = gate();
    return {
      began: held.started,
      release: held.release,
      barrier: { started: held.signalStarted, wait: held.wait },
    };
  };
  return {
    views,
    closeRecord: () => {
      viewOptions.deletedRecord = true;
    },
    files,
    calls,
    listReads,
    setListStatus: (value: number) => {
      listStatus = value;
    },
    breakList: (value: typeof listBroken) => {
      listBroken = value;
    },
    setArchiveStatus: (value: number) => {
      archiveStatus = value;
    },
    breakDownload: (value: boolean) => {
      downloadBroken = value;
    },
    setUploadMode: (value: typeof uploadMode) => {
      uploadMode = value;
    },
    setReadbackStatus: (value: number) => {
      readbackStatus = value;
    },
    setUser: (value: string) => {
      activeUser = value;
    },
    holdUpload: () => {
      const held = hold();
      uploadHold = held.barrier;
      return held;
    },
    holdArchive: () => {
      const held = hold();
      archiveHold = held.barrier;
      return held;
    },
    holdList: (parent: string) => {
      const held = hold();
      readHold.set(parent, held.barrier.wait);
      return () => {
        readHold.delete(parent);
        held.release();
      };
    },
  };
}

async function openRecordFiles(page: Page, parent = recordOneId) {
  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${viewId}&record=${parent}`,
  );
  const dialog = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  return dialog.getByRole("tabpanel", { name: "Files", exact: true });
}

const attachmentUpload = {
  name: "Maintenance notes.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from("%PDF"),
};

test("Record files: a settled unfinished upload does not block archiving under a closed record", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  api.setUploadMode("awaiting");
  const files = await openRecordFiles(page);
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await expect(
    files.getByText("Choose the same file to retry this upload."),
  ).toBeVisible();
  api.closeRecord();
  await api.views.triggerInvalidation("records");
  const dialog = page.getByRole("dialog", { name: "Record details" });
  await expect(dialog.getByText("Deleted", { exact: true })).toBeVisible();
  await expect(files.getByLabel("Upload file")).toHaveCount(0);
  const archiveGuide = files.getByRole("button", {
    name: "Archive Equipment guide.pdf",
  });
  await expect(archiveGuide).toBeEnabled();
  await archiveGuide.click();
  await expect(
    files.getByRole("button", { name: "Download Equipment guide.pdf" }),
  ).toHaveCount(0);
  await expect(
    files.getByRole("button", { name: "Check status" }),
  ).toBeVisible();
  api.setArchiveStatus(503);
  await files
    .getByRole("button", { name: "Archive Maintenance notes.pdf" })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("Could not archive the file. Try again.", { exact: true }),
  ).toBeVisible();
  await expect(
    files.getByRole("button", { name: "Check status" }),
  ).toBeVisible();
  api.setArchiveStatus(200);
  await files
    .getByRole("button", { name: "Archive Maintenance notes.pdf" })
    .click();
  await expect(files.getByText("No files attached.")).toBeVisible();
  await expect(files.getByRole("button", { name: "Check status" })).toHaveCount(
    0,
  );
  await expect(files.getByRole("alert")).toHaveCount(0);
  expect(
    api.calls.filter(
      (call) => call.method === "POST" && call.path === "/api/files",
    ),
  ).toHaveLength(1);
  expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
});

for (const terminal of ["purged", "deleting", "archived"] as const) {
  test(`Record files: ${terminal} upload status releases the guard without offering a download`, async ({
    page,
  }) => {
    const api = await installRecordFilesApi(page);
    api.setUploadMode("uploading");
    const files = await openRecordFiles(page);
    await expect(files.getByLabel("Upload file")).toBeEnabled();
    await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
    await expect(
      files.getByRole("button", { name: "Check status" }),
    ).toBeVisible();
    await expect(files.getByLabel("Upload file")).toBeDisabled();
    // The upload reads the file back once itself; change the server state only
    // after that readback has settled and Check status can be clicked.
    await expect(
      files.getByRole("button", { name: "Check status" }),
    ).toBeEnabled();
    const pending = api.files.find((file) => file.id === pendingAttachmentId)!;
    if (terminal === "archived") pending.is_deleted = true;
    else pending.state = terminal;
    await files.getByRole("button", { name: "Check status" }).click();
    await expect(files.getByRole("alert")).toContainText("no longer available");
    await expect(files.getByLabel("Upload file")).toBeEnabled();
    await expect(
      files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
    ).toHaveCount(0);
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });
}

test("Record files: an old account upload producer cannot announce completion in the next account", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  const held = api.holdUpload();
  const files = await openRecordFiles(page);
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await held.began;
  api.setUser(otherAccountId);
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  const dialog = page.getByRole("dialog", { name: "Record details" });
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(
    files.getByRole("button", { name: "Download Second account guide.pdf" }),
  ).toBeVisible();
  held.release();
  await expect(
    page.getByText("Maintenance notes.pdf", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("Maintenance notes.pdf uploaded.", { exact: true }),
  ).toHaveCount(0);
  expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
});

for (const status of [401, 403, 404]) {
  test(`Record files: ${status} read refusal hides cached files and upload recovery data`, async ({
    page,
  }) => {
    const api = await installRecordFilesApi(page);
    const files = await openRecordFiles(page);
    await expect(
      files.getByRole("button", { name: "Download Equipment guide.pdf" }),
    ).toBeVisible();
    api.setUploadMode("uploading");
    await expect(files.getByLabel("Upload file")).toBeEnabled();
    await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
    await expect(
      files.getByRole("button", { name: "Check status" }),
    ).toBeVisible();
    api.setListStatus(status);
    await api.views.triggerInvalidation("files");
    await expect(
      page.getByText("Equipment guide.pdf", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Maintenance notes.pdf", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Check status" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(
      0,
    );
    await expect(page.getByText(/Private database path/)).toHaveCount(0);
  });
}

test("Record files: cached revisits and shared invalidations refresh file reads", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  const files = await openRecordFiles(page);
  await expect(
    files.getByRole("button", { name: "Download Equipment guide.pdf" }),
  ).toBeVisible();
  const initialReads = api.listReads.length;
  const dialog = page.getByRole("dialog", { name: "Record details" });
  await dialog.getByRole("tab", { name: "Details", exact: true }).click();
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(
    files.getByRole("button", { name: "Download Equipment guide.pdf" }),
  ).toBeVisible();
  expect(api.listReads).toHaveLength(initialReads);
  api.files[0].filename = "Updated equipment guide.pdf";
  await api.views.triggerInvalidation("files");
  await expect(
    files.getByRole("button", { name: "Download Updated equipment guide.pdf" }),
  ).toBeVisible();
  api.breakDownload(true);
  await files
    .getByRole("button", { name: "Download Updated equipment guide.pdf" })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText(/invalid attachment response/),
  ).toBeVisible();
  api.files[0].filename = "Resynced equipment guide.pdf";
  await sendOpenViewEvent(page, "resync");
  await expect(
    files.getByRole("button", {
      name: "Download Resynced equipment guide.pdf",
    }),
  ).toBeVisible();
  expect(api.listReads.length).toBeGreaterThan(initialReads);
});

for (const broken of ["foreign", "department", "pagination"] as const) {
  test(`Record files: ${broken} list responses fail safely and pagination retries complete the list`, async ({
    page,
  }) => {
    const api = await installRecordFilesApi(page);
    api.breakList(broken);
    const files = await openRecordFiles(page);
    await expect(files.getByRole("alert")).toBeVisible();
    await expect(files.getByRole("button", { name: /^Download/ })).toHaveCount(
      0,
    );
    await expect(page.getByText("Foreign private file.pdf")).toHaveCount(0);
    api.breakList(null);
    for (let index = 0; index < 26; index += 1)
      api.files.push(
        recordAttachment(
          `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
          recordOneId,
          `Manual ${index + 1}.pdf`,
        ),
      );
    await files
      .getByRole("button", {
        name: "Try again",
        description: /invalid attachment response/,
      })
      .click();
    await expect(
      files.getByRole("button", { name: "Download Manual 19.pdf" }),
    ).toBeVisible();
    api.setListStatus(503);
    await files
      .getByRole("button", { name: "Load more", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(files.getByRole("alert")).toBeVisible();
    await expect(
      files.getByRole("button", { name: "Download Equipment guide.pdf" }),
    ).toBeVisible();
    api.setListStatus(200);
    await files.getByRole("button", { name: "Try again" }).click();
    await expect(
      files.getByRole("button", { name: "Download Manual 26.pdf" }),
    ).toBeVisible();
    expect(api.listReads.filter((read) => read.offset === 15)).toHaveLength(2);
    await expect(
      files.getByRole("button", { name: "Load more", exact: true }),
    ).toHaveCount(0);
    await api.views.triggerInvalidation("files");
    await expect(files.getByText("New updates available")).toBeVisible();
    await expect(
      files.getByRole("button", { name: "Download Manual 26.pdf" }),
    ).toBeVisible();
    await files.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(
      files.getByRole("button", { name: "Download Manual 26.pdf" }),
    ).toHaveCount(0);
    await expect(
      files.getByRole("button", { name: "Load more", exact: true }),
    ).toBeVisible();
    // Another writer archived later rows after the first page was read.
    // A terminal empty page beyond the new total is still a valid response.
    api.files.splice(3);
    await files
      .getByRole("button", { name: "Load more", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      files.getByRole("button", { name: "Load more", exact: true }),
    ).toHaveCount(0);
    await expect(files.getByRole("alert")).toHaveCount(0);
  });
}

test("Record files: an uncertain committed upload is read back without reserving or sending it twice", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  api.setUploadMode("ready-error");
  const files = await openRecordFiles(page);
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await expect(
    files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
  ).toBeVisible();
  expect(
    api.calls.filter(
      (call) => call.method === "POST" && call.path === "/api/files",
    ),
  ).toHaveLength(1);
  expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  expect(
    api.calls.filter(
      (call) =>
        call.method === "GET" &&
        call.path === `/api/files/${pendingAttachmentId}`,
    ),
  ).toHaveLength(1);
  await expect(page.getByText(/Private storage exception/)).toHaveCount(0);
});

test("Record files: unresolved uploads survive tab unmount and require a matching explicit retry", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  api.setUploadMode("awaiting");
  api.setReadbackStatus(503);
  const files = await openRecordFiles(page);
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await expect(
    files.getByRole("button", { name: "Check status" }),
  ).toBeVisible();
  await expect(files.getByLabel("Upload file")).toBeDisabled();
  await api.views.triggerInvalidation("files");
  await sendOpenViewEvent(page, "resync");
  const dialog = page.getByRole("dialog", { name: "Record details" });
  await dialog.getByRole("tab", { name: "Details", exact: true }).click();
  api.setReadbackStatus(200);
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(
    files.getByText("Choose the same file to retry this upload."),
  ).toBeVisible();
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files
    .getByLabel("Upload file")
    .setInputFiles({ ...attachmentUpload, name: "Wrong file.pdf" });
  await expect(files.getByRole("alert")).toContainText(
    "same file name and size",
  );
  expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  api.setUploadMode("ready");
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await expect(
    files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
  ).toBeVisible();
  expect(
    api.calls.filter(
      (call) => call.method === "POST" && call.path === "/api/files",
    ),
  ).toHaveLength(1);
  expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(2);
});

test("Record files: in-flight upload results cannot follow another record or a changed account", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  const held = api.holdUpload();
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page
    .getByRole("button", { name: "Centrifugal pump 04", exact: true })
    .click();
  const initialDialog = page.getByRole("dialog", { name: "Record details" });
  await openedSheet(initialDialog);
  await initialDialog.getByRole("tab", { name: "Files", exact: true }).click();
  const files = initialDialog.getByRole("tabpanel", {
    name: "Files",
    exact: true,
  });
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await held.began;
  await expect(files.getByLabel("Upload file")).toBeDisabled();
  const dialog = page.getByRole("dialog", { name: "Record details" });
  await dialog.getByRole("tab", { name: "Details", exact: true }).click();
  await dialog.getByRole("button", { name: "Next record" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Cooling panel 02", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(files.getByText("No files attached.")).toBeVisible();
  held.release();
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("Maintenance notes.pdf uploaded.", { exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Previous record" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Centrifugal pump 04", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(
    files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
  ).toBeVisible();
  expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  api.setUser(otherAccountId);
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(
    page.getByText("Maintenance notes.pdf", { exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(
    files.getByRole("button", { name: "Download Second account guide.pdf" }),
  ).toBeVisible();
  await expect(
    page.getByText("Maintenance notes.pdf", { exact: true }),
  ).toHaveCount(0);
});

for (const role of ["member", "guest"] as const) {
  test(`Record files: ${role} readers download ready files without mutation controls`, async ({
    page,
  }) => {
    const api = await installRecordFilesApi(page, { role });
    api.files.push({
      ...recordAttachment(
        pendingAttachmentId,
        recordOneId,
        "Unfinished scan.pdf",
      ),
      state: "uploading",
      actual_size: null,
    });
    const files = await openRecordFiles(page);
    await expect(
      files.getByRole("button", { name: "Download Equipment guide.pdf" }),
    ).toBeVisible();
    await expect(
      files.getByRole("button", { name: /Download Unfinished/ }),
    ).toHaveCount(0);
    await expect(
      files.getByText("Unfinished scan.pdf", { exact: true }),
    ).toBeVisible();
    await expect(files.getByLabel("Upload file")).toHaveCount(0);
    await expect(files.getByRole("button", { name: /^Archive/ })).toHaveCount(
      0,
    );
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      files
        .getByRole("button", { name: "Download Equipment guide.pdf" })
        .click(),
    ]);
    expect(download.suggestedFilename()).toBe("Equipment guide.pdf");
    const path = await download.path();
    expect(path).not.toBeNull();
    expect((await readFile(path!)).toString()).toBe("%PDF");
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
}

test("Record files: a writer uploads, downloads and archives with guarded list actions", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const files = await openRecordFiles(page);
  await expect(files.getByLabel("Upload file")).toBeEnabled();
  await files.getByLabel("Upload file").setInputFiles(attachmentUpload);
  await expect(
    files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
  ).toBeVisible();
  expect(
    api.calls.find(
      (call) => call.method === "POST" && call.path === "/api/files",
    )?.body,
  ).toEqual({
    purpose: "record_attachment",
    record_id: recordOneId,
    filename: attachmentUpload.name,
    expected_size: 4,
  });
  expect(api.calls.find((call) => call.method === "PUT")?.body).toBe("%PDF");
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("Maintenance notes.pdf uploaded.", { exact: true }),
  ).toBeVisible();
  const held = api.holdArchive();
  await files
    .getByRole("button", { name: "Archive Maintenance notes.pdf" })
    .click();
  await held.began;
  await expect(
    files.getByRole("button", { name: "Archive Maintenance notes.pdf" }),
  ).toBeDisabled();
  await expect(files.getByLabel("Upload file")).toBeDisabled();
  held.release();
  await expect(
    files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
  ).toHaveCount(0);
  expect(
    api.calls.filter(
      (call) => call.path === `/api/files/${pendingAttachmentId}/archive`,
    ),
  ).toHaveLength(1);
  expect(
    await files.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  api.setArchiveStatus(503);
  await files
    .getByRole("button", { name: "Archive Equipment guide.pdf" })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("Could not archive the file. Try again.", { exact: true }),
  ).toBeVisible();
  await expect(
    files.getByRole("button", { name: "Download Equipment guide.pdf" }),
  ).toBeVisible();
  await expect(page.getByText(/Private archive exception/)).toHaveCount(0);
  api.setArchiveStatus(200);
  await files
    .getByRole("button", { name: "Archive Equipment guide.pdf" })
    .click();
  await expect(files.getByText("No files attached.")).toBeVisible();
});

test("Record files: closed records allow archive without uploads", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page, { deleted: true });
  const files = await openRecordFiles(page);
  await expect(files.getByLabel("Upload file")).toHaveCount(0);
  await files
    .getByRole("button", { name: "Archive Equipment guide.pdf" })
    .click();
  await expect(files.getByText("No files attached.")).toBeVisible();
  expect(
    api.calls.filter((call) => call.method === "POST").map((call) => call.path),
  ).toEqual([`/api/files/${attachmentId}/archive`]);
});

test("Record files: local validation writes nothing and a server rejection offers no download", async ({
  page,
}) => {
  const api = await installRecordFilesApi(page);
  const files = await openRecordFiles(page);
  const upload = files.getByLabel("Upload file");
  await expect(upload).toBeEnabled();
  await upload.setInputFiles({ ...attachmentUpload, buffer: Buffer.alloc(0) });
  await expect(files.getByRole("alert")).toContainText("larger than 0 bytes");
  await upload.setInputFiles({
    ...attachmentUpload,
    buffer: Buffer.alloc(25 * 1024 * 1024 + 1),
  });
  await expect(files.getByRole("alert")).toContainText("no larger than 25 MB");
  await upload.setInputFiles({
    ...attachmentUpload,
    name: "x".repeat(256) + ".pdf",
  });
  await expect(files.getByRole("alert")).toContainText("plain file name");
  expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  api.setUploadMode("rejected");
  await upload.setInputFiles(attachmentUpload);
  await expect(files.getByRole("alert")).toContainText("rejected");
  await expect(
    files.getByRole("button", { name: "Download Maintenance notes.pdf" }),
  ).toHaveCount(0);
  await expect(page.getByText(/Private storage exception/)).toHaveCount(0);
});

type QueryDefinition = {
  version: 1;
  logic: "and" | "or";
  columns: { field_id: string; expected_type: string }[];
  filters: {
    field_id: string;
    expected_type: string;
    operator: string;
    value?: string | number | boolean | string[] | null;
  }[];
  sort: {
    field_id: string;
    expected_type: string;
    direction: "asc" | "desc";
  }[];
  deleted: "exclude" | "include" | "only";
  search: string | null;
  search_fields: { field_id: string; expected_type: string }[];
};

type SavedView = {
  id: string;
  module_id: string;
  name: string;
  is_default: boolean;
  definition: QueryDefinition;
  presentation: {
    version: 1;
    layout: "table" | "grid";
    column_field_ids: string[];
    pinned_field_ids: string[];
    density: "comfortable" | "compact";
    wrap: boolean;
    card_size: "comfortable" | "compact";
    primary_field_id: string | null;
    secondary_field_id: string | null;
    group_by_field_id: string | null;
  };
  revision: number;
  is_deleted: boolean;
  can_edit: boolean;
  created_at: string;
  updated_at: string;
};

type SavedViewLayout = SavedView["presentation"]["layout"];

function baseView(): SavedView {
  return wireView<SavedView["definition"], SavedView["presentation"]>({
    id: viewId,
    module_id: moduleId,
    name: "Equipment register",
    definition: {
      version: 1,
      logic: "and",
      columns: [
        { field_id: nameFieldId, expected_type: "text" },
        { field_id: statusFieldId, expected_type: "select" },
      ],
      filters: [],
      sort: [],
      deleted: "exclude",
      search: "pump",
      search_fields: [{ field_id: nameFieldId, expected_type: "text" }],
    },
    presentation: {
      version: 1,
      layout: "table",
      column_field_ids: [nameFieldId, statusFieldId],
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
      card_size: "comfortable",
      primary_field_id: nameFieldId,
      secondary_field_id: null,
      group_by_field_id: null,
    },
    created_at: "2026-09-23T00:00:00Z",
    updated_at: "2026-09-23T00:00:00Z",
  });
}

function record(id: string, name: string, status: string) {
  const statusValue =
    status === "In service"
      ? inServiceChoiceId
      : status === "Inspection due"
        ? inspectionDueChoiceId
        : status;
  return wireRecord({
    id,
    module_id: moduleId,
    data: {
      [nameFieldId]: name,
      [statusFieldId]: statusValue,
      [serialFieldId]: id === recordOneId ? "S" : `SN-${id.slice(-2)}`,
      [unselectedQueryFieldId]: "Do not surface this query-only field",
      [timelineStartFieldId]: "2026-09-01",
      [timelineEndFieldId]: "2026-09-02",
      [calendarDateFieldId]: "2026-09-01T18:30:00.000Z",
      [timelineDeadlineFieldId]: "2026-09-06",
      [timelineProgressFieldId]: "50.00",
      [timelineTimestampDeadlineFieldId]: "2026-09-06T18:30:00.000Z",
    },
    display_values: { [statusFieldId]: status },
    created_at: "2026-09-23T00:00:00Z",
    updated_at: "2026-09-23T00:00:00Z",
    performed_by: userId,
  });
}

async function installViewsApi(
  page: Page,
  options: {
    initialDefault?: boolean;
    initialName?: string;
    initialLayout?: SavedView["presentation"]["layout"];
    initialGroupByFieldId?: string;
    initialPresentation?: Partial<SavedView["presentation"]>;
    disableInitialSearch?: boolean;
    recordName?: string;
    serialFieldName?: string;
    viewerRole?: "admin" | "member";
    deletedRecord?: boolean;
    cardFieldsNotInColumns?: boolean;
    additionalViews?: SavedView[];
    deepViewBeyondBound?: boolean;
    weekStart?: "monday" | "sunday";
    recordTotal?: number;
    recordCount?: number;
    groupCount?: number;
  } = {},
) {
  await installOpenViewEventSource(page);
  let saved = baseView();
  if (options.initialName) saved = { ...saved, name: options.initialName };
  if (options.disableInitialSearch)
    saved = {
      ...saved,
      definition: { ...saved.definition, search: null },
    };
  if (options.cardFieldsNotInColumns) {
    saved = {
      ...saved,
      definition: {
        ...saved.definition,
        columns: [
          ...saved.definition.columns,
          { field_id: serialFieldId, expected_type: "text" },
          { field_id: unselectedQueryFieldId, expected_type: "text" },
        ],
      },
      presentation: {
        ...saved.presentation,
        column_field_ids: [nameFieldId],
        primary_field_id: serialFieldId,
        secondary_field_id: statusFieldId,
      },
    };
  }
  if (options.initialGroupByFieldId) {
    saved = {
      ...saved,
      presentation: {
        ...saved.presentation,
        group_by_field_id: options.initialGroupByFieldId,
      },
    };
  }
  if (options.initialLayout) {
    saved = {
      ...saved,
      presentation: {
        ...saved.presentation,
        layout: options.initialLayout,
      },
    };
  }
  if (options.initialPresentation) {
    saved = {
      ...saved,
      presentation: {
        ...saved.presentation,
        ...options.initialPresentation,
      },
    };
  }
  // The module's shared default view; every view response carries it.
  let defaultViewId: string | null = options.initialDefault ? viewId : null;
  const withDefault = (view: SavedView): SavedView => ({
    ...view,
    is_default: view.id === defaultViewId,
  });
  const createdViews: SavedView[] = [];
  let nextPatchIsStale = false;
  let failNextGroupedQuery = false;
  let nextMutationFailure: "archive" | "restore" | "default-clear" | null =
    null;
  // Only a manager of the module sees save and change controls.
  await page.route("**/api/auth/me", async (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        authMeBody({
          id: userId,
          role: options.viewerRole ?? "admin",
          default_organization_blocked: null,
          access:
            options.viewerRole === "member"
              ? [
                  {
                    department_id: departmentId,
                    module_id: moduleId,
                    level: "write",
                  },
                ]
              : [],
        }),
      ),
    }),
  );
  let nextPatchBarrier: {
    wait: Promise<void>;
    signalStarted: () => void;
  } | null = null;
  const apiRequests: string[] = [];
  const recordQueryRequests: {
    definition: QueryDefinition;
    limit?: number;
    offset?: number;
  }[] = [];
  const groupedQueryRequests: {
    definition: QueryDefinition;
    group_by: { field_id: string; expected_type: string };
    limit: number;
    offset: number;
    group_limit: number;
    group_offset: number;
    selected_group?:
      { kind: "value"; value: string } | { kind: "unspecified" } | null;
  }[] = [];
  const workspace = {
    ...wireWorkspace({
      today: "2026-09-20",
      week_start: options.weekStart ?? "monday",
    }),
    purge_enabled: true as boolean | undefined,
  };
  let workspaceFailure = false;
  let denyRecordQueries = false;
  let deniedRecordId: string | null = null;
  let nextRecordLookupBarrier: {
    wait: Promise<void>;
    signalStarted: () => void;
  } | null = null;
  const kanbanRows = Array.from({ length: 38 }, (_, index) =>
    record(
      `00000000-0000-4000-8000-${(index + 100).toString().padStart(12, "0")}`,
      index < 26
        ? "In service"
        : `Category ${String(index - 25).padStart(2, "0")}`,
      "In service",
    ),
  );
  await page.route("**/api/workspace", (route) =>
    route.fulfill(
      workspaceFailure
        ? {
            status: 503,
            json: { detail: "Organization settings temporarily unavailable" },
          }
        : { json: workspace },
    ),
  );
  await page.route("**/api/departments**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: departmentId,
            department_name: "Field service",
            created_at: "2026-09-23T00:00:00Z",
            updated_at: "2026-09-23T00:00:00Z",
            deleted_at: null,
            is_deleted: false,
            performed_by: null,
          },
        ],
        pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
      },
    }),
  );
  await page.route("**/api/views**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    apiRequests.push(`${request.method()} ${url.pathname}${url.search}`);
    if (url.pathname === "/api/views/data-sources") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(
            [
              {
                id: moduleId,
                name: "Equipment",
                department_id: departmentId,
                title_field_id: null,
              },
            ],
            { limit: 100 },
          ),
        ),
      });
    }
    if (url.pathname === `/api/views/data-sources/${moduleId}/fields`) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(
            [
              wireField({
                id: nameFieldId,
                module_id: moduleId,
                name: "Equipment name",
                type: "text",
                required: true,
                position: 0,
              }),
              wireField({
                id: statusFieldId,
                module_id: moduleId,
                name: "Status",
                type: "select",
                position: 1,
                config: {
                  options: [
                    { id: inServiceChoiceId, label: "In service" },
                    { id: inspectionDueChoiceId, label: "Inspection due" },
                  ],
                },
              }),
              wireField({
                id: serialFieldId,
                module_id: moduleId,
                name: options.serialFieldName ?? "Serial number",
                type: "text",
                position: 2,
              }),
              wireField({
                id: unselectedQueryFieldId,
                module_id: moduleId,
                name: "Unselected query field",
                type: "text",
                position: 3,
              }),
              wireField({
                id: timelineStartFieldId,
                module_id: moduleId,
                name: "Start date",
                type: "date",
                position: 4,
              }),
              wireField({
                id: timelineEndFieldId,
                module_id: moduleId,
                name: "End date",
                type: "date",
                position: 5,
              }),
              wireField({
                id: calendarDateFieldId,
                module_id: moduleId,
                name: "Scheduled at",
                type: "datetime",
                position: 6,
              }),
              wireField({
                id: timelineDeadlineFieldId,
                module_id: moduleId,
                name: "Deadline",
                type: "date",
                position: 7,
              }),
              wireField({
                id: timelineProgressFieldId,
                module_id: moduleId,
                name: "Progress",
                type: "decimal",
                position: 8,
              }),
              wireField({
                id: timelineTimestampDeadlineFieldId,
                module_id: moduleId,
                name: "Timestamp deadline",
                type: "datetime",
                position: 9,
              }),
              wireField({
                id: numberFieldId,
                module_id: moduleId,
                name: "Measurement",
                type: "number",
                position: 10,
              }),
              wireField({
                id: integerFieldId,
                module_id: moduleId,
                name: "Item count",
                type: "int",
                position: 11,
              }),
            ],
            { limit: 100 },
          ),
        ),
      });
    }
    if (url.pathname === "/api/views" && request.method() === "POST") {
      const body = request.postDataJSON() as {
        module_id: string;
        name: string;
        is_default: boolean;
        definition: QueryDefinition;
        presentation: SavedView["presentation"];
      };
      if (body.is_default) defaultViewId = duplicateViewId;
      const created: SavedView = {
        ...saved,
        id: duplicateViewId,
        module_id: body.module_id,
        name: body.name,
        is_default: body.is_default,
        definition: body.definition,
        presentation: body.presentation,
        revision: 1,
        is_deleted: false,
        can_edit: true,
        created_at: "2026-09-23T00:00:00Z",
        updated_at: "2026-09-23T00:00:00Z",
      };
      createdViews.push(created);
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(created),
      });
    }
    if (url.pathname === "/api/views" && request.method() === "GET") {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 100);
      if (options.deepViewBeyondBound) {
        const total = 101;
        const items = Array.from(
          { length: Math.min(limit, Math.max(0, total - offset)) },
          (_, index) => {
            const absoluteIndex = offset + index;
            const sequence = (offset + index + 1)
              .toString(16)
              .padStart(12, "0");
            if (absoluteIndex === total - 1) return withDefault(saved);
            // The older views are separate, active records: archiving or
            // restoring the deep-linked view must not change them.
            return {
              ...withDefault(saved),
              id: `10000000-0000-4000-8000-${sequence}`,
              name: `Older view ${offset + index + 1}`,
              is_deleted: false,
            };
          },
        );
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(pageOf(items, { limit, offset, total })),
        });
      }
      const includeDeleted = url.searchParams.get("deleted") === "include";
      const allViews = [
        saved,
        ...(options.additionalViews ?? []),
        ...createdViews,
      ];
      const views = allViews
        .filter(
          (view) =>
            view.module_id === url.searchParams.get("module_id") &&
            (includeDeleted || !view.is_deleted),
        )
        .map(withDefault);
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pageOf(views, { limit, offset })),
      });
    }
    if (url.pathname === `/api/views/${viewId}` && request.method() === "GET") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(withDefault(saved)),
      });
    }
    if (
      url.pathname === `/api/views/${viewId}` &&
      request.method() === "PATCH"
    ) {
      const barrier = nextPatchBarrier;
      if (barrier) {
        nextPatchBarrier = null;
        barrier.signalStarted();
        await barrier.wait;
      }
      if (nextPatchIsStale) {
        nextPatchIsStale = false;
        saved = {
          ...saved,
          revision: saved.revision + 1,
          definition: { ...saved.definition, search: "external edit" },
        };
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            detail: {
              code: "stale_revision",
              message: "View changed; reload before saving",
              current_revision: saved.revision,
            },
          }),
        });
      }
      const body = request.postDataJSON() as {
        revision: number;
        name?: string;
        is_default?: boolean;
        definition?: QueryDefinition;
        presentation?: SavedView["presentation"];
      };
      if (
        body.is_default === false &&
        nextMutationFailure === "default-clear"
      ) {
        nextMutationFailure = null;
        return route.fulfill({
          status: 500,
          headers: answeredHeaders,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Default could not be cleared." }),
        });
      }
      if (body.revision !== saved.revision) {
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ detail: { code: "stale_revision" } }),
        });
      }
      saved = {
        ...saved,
        revision: saved.revision + 1,
        name: body.name ?? saved.name,
        definition: body.definition ?? saved.definition,
        presentation: body.presentation ?? saved.presentation,
        updated_at: new Date().toISOString(),
      };
      if (body.is_default === true) defaultViewId = viewId;
      if (body.is_default === false && defaultViewId === viewId)
        defaultViewId = null;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(withDefault(saved)),
      });
    }
    if (
      url.pathname === `/api/views/${viewId}` &&
      request.method() === "DELETE"
    ) {
      if (nextMutationFailure === "archive") {
        nextMutationFailure = null;
        return route.fulfill({
          status: 500,
          headers: answeredHeaders,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Archive temporarily failed." }),
        });
      }
      saved = { ...saved, revision: saved.revision + 1, is_deleted: true };
      if (defaultViewId === viewId) defaultViewId = null;
      return route.fulfill({ status: 204, body: "" });
    }
    if (
      url.pathname === `/api/views/${viewId}/restore` &&
      request.method() === "POST"
    ) {
      if (nextMutationFailure === "restore") {
        nextMutationFailure = null;
        return route.fulfill({
          status: 500,
          headers: answeredHeaders,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Restore temporarily failed." }),
        });
      }
      saved = { ...saved, revision: saved.revision + 1, is_deleted: false };
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(withDefault(saved)),
      });
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: "{}",
    });
  });
  // Every records read needs records.read, so a denied account loses them all.
  await page.route("**/api/records/aggregate-query", (route: Route) =>
    denyRecordQueries
      ? route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Forbidden" }),
        })
      : route.fallback(),
  );
  await page.route("**/api/records/query", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      definition: QueryDefinition;
      limit?: number;
      offset?: number;
    };
    recordQueryRequests.push(body);
    if (denyRecordQueries) {
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Forbidden" }),
      });
    }
    const search = body.definition.search?.toLowerCase() ?? "";
    if (nextRecordLookupBarrier && search.includes("-")) {
      const barrier = nextRecordLookupBarrier;
      nextRecordLookupBarrier = null;
      barrier.signalStarted();
      await barrier.wait;
    }
    const firstRecord = record(
      recordOneId,
      options.recordName ?? "Centrifugal pump 04",
      "In service",
    );
    const regularRows = [
      options.deletedRecord
        ? {
            ...firstRecord,
            deleted_at: "2026-09-24T00:00:00Z",
            is_deleted: true,
          }
        : firstRecord,
      record(recordTwoId, "Cooling panel 02", "Inspection due"),
      ...Array.from(
        { length: Math.max(0, (options.recordCount ?? 30) - 2) },
        (_, index) =>
          record(
            `00000000-0000-4000-8000-${(index + 32).toString().padStart(12, "0")}`,
            index === 0 ? "Compressor 01" : `Equipment ${index + 3}`,
            "In service",
          ),
      ),
    ];
    const allRows = [
      ...regularRows,
      ...(kanbanRows.some((row) => row.id.toLowerCase() === search)
        ? kanbanRows
        : []),
    ].filter(
      (row) =>
        row.id !== deniedRecordId &&
        (!search ||
          row.id.toLowerCase().includes(search) ||
          String(row.data[nameFieldId]).toLowerCase().includes(search)),
    );
    const limit = body.limit ?? 25;
    const offset = body.offset ?? 0;
    const requestedFieldIds = new Set(
      body.definition.columns.map(({ field_id }) => field_id),
    );
    const rows = allRows.slice(offset, offset + limit).map((row) => ({
      ...row,
      data: Object.fromEntries(
        Object.entries(row.data).filter(([fieldId]) =>
          requestedFieldIds.has(fieldId),
        ),
      ),
    }));
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        pageOf(rows, {
          limit,
          offset,
          total: options.recordTotal ?? allRows.length,
        }),
      ),
    });
  });
  await page.route("**/api/records/grouped-query", async (route: Route) => {
    const body = route
      .request()
      .postDataJSON() as (typeof groupedQueryRequests)[number];
    groupedQueryRequests.push(body);
    if (failNextGroupedQuery) {
      failNextGroupedQuery = false;
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Private grouped failure canary" }),
      });
    }
    const rows =
      options.groupCount !== undefined
        ? Array.from({ length: options.groupCount }, (_, index) =>
            record(
              `00000000-0000-4000-8000-${String(index + 300).padStart(12, "0")}`,
              `Group ${index + 1} record`,
              `Group ${index + 1}`,
            ),
          )
        : kanbanRows;
    const fieldId = body.group_by.field_id;
    const groupValue = (row: ReturnType<typeof record>) =>
      (row.data as Record<string, unknown>)[fieldId];
    const groupLabel = (value: string) => {
      const row = rows.find(
        (candidate) => String(groupValue(candidate) ?? "") === value,
      );
      const display = Object.entries(row?.display_values ?? {}).find(
        ([id]) => id === fieldId,
      )?.[1];
      return typeof display === "string" ? display : value;
    };
    const groups = Array.from(
      new Set(rows.map((row) => String(groupValue(row) ?? ""))),
    )
      .sort((left, right) => left.localeCompare(right))
      .map((value) => ({
        value,
        label: groupLabel(value),
        count: rows.filter((row) => String(groupValue(row) ?? "") === value)
          .length,
      }));
    const groupOffset = body.group_offset ?? 0;
    const groupLimit = body.group_limit ?? 12;
    const selectedGroup = body.selected_group ?? null;
    const selectedRows =
      selectedGroup?.kind === "value"
        ? rows.filter((row) => groupValue(row) === selectedGroup.value)
        : [];
    const offset = body.offset ?? 0;
    const limit = body.limit ?? 25;
    const selectedFieldIds = new Set(
      saved.definition.columns.map(({ field_id }) => field_id),
    );
    const items = selectedRows.slice(offset, offset + limit).map((row) => ({
      ...row,
      data: Object.fromEntries(
        Object.entries(row.data).filter(([id]) => selectedFieldIds.has(id)),
      ),
    }));
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        items,
        pagination:
          selectedGroup === null
            ? null
            : {
                limit,
                offset,
                count: items.length,
                total: selectedRows.length,
                has_more: offset + items.length < selectedRows.length,
                total_is_capped: false,
              },
        groups: groups.slice(groupOffset, groupOffset + groupLimit),
        group_pagination: {
          limit: groupLimit,
          offset: groupOffset,
          count: Math.min(groupLimit, Math.max(0, groups.length - groupOffset)),
          total: groups.length,
          has_more: groupOffset + groupLimit < groups.length,
          total_is_capped: false,
        },
        selected_group: selectedGroup,
      }),
    });
  });
  return {
    workspace,
    failWorkspaceRead: (failed: boolean) => {
      workspaceFailure = failed;
    },
    requests: apiRequests,
    triggerInvalidation: (entity: string) =>
      sendOpenViewEvent(page, "invalidate", { entity }),
    makeNextPatchStale: () => {
      nextPatchIsStale = true;
    },
    rejectNextMutation: (mutation: "archive" | "restore" | "default-clear") => {
      nextMutationFailure = mutation;
    },
    pauseNextPatch: () => {
      const patch = gate();
      nextPatchBarrier = {
        wait: patch.wait,
        signalStarted: patch.signalStarted,
      };
      return { started: patch.started, release: patch.release };
    },
    saved: () => saved,
    changeSavedViewElsewhere: (search: string) => {
      saved = {
        ...saved,
        revision: saved.revision + 1,
        definition: { ...saved.definition, search },
        updated_at: new Date().toISOString(),
      };
    },
    createdViews: () => createdViews,
    defaultView: () => defaultViewId,
    changeDefaultElsewhere: (viewId: string) => {
      defaultViewId = viewId;
    },
    recordQueryRequests,
    denyRecordQueries() {
      denyRecordQueries = true;
    },
    allowRecordQueries() {
      denyRecordQueries = false;
    },
    denyRecordId: (id: string) => {
      deniedRecordId = id;
    },
    pauseNextRecordLookup: () => {
      const lookup = gate();
      nextRecordLookupBarrier = {
        wait: lookup.wait,
        signalStarted: lookup.signalStarted,
      };
      return { started: lookup.started, release: lookup.release };
    },
    groupedQueryRequests,
    failNextGroupedQuery: () => {
      failNextGroupedQuery = true;
    },
  };
}

const filterBar = (page: Page) =>
  page.getByRole("region", { name: "Search Equipment controls" });

const filterFieldNames: Record<string, string> = {
  [nameFieldId]: "Equipment name",
  [statusFieldId]: "Status",
  [serialFieldId]: "Serial number",
  [unselectedQueryFieldId]: "Unselected query field",
  [timelineStartFieldId]: "Start date",
  [timelineEndFieldId]: "End date",
  [calendarDateFieldId]: "Scheduled at",
  [timelineDeadlineFieldId]: "Deadline",
  [timelineProgressFieldId]: "Progress",
  [timelineTimestampDeadlineFieldId]: "Timestamp deadline",
  [numberFieldId]: "Measurement",
  [integerFieldId]: "Item count",
};

async function openFilterChip(page: Page, label: string) {
  const bar = filterBar(page);
  const dialog = page.getByRole("dialog", { name: `${label} filter` });
  if (!(await dialog.isVisible())) {
    await bar
      .getByRole("button", {
        name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`),
      })
      .first()
      .click();
  }
  await expect(dialog).toBeVisible();
  return dialog;
}

async function addFilterForField(page: Page, fieldId: string) {
  const label = filterFieldNames[fieldId];
  if (!label) throw new Error(`Unknown filter field ${fieldId}`);
  const bar = filterBar(page);
  const dialog = page.getByRole("dialog", { name: `${label} filter` });
  if (fieldId === statusFieldId) {
    if (!(await dialog.isVisible()))
      await bar
        .getByRole("button", { name: /^Status:/ })
        .first()
        .click();
    await expect(dialog).toBeVisible();
    return dialog;
  }
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

async function chooseStatusChoice(page: Page, label: string) {
  const dialog = await openFilterChip(page, "Status");
  await dialog.getByRole("checkbox", { name: new RegExp(`^${label}`) }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

async function openLayoutSettings(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Layout settings" });
  // Layout settings sit at the foot of the Layout menu (OD4).
  if (!(await dialog.isVisible())) {
    await page.getByRole("button", { name: /^Layout: / }).click();
    await page.getByRole("menuitem", { name: "Layout settings…" }).click();
  }
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openColumns(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Columns" });
  if (!(await dialog.isVisible())) {
    const button = page.getByRole("button", { name: "Columns", exact: true });
    // On a phone Columns is in the view menu.
    if (await button.isVisible()) await button.click();
    else {
      await page.getByRole("button", { name: "More view actions" }).click();
      await page.getByRole("menuitem", { name: "Columns…" }).click();
    }
  }
  await expect(dialog).toBeVisible();
  return dialog;
}

async function closeDialog(dialog: Locator) {
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
}

async function setLayoutFromSettings(page: Page, layout: SavedViewLayout) {
  const dialog = await openLayoutSettings(page);
  await dialog.getByLabel("Presentation layout").selectOption(layout);
  await closeDialog(dialog);
}

async function expectLayoutFromSettings(page: Page, layout: SavedViewLayout) {
  const dialog = await openLayoutSettings(page);
  await expect(dialog.getByLabel("Presentation layout")).toHaveValue(layout);
  await closeDialog(dialog);
}

/** The saved view the header's view picker shows. */
function selectedView(page: Page) {
  return page
    .getByRole("combobox", { name: "Saved view" })
    .locator("option:checked");
}

/** Picks a layout from the Layout menu (OD4). */
async function chooseLayout(page: Page, name: string) {
  await page.getByRole("button", { name: /^Layout: / }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

async function openArchivedViews(page: Page) {
  await page.getByRole("button", { name: "More view actions" }).click();
  await page.getByRole("menuitem", { name: /^Archived views/ }).click();
}

async function openViewAction(page: Page, action: string) {
  await page.getByRole("button", { name: "More view actions" }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("membership View filters select choices by label and submit stable IDs", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const filtersRegion = await addFilterForField(page, statusFieldId);
  await filtersRegion.getByRole("button", { name: "More options" }).click();
  const operator = filtersRegion.getByRole("combobox", {
    name: "Condition",
  });
  await operator.selectOption("in");

  await filtersRegion.getByRole("checkbox", { name: /^In service/ }).check();
  await filtersRegion
    .getByRole("checkbox", { name: /^Inspection due/ })
    .check();
  const expectedMembershipFilter = {
    field_id: statusFieldId,
    expected_type: "select",
    operator: "in",
    value: [inServiceChoiceId, inspectionDueChoiceId],
  };
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === statusFieldId &&
            JSON.stringify(filter.value) ===
              JSON.stringify(expectedMembershipFilter.value),
        ),
      ),
    )
    .toBe(true);
  const submittedQueryFilter = api.recordQueryRequests
    .find(({ definition }) =>
      definition.filters.some(
        (filter) =>
          filter.field_id === statusFieldId &&
          JSON.stringify(filter.value) ===
            JSON.stringify(expectedMembershipFilter.value),
      ),
    )
    ?.definition.filters.find((filter) => filter.field_id === statusFieldId);
  expect(submittedQueryFilter).toEqual(expectedMembershipFilter);
  const saveRequestPromise = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === `/api/views/${viewId}` && request.method() === "PATCH"
    );
  });
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await saveRequestPromise;
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Equipment register” was saved." }),
  ).toHaveText("“Equipment register” was saved.");
  expect(api.saved().definition.filters).toEqual([
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "in",
      value: [inServiceChoiceId, inspectionDueChoiceId],
    },
  ]);
});

test("UF-C3.3: switching scalar and membership View filters clears incompatible values", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const filtersRegion = await addFilterForField(page, statusFieldId);
  await filtersRegion.getByRole("button", { name: "More options" }).click();
  const operator = filtersRegion.getByRole("combobox", {
    name: "Condition",
  });
  await filtersRegion.getByRole("checkbox", { name: /^In service/ }).check();
  await operator.selectOption("in");
  await expect(
    filtersRegion.getByRole("checkbox", { name: /^In service/ }),
  ).not.toBeChecked();
  await expect(
    filtersRegion.getByText("Not applied yet: choose a value."),
  ).toBeVisible();
  await filtersRegion.getByRole("checkbox", { name: /^In service/ }).check();
  await filtersRegion
    .getByRole("checkbox", { name: /^Inspection due/ })
    .check();
  await operator.selectOption("eq");
  await expect(
    filtersRegion.getByRole("checkbox", { name: /^In service/ }),
  ).not.toBeChecked();
  await expect(
    filtersRegion.getByRole("checkbox", { name: /^Inspection due/ }),
  ).not.toBeChecked();
  await expect(
    filtersRegion.getByText("Not applied yet: choose a value."),
  ).toBeVisible();
  // N6-6: closing an empty filter removes it without sending a view write.
  await page.keyboard.press("Escape");
  await expect(filtersRegion).toBeHidden();
  await expect(
    filterBar(page).getByRole("button", { name: "Status: any" }),
  ).toBeVisible();
  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual(
    [],
  );
});

// TASK-0061 rules 4 and 6 (Human Owner, 2026-11-14): a disabled primary
// says why; a busy primary keeps its width, shows its pending label, and
// ignores presses.
test("Save view in the save dialog says why it waits, then shows its busy label at the same width while the save runs", async ({
  page,
}) => {
  await installViewsApi(page);
  const held = gate();
  let creates = 0;
  await page.route("**/api/views", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    creates += 1;
    held.signalStarted();
    await held.wait;
    await route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page.getByRole("searchbox", { name: "Search Equipment" }).fill("valve");
  await expect(page).toHaveURL(/[?&]changes=/);
  await page.getByRole("button", { name: "Save as new view" }).click();
  const dialog = page.getByRole("dialog", { name: "Save view" });
  const save = dialog.getByRole("button", { name: "Save view", exact: true });
  // Rule 6: a blocked primary stays focusable and says why. Soft, so a red
  // run also reports the busy assertions below.
  await expect(save).toBeDisabled();
  await expect.soft(save).toHaveAccessibleDescription("Name the view first.");
  await dialog.getByLabel("View name").fill("Valves");
  await expect(save).toBeEnabled();
  const restingWidth = await save.evaluate(
    (element) => (element as HTMLElement).offsetWidth,
  );
  await save.click();
  await held.started;
  // Rule 4: while the save runs, the same button reads its pending label,
  // is busy, ignores presses, and keeps its width.
  const busy = dialog.getByRole("button", {
    name: "Saving saved view…",
    exact: true,
  });
  await expect(busy).toHaveAttribute("aria-busy", "true");
  await expect(busy).toBeDisabled();
  expect(
    await busy.evaluate((element) => (element as HTMLElement).offsetWidth),
  ).toBe(restingWidth);
  held.release();
  await expect(dialog).toHaveCount(0);
  expect(creates).toBe(1);
});

test("choosing a Views filter field from the Filter menu with the keyboard opens its popover", async ({
  page,
}) => {
  await installViewsApi(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const addFilter = filterBar(page).getByRole("button", {
    name: "Filter",
    exact: true,
  });
  await addFilter.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: "Add filter" })).toBeVisible();
  await page.keyboard.press("s");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Serial number filter" }),
  ).toBeVisible();
});

test("UF-C3.1 UF-C3.3: clearing a number View filter stays blank instead of querying zero", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const filtersRegion = await addFilterForField(page, numberFieldId);

  const value = filtersRegion.getByLabel("At least");
  await value.fill("12.5");
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === numberFieldId &&
            filter.operator === "between" &&
            JSON.stringify(filter.value) ===
              JSON.stringify({ min: 12.5, max: null }),
        ),
      ),
    )
    .toBe(true);
  const requestCountBeforeClear = api.recordQueryRequests.length;

  await value.fill("");
  await expect(value).toHaveValue("");
  await expect(
    filtersRegion.getByText("Not applied yet: choose a value."),
  ).toBeVisible();
  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual(
    [],
  );
  expect(
    api.recordQueryRequests
      .slice(requestCountBeforeClear)
      .some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === numberFieldId &&
            (filter.value === 0 ||
              JSON.stringify(filter.value) ===
                JSON.stringify({ min: 0, max: null })),
        ),
      ),
  ).toBe(false);
});

test("unsafe integer View filters fail locally without sending a rounded value", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  const filtersRegion = await addFilterForField(page, integerFieldId);
  const recordReadsBefore = api.recordQueryRequests.length;

  const valueInput = filtersRegion.getByLabel("At least");
  for (const value of ["9007199254740993", "1.0000000000000001"]) {
    await valueInput.fill(value);

    await expect(valueInput).toHaveValue(value);
    await expect(valueInput).toHaveAttribute("aria-invalid", "true");
    await expect(valueInput).toHaveAttribute(
      "aria-describedby",
      "openview-filter-value-error-0",
    );
    await expect(
      filtersRegion.getByText(
        "Enter a whole number from -9007199254740991 to 9007199254740991.",
        { exact: true },
      ),
    ).toBeVisible();
    expect(
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === integerFieldId &&
            filter.value !== "" &&
            filter.value !== null &&
            filter.value !== undefined,
        ),
      ),
    ).toBe(false);
  }
  // The list keeps its last result and reads nothing.
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  expect(api.recordQueryRequests).toHaveLength(recordReadsBefore);
  await expect(
    page.getByRole("button", { name: "Save view", exact: true }),
  ).toBeDisabled();
});

test("UF-C3.1 UF-C3.2: an added filter row applies only when complete; the list, quick filter, and Export stay", async ({
  page,
}) => {
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    viewerRole: "member",
  });
  const countRequests: { definition: { filters: unknown[] } }[] = [];
  await page.route("**/api/records/aggregate-query", async (route) => {
    const body = route.request().postDataJSON() as {
      definition: { filters: unknown[] };
      limit: number;
      offset: number;
    };
    countRequests.push(body);
    await route.fulfill({
      json: {
        items: [
          {
            key: inServiceChoiceId,
            label: "In service",
            value: "29",
            record_count: 29,
          },
        ],
        pagination: {
          limit: body.limit,
          offset: body.offset,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
      },
    });
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  const statusDialog = await openFilterChip(page, "Status");
  await expect(
    statusDialog.getByRole("checkbox", { name: /^In service/ }),
  ).toBeVisible();
  await expect(statusDialog.getByText("29", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  const recordReadsBefore = api.recordQueryRequests.length;
  const countReadsBefore = countRequests.length;

  const filtersRegion = await addFilterForField(page, nameFieldId);
  await expect(
    filtersRegion.getByText("Not applied yet: choose a value.", {
      exact: true,
    }),
  ).toBeVisible();
  // No early error, no banner, no active chip: the list keeps its last result.
  // (The page's route announcer is an empty alert.)
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(
    0,
  );
  await expect(
    bar.getByRole("button", { name: /^Remove filter: / }),
  ).toHaveCount(0);
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Export", exact: true }),
  ).toBeEnabled();
  expect(api.recordQueryRequests).toHaveLength(recordReadsBefore);
  expect(countRequests).toHaveLength(countReadsBefore);

  await filtersRegion
    .getByRole("textbox", { name: "Contains", exact: true })
    .fill("pump");
  await expect(
    bar.getByRole("button", { name: "Equipment name: contains pump" }),
  ).toBeVisible();
  await expect(
    filtersRegion.getByText("Not applied yet: choose a value."),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === nameFieldId &&
            filter.operator === "contains" &&
            filter.value === "pump",
        ),
      ),
    )
    .toBe(true);
  // No read ever carried the unfinished condition.
  expect(
    api.recordQueryRequests.some(({ definition }) =>
      definition.filters.some((filter) => filter.value === ""),
    ),
  ).toBe(false);
});

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
] as const) {
  test(`closing an empty new filter removes it with no write on ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = await installViewsApi(page);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const filtersRegion = await addFilterForField(page, statusFieldId);
    await page.keyboard.press("Escape");
    await expect(filtersRegion).toHaveCount(0);
    await expect(
      filterBar(page).getByRole("button", { name: "Status: any" }),
    ).toBeVisible();
    await expect(
      filterBar(page).getByRole("button", { name: /^Remove filter: / }),
    ).toHaveCount(0);
    expect(
      api.requests.filter((request) => !request.startsWith("GET ")),
    ).toEqual([]);
  });
}

test("UF-C3.4: an unsafe number keeps its error under the field and the list keeps its last result", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  const filtersRegion = await addFilterForField(page, integerFieldId);
  const recordReadsBefore = api.recordQueryRequests.length;

  await filtersRegion.getByLabel("At least").fill("9007199254740993");

  await expect(
    filtersRegion.getByText(
      "Enter a whole number from -9007199254740991 to 9007199254740991.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  expect(api.recordQueryRequests).toHaveLength(recordReadsBefore);
});

test("server-backed Views preserve edits through save, conflict, archive, restore, and module default changes", async ({
  page,
}) => {
  const api = await installViewsApi(page);

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Equipment" }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    viewId,
  );
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  // The header's meta line names the department (OD1).
  await expect(page.getByText(/^Field service · /)).toBeVisible();
  await expect(
    page.getByRole("searchbox", { name: "Search Equipment" }),
  ).toHaveValue("pump");
  await expect(page.getByText("No active filters")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save view" })).toHaveCount(0);
  await openViewAction(page, "Rename view…");
  const renameDialog = page.getByRole("dialog", { name: "Rename view" });
  await expect(renameDialog).toBeVisible();
  await renameDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(
    new RegExp(`module=${moduleId}.*view=${viewId}`),
  );

  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await search.fill("panel");
  await expect(page.getByText("Cooling panel 02")).toBeVisible();
  await expect(page.getByText("Centrifugal pump 04")).toHaveCount(0);
  // The department's Dashboard row leaves the module page (BD1).
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  const discardDialog = page.getByRole("alertdialog", {
    name: "Discard unsaved view changes?",
  });
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page).toHaveURL(
    new RegExp(`module=${moduleId}.*view=${viewId}`),
  );
  const firstSave = api.pauseNextPatch();
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await firstSave.started;
  await search.fill("panel 02");
  firstSave.release();
  await expect(
    page.getByRole("status").filter({ hasText: "newer edits remain" }),
  ).toHaveText(
    "“Equipment register” was saved. Your newer edits remain open as an unsaved draft.",
  );
  await expect(search).toHaveValue("panel 02");
  expect(api.saved().definition.search).toBe("panel");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "“Equipment register” was saved." }),
  ).toHaveText("“Equipment register” was saved.");
  expect(api.saved().definition.search).toBe("panel 02");

  await page.reload();
  await expect(
    page.getByRole("searchbox", { name: "Search Equipment" }),
  ).toHaveValue("panel 02");
  await expect(page.getByText("Cooling panel 02")).toBeVisible();

  api.makeNextPatchStale();
  await page
    .getByRole("searchbox", { name: "Search Equipment" })
    .fill("compressor");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  const conflictDialog = page.getByRole("dialog", {
    name: "Update saved view",
  });
  await expect(conflictDialog).toBeVisible();
  await expect(
    conflictDialog.getByText(/Query, filters, or sort/),
  ).toBeVisible();
  await expect(
    conflictDialog.getByText(/local search “compressor”/),
  ).toBeVisible();
  // A conflict hides the ordinary save; only the conflict choices remain.
  await expect(
    conflictDialog.getByRole("button", { name: "Save view", exact: true }),
  ).toHaveCount(0);
  await expect(
    conflictDialog.getByRole("button", { name: "Rename view", exact: true }),
  ).toHaveCount(0);
  expect(api.saved().definition.search).toBe("external edit");

  api.makeNextPatchStale();
  await conflictDialog.getByRole("button", { name: "Keep my changes" }).click();
  await expect(conflictDialog).toBeVisible();
  expect(api.saved().definition.search).toBe("external edit");
  await conflictDialog.getByRole("button", { name: "Keep my changes" }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "“Equipment register” was saved." }),
  ).toHaveText("“Equipment register” was saved.");
  expect(api.saved().definition.search).toBe("compressor");

  await page
    .getByRole("searchbox", { name: "Search Equipment" })
    .fill("draft before archive");
  await openViewAction(page, "Archive view");
  const archiveDialog = page.getByRole("alertdialog", {
    name: "Archive saved view?",
  });
  await archiveDialog.getByRole("button", { name: "Archive view" }).click();
  await expect(discardDialog).toBeVisible();
  expect(api.saved().is_deleted).toBe(false);
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await archiveDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByLabel("Search Equipment", { exact: true }),
  ).toHaveValue("draft before archive");
  expect(api.saved().is_deleted).toBe(false);
  await openViewAction(page, "Archive view");
  api.rejectNextMutation("archive");
  await archiveDialog.getByRole("button", { name: "Archive view" }).click();
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();
  await expect(
    archiveDialog.getByRole("alert").filter({ hasText: "Archive" }),
  ).toBeVisible();
  await expectAnsweredReference(
    archiveDialog.getByRole("alert").filter({ hasText: "Archive" }),
  );
  expect(api.saved().is_deleted).toBe(false);
  await expect(
    page.getByLabel("Search Equipment", { exact: true }),
  ).toHaveValue("draft before archive");
  await archiveDialog.getByRole("button", { name: "Cancel" }).click();

  await openViewAction(page, "Archive view");
  await archiveDialog.getByRole("button", { name: "Archive view" }).click();
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "archived" }),
  ).toBeVisible();
  await expect(page).toHaveURL(`/openview?section=views&module=${moduleId}`);

  await page
    .getByRole("searchbox", { name: "Search Equipment" })
    .fill("draft before restore");
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  // The unsaved draft is a temporary change of the same address.
  await expect(page).toHaveURL(
    new RegExp(`/openview\\?section=views&module=${moduleId}&changes=`),
  );
  await openArchivedViews(page);
  const archivedDialog = page.getByRole("dialog", { name: "Archived views" });
  await expect(
    archivedDialog.getByText("Equipment register", { exact: true }),
  ).toBeVisible();
  await archivedDialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await openArchivedViews(page);
  await archivedDialog
    .getByRole("button", { name: "Restore Equipment register" })
    .click();
  await expect(discardDialog).toBeVisible();
  expect(api.saved().is_deleted).toBe(true);
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await archivedDialog.getByRole("button", { name: "Close" }).click();
  await expect(
    page.getByLabel("Search Equipment", { exact: true }),
  ).toHaveValue("draft before restore");
  expect(api.saved().is_deleted).toBe(true);
  await openArchivedViews(page);
  await archivedDialog
    .getByRole("button", { name: "Restore Equipment register" })
    .click();
  api.rejectNextMutation("restore");
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();
  await expect(
    archivedDialog.getByRole("alert").filter({ hasText: "Restore" }),
  ).toBeVisible();
  await expectAnsweredReference(
    archivedDialog.getByRole("alert").filter({ hasText: "Restore" }),
  );
  expect(api.saved().is_deleted).toBe(true);
  await expect(
    page.getByLabel("Search Equipment", { exact: true }),
  ).toHaveValue("draft before restore");
  await archivedDialog
    .getByRole("button", { name: "Restore Equipment register" })
    .click();
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();
  await expect(
    archivedDialog.getByRole("status").filter({ hasText: "restored" }),
  ).toBeVisible();
  // The restore selects the view and refreshes the module behind the dialog.
  await expect(page).toHaveURL(new RegExp(`view=${viewId}`));
  await archivedDialog.getByRole("button", { name: "Close" }).click();

  await openViewAction(page, "Make default view");
  await expect(
    page.getByRole("status").filter({ hasText: "default" }),
  ).toBeVisible();
  await expect(selectedView(page)).toHaveText(/ · default$/);
  expect(api.defaultView()).toBe(viewId);
  expect(
    api.requests.some((request) => request.includes("deleted=include")),
  ).toBe(true);
});

test("selecting Unsaved view or clearing an implicit default asks before discarding its local draft", async ({
  page,
}) => {
  const api = await installViewsApi(page, { initialDefault: true });

  await page.goto(`/openview?section=views&module=${moduleId}`);
  const savedView = page.getByRole("combobox", { name: "Saved view" });
  await expect(savedView).toHaveValue(viewId);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  const discardDialog = page.getByRole("alertdialog", {
    name: "Discard unsaved view changes?",
  });

  // Selecting Unsaved view overrides the module default only after discard.
  await search.fill("keep until confirmed");
  await savedView.selectOption("");
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(savedView).toHaveValue(viewId);
  await expect(search).toHaveValue("keep until confirmed");

  await savedView.selectOption("");
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();

  await expect(savedView).toHaveValue("");
  await expect(search).toHaveValue("");
  await expect(page).toHaveURL(`/openview?section=views&module=${moduleId}`);
  await page.reload();
  await expect(savedView).toHaveValue(viewId);

  // Clearing the default asks too, and a rejected clear keeps the draft.
  await search.fill("unpublished default draft");
  await openViewAction(page, "Clear default view");
  await expect(discardDialog).toBeVisible();
  expect(api.defaultView()).toBe(viewId);
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(search).toHaveValue("unpublished default draft");
  expect(api.defaultView()).toBe(viewId);

  await openViewAction(page, "Clear default view");
  api.rejectNextMutation("default-clear");
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Default" }),
  ).toBeVisible();
  await expectAnsweredReference(
    page.getByRole("alert").filter({ hasText: "Default" }),
  );
  expect(api.defaultView()).toBe(viewId);
  await expect(search).toHaveValue("unpublished default draft");

  await openViewAction(page, "Clear default view");
  await discardDialog
    .getByRole("button", { name: "Discard and continue" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "default view was cleared" }),
  ).toBeVisible();
  expect(api.defaultView()).toBe(null);
  await expect(search).toHaveValue("");
  await expect(page).toHaveURL(`/openview?section=views&module=${moduleId}`);
});

test("duplicating a saved view saves the current draft as a selected copy", async ({
  page,
}) => {
  const existingCopy = {
    ...baseView(),
    id: secondViewId,
    name: "Equipment register (copy)",
  };
  const api = await installViewsApi(page, {
    additionalViews: [existingCopy],
  });

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page
    .getByRole("searchbox", { name: "Search Equipment" })
    .fill("draft query");
  await setLayoutFromSettings(page, "grid");
  await openViewAction(page, "Duplicate view");

  await expect(
    page.getByRole("status").filter({ hasText: "was duplicated" }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    duplicateViewId,
  );
  await expect(page).toHaveURL(
    `/openview?section=views&module=${moduleId}&view=${duplicateViewId}`,
  );
  await expect(
    page.getByRole("searchbox", { name: "Search Equipment" }),
  ).toHaveValue("draft query");

  expect(api.createdViews()).toHaveLength(1);
  expect(api.createdViews()[0]).toMatchObject({
    name: "Equipment register (copy 2)",
    is_default: false,
    definition: { search: "draft query" },
    presentation: { layout: "grid" },
    can_edit: true,
  });
  expect(api.saved()).toMatchObject({
    name: "Equipment register",
    definition: { search: "pump" },
  });
});

test("duplicating a long Unicode view keeps the copy name within the API limit", async ({
  page,
}) => {
  const api = await installViewsApi(page, { initialName: "🚜".repeat(100) });

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await openViewAction(page, "Duplicate view");

  await expect(
    page.getByRole("status").filter({ hasText: "was duplicated" }),
  ).toBeVisible();
  expect(api.createdViews()).toHaveLength(1);
  expect(api.createdViews()[0].name.length).toBeLessThanOrEqual(200);
  expect(api.createdViews()[0].name.endsWith(" (copy)")).toBe(true);
});

test("resetting changes restores the saved base or clears an unsaved draft", async ({
  page,
}) => {
  const api = await installViewsApi(page);

  await page.goto(`/openview?section=views&module=${moduleId}`);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expectLayoutFromSettings(page, "table");
  await search.fill("unsaved draft");
  await setLayoutFromSettings(page, "grid");
  await openViewAction(page, "Reset changes");
  await expect(search).toHaveValue("");
  await expectLayoutFromSettings(page, "table");
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  await expect(page).toHaveURL(`/openview?section=views&module=${moduleId}`);

  await page.getByRole("combobox", { name: "Saved view" }).selectOption(viewId);
  await expect(search).toHaveValue("pump");
  await search.fill("saved draft");
  await setLayoutFromSettings(page, "grid");
  await openViewAction(page, "Reset changes");

  await expect(search).toHaveValue("pump");
  await expectLayoutFromSettings(page, "table");
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    viewId,
  );
  await expect(page).toHaveURL(
    `/openview?section=views&module=${moduleId}&view=${viewId}`,
  );
  expect(api.saved()).toMatchObject({
    definition: { search: "pump" },
    presentation: { layout: "table" },
  });
});

test("temporary View changes live in the address, survive reload, and are never saved", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  const viewWrites: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/views") && request.method() !== "GET")
      viewWrites.push(`${request.method()} ${path}`);
  });
  const viewUrl = `/openview?section=views&module=${moduleId}&view=${viewId}`;
  await page.goto(viewUrl);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(search).toHaveValue("pump");

  await search.fill("valve");
  await setLayoutFromSettings(page, "grid");
  await expect(page).toHaveURL(/[?&]changes=[A-Za-z0-9_-]+/);
  const temporaryUrl = page.url();
  expect(new URL(temporaryUrl).searchParams.get("view")).toBe(viewId);

  await page.reload();
  await expect(search).toHaveValue("valve");
  await expectLayoutFromSettings(page, "grid");
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  await openViewAction(page, "Reset changes");
  await expect(search).toHaveValue("pump");
  await expect(page).toHaveURL(viewUrl);
  expect(viewWrites).toEqual([]);
  expect(api.saved()).toMatchObject({
    definition: { search: "pump" },
    presentation: { layout: "table" },
  });
});

const otherDepartmentId = "00000000-0000-4000-8000-000000000101";
type ViewerAccess = {
  department_id: string;
  module_id: string | null;
  level: "read" | "write" | "manage";
};
// Item 1: who may save a view on the open module decides the mark and the
// leave question. Each case is one account's identity and access.
const viewers = {
  writer: {
    role: "member",
    access: [
      { department_id: departmentId, module_id: moduleId, level: "write" },
    ],
  },
  reader: {
    role: "member",
    access: [{ department_id: departmentId, module_id: null, level: "read" }],
  },
  guest: {
    role: "guest",
    access: [{ department_id: departmentId, module_id: null, level: "read" }],
  },
  "department manager": {
    role: "member",
    access: [{ department_id: departmentId, module_id: null, level: "manage" }],
  },
  "manager of another department who writes here": {
    role: "member",
    access: [
      { department_id: otherDepartmentId, module_id: null, level: "manage" },
      { department_id: departmentId, module_id: moduleId, level: "write" },
    ],
  },
  "department manager who only reads this module": {
    role: "member",
    access: [
      { department_id: departmentId, module_id: null, level: "manage" },
      { department_id: departmentId, module_id: moduleId, level: "read" },
    ],
  },
} satisfies Record<
  string,
  { role: "member" | "guest"; access: ViewerAccess[] }
>;

async function viewAs(page: Page, viewer: keyof typeof viewers) {
  const { role, access } = viewers[viewer];
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: userId,
        role,
        default_organization_blocked: null,
        access,
      }),
    }),
  );
}

/** The quick filter strip's counts: "All 29 · In service 29". */
async function routeQuickFilterCounts(page: Page) {
  await page.route("**/api/records/aggregate-query", async (route) => {
    const body = route.request().postDataJSON() as {
      limit: number;
      offset: number;
    };
    await route.fulfill({
      json: {
        items: [
          {
            key: inServiceChoiceId,
            label: "In service",
            value: "29",
            record_count: 29,
          },
        ],
        pagination: {
          limit: body.limit,
          offset: body.offset,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
      },
    });
  });
}

/**
 * Opens the module page as `viewer` (the mock's administrator without one)
 * and clicks the quick chip "In service".
 */
async function chooseQuickChipAs(page: Page, viewer?: keyof typeof viewers) {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  if (viewer) await viewAs(page, viewer);
  await routeQuickFilterCounts(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await chooseStatusChoice(page, "In service");
  await expect(
    filterBar(page).getByRole("button", { name: "Status: In service" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/[?&]changes=/);
  return { api };
}

const viewWrites = (requests: readonly string[]) =>
  requests.filter((request) => !request.startsWith("GET "));

for (const viewer of ["writer", "reader", "guest"] as const) {
  test(`UF-C1.1: a ${viewer} filters with a quick chip and leaves with no unsaved mark and no question`, async ({
    page,
  }) => {
    const { api } = await chooseQuickChipAs(page, viewer);
    await expect
      .poll(() =>
        api.recordQueryRequests.some(({ definition }) =>
          definition.filters.some(
            (filter) =>
              filter.field_id === statusFieldId &&
              filter.value === inServiceChoiceId,
          ),
        ),
      )
      .toBe(true);
    await expect(
      page.getByText("Unsaved changes", { exact: true }),
    ).toHaveCount(0);

    await page.getByRole("link", { name: "Dashboard", exact: true }).click();

    await expect(page).toHaveURL(/section=dashboards/);
    await expect(
      page.getByRole("alertdialog", { name: "Discard unsaved view changes?" }),
    ).toHaveCount(0);
    expect(viewWrites(api.requests)).toEqual([]);
  });
}

test("UF-C1.2: after leaving, browser Back brings a writer's quick chip back with Copy link and Reset changes", async ({
  page,
}) => {
  const { api } = await chooseQuickChipAs(page, "writer");
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/section=dashboards/);

  await page.goBack();

  await expect(page).toHaveURL(new RegExp(`module=${moduleId}.*[?&]changes=`));
  await expect(
    filterBar(page).getByRole("button", { name: "Status: In service" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "More view actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Copy link", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Reset changes", exact: true }),
  ).toBeVisible();
  expect(viewWrites(api.requests)).toEqual([]);
});

for (const viewer of ["department manager", undefined] as const) {
  test(`UF-C1.3: a ${viewer ?? "administrator"} keeps the unsaved mark, Save view, and the leave question`, async ({
    page,
  }) => {
    await chooseQuickChipAs(page, viewer);

    await expect(
      page.getByText("Unsaved changes", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save view", exact: true }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(
      page.getByRole("alertdialog", { name: "Discard unsaved view changes?" }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`module=${moduleId}`));
  });
}

for (const viewer of [
  "manager of another department who writes here",
  "department manager who only reads this module",
] as const) {
  test(`UF-C1.4: a ${viewer} filters and leaves like a writer`, async ({
    page,
  }) => {
    const { api } = await chooseQuickChipAs(page, viewer);
    await expect(
      page.getByText("Unsaved changes", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Save view", exact: true }),
    ).toHaveCount(0);

    await page.getByRole("link", { name: "Dashboard", exact: true }).click();

    await expect(page).toHaveURL(/section=dashboards/);
    await expect(
      page.getByRole("alertdialog", { name: "Discard unsaved view changes?" }),
    ).toHaveCount(0);
    expect(viewWrites(api.requests)).toEqual([]);
  });
}

test("UF-C1.5: on a changed view, a sidebar click keeps a writer's record edit and create open with the typed value", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await routeQuickFilterCounts(page);
  await installRecordCommands(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  // A writer's changed view: the guard leaves at once for a non-manager.
  await chooseStatusChoice(page, "In service");
  await expect(page).toHaveURL(/[?&]changes=/);
  await page.getByRole("button", { name: "Centrifugal pump 04" }).click();
  const details = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  await details.getByRole("button", { name: "Edit record" }).click();
  await details.getByLabel("Serial number").fill("SN-KEPT");
  // A modal sheet hides the sidebar from the accessibility tree, so the row
  // is found by its address; the click lands where a person would click.
  const sidebarDashboard = page.locator('a[href*="section=dashboards"]');
  const leaveBySidebar = async () => {
    const box = await sidebarDashboard.boundingBox();
    if (!box) throw new Error("The sidebar Dashboard row is not laid out.");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };

  // The sheet is modal: the page does not change and the typed value stays.
  await leaveBySidebar();
  await expect(page).toHaveURL(new RegExp(`record=${recordOneId}`));
  await expect(page).toHaveURL(/[?&]changes=/);
  await expect(details.getByLabel("Serial number")).toHaveValue("SN-KEPT");
  await page.keyboard.press("Escape");
  await expect(details.getByLabel("Serial number")).toHaveValue("SN-KEPT");

  await details.getByRole("button", { name: "Cancel" }).click();
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page.getByRole("button", { name: "New record" }).click();
  const create = page.getByRole("dialog", { name: "New record" });
  await create.getByLabel("Equipment name").fill("Booster pump 09");

  await leaveBySidebar();
  await page.keyboard.press("Escape");

  await expect(create.getByLabel("Equipment name")).toHaveValue(
    "Booster pump 09",
  );
  await expect(page).toHaveURL(new RegExp(`module=${moduleId}`));
});

test("UF-C1.1: a reader keeps temporary View filters in the address without save controls or an unsaved mark", async ({
  page,
}) => {
  await installViewsApi(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: userId,
        role: "member",
        default_organization_blocked: null,
        access: [
          { department_id: departmentId, module_id: null, level: "read" },
        ],
      }),
    }),
  );
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(search).toHaveValue("pump");
  await search.fill("valve");
  await expect(page).toHaveURL(/[?&]changes=/);
  await expect(page.getByRole("button", { name: /^Save view/ })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save as new view" }),
  ).toHaveCount(0);
  // A reader's view menu holds the link and the archive, no view changes.
  await page.getByRole("button", { name: "More view actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Archive view" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: /^Archived views/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  await page.reload();
  await expect(search).toHaveValue("valve");
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
});

test("a module reader can browse archived Views without a Restore action", async ({
  page,
}) => {
  await installViewsApi(page, {
    additionalViews: [
      {
        ...baseView(),
        id: secondViewId,
        name: "Old equipment view",
        is_deleted: true,
        can_edit: true,
      },
    ],
  });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: userId,
        role: "member",
        default_organization_blocked: null,
        access: [
          { department_id: departmentId, module_id: null, level: "read" },
        ],
      }),
    }),
  );
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await openArchivedViews(page);
  const dialog = page.getByRole("dialog", { name: "Archived views" });
  await expect(dialog.getByText("Old equipment view")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Restore Old equipment view" }),
  ).toHaveCount(0);
});

test("a malformed temporary View address is ignored and removed", async ({
  page,
}) => {
  await installViewsApi(page);
  const viewUrl = `/openview?section=views&module=${moduleId}&view=${viewId}`;
  await page.goto(`${viewUrl}&changes=not-a-view`);
  await expect(
    page.getByRole("searchbox", { name: "Search Equipment" }),
  ).toHaveValue("pump");
  await expect(page).toHaveURL(viewUrl);
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
});

test("saved Views send, save, and reload up to three ordered sort rules", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const settings = await openLayoutSettings(page);
  const addSort = page.getByRole("button", { name: "Add sort rule" });
  await addSort.click();
  await page.getByLabel("Sort field 1").selectOption(statusFieldId);
  await page.getByLabel("Sort direction 1").selectOption("desc");
  await addSort.click();
  await page.getByLabel("Sort field 2").selectOption(nameFieldId);
  await page.getByLabel("Sort direction 2").selectOption("asc");
  await addSort.click();
  await page.getByLabel("Sort field 3").selectOption(serialFieldId);
  await page.getByLabel("Sort direction 3").selectOption("desc");
  await expect(addSort).toBeDisabled();

  const expectedSort = [
    { field_id: statusFieldId, expected_type: "select", direction: "desc" },
    { field_id: nameFieldId, expected_type: "text", direction: "asc" },
    { field_id: serialFieldId, expected_type: "text", direction: "desc" },
  ];
  await expect
    .poll(() => api.recordQueryRequests.at(-1)?.definition.sort)
    .toEqual(expectedSort);
  await closeDialog(settings);
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "was saved" }),
  ).toBeVisible();
  expect(api.saved().definition.sort).toEqual(expectedSort);

  await page.reload();
  const reloadedSettings = await openLayoutSettings(page);
  await expect(reloadedSettings.getByLabel("Sort field 1")).toHaveValue(
    statusFieldId,
  );
  await expect(reloadedSettings.getByLabel("Sort direction 1")).toHaveValue(
    "desc",
  );
  await expect(reloadedSettings.getByLabel("Sort field 2")).toHaveValue(
    nameFieldId,
  );
  await expect(reloadedSettings.getByLabel("Sort direction 2")).toHaveValue(
    "asc",
  );
  await expect(reloadedSettings.getByLabel("Sort field 3")).toHaveValue(
    serialFieldId,
  );
  await expect(reloadedSettings.getByLabel("Sort direction 3")).toHaveValue(
    "desc",
  );
  await expect(
    reloadedSettings.getByRole("button", { name: "Add sort rule" }),
  ).toBeDisabled();
  await closeDialog(reloadedSettings);

  await page.getByRole("combobox", { name: "Sort" }).selectOption("");
  await expect
    .poll(() => api.recordQueryRequests.at(-1)?.definition.sort)
    .toEqual([]);
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect.poll(() => api.saved().definition.sort).toEqual([]);
});

for (const layout of ["table", "grid"] as const) {
  test(`${layout} grouping uses server counts and loads the chosen group in one 50-row page`, async ({
    page,
  }) => {
    const api = await installViewsApi(page, { disableInitialSearch: true });

    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const settings = await openLayoutSettings(page);
    await settings.getByLabel("Presentation layout").selectOption(layout);
    if (layout === "table") api.failNextGroupedQuery();
    await settings.getByLabel("Group records by").selectOption(statusFieldId);
    await closeDialog(settings);
    if (layout === "table") {
      const grouping = page.getByRole("region", {
        name: "Grouping results",
        exact: true,
      });
      await expect(grouping.getByRole("alert")).toHaveAttribute(
        "data-variant",
        "destructive",
      );
      await expect(grouping.getByRole("alert")).toContainText(
        "Grouped records could not be loaded.",
      );
      await expectAnsweredReference(grouping.getByRole("alert"));
      await expect(grouping).not.toContainText(
        "Private grouped failure canary",
      );
      await expect(
        grouping.getByText("No groups match this view.", { exact: true }),
      ).toHaveCount(0);
      await grouping
        .getByRole("button", { name: "Try again", exact: true })
        .click();
    }

    const group = page.getByRole("button", {
      name: "In service, 38 records",
    });
    await expect(group).toBeVisible();
    await expect(group).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText("Groups 1–1 of 1").first()).toBeVisible();
    const ordinaryRequestCount = api.recordQueryRequests.length;
    expect(api.groupedQueryRequests.at(-1)).toMatchObject({
      group_by: { field_id: statusFieldId, expected_type: "select" },
      limit: 50,
      offset: 0,
      group_limit: 50,
      group_offset: 0,
      selected_group: null,
    });
    await group.click();
    await expect(group).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.locator('[data-slot="infinite-list-footer"]'),
    ).toContainText("38 records");
    await expect(
      page.getByRole("button", { name: "Go to next page" }),
    ).toHaveCount(0);
    if (layout === "table") {
      const results = page.getByRole("region", { name: "Record results" });
      await expect(results.getByLabel("Rows per page")).toHaveCount(0);
      await expect(
        results.getByRole("navigation", { name: "Record result pages" }),
      ).toHaveCount(0);
      await expect(page.getByRole("table").getByRole("row")).toHaveCount(39);
    } else {
      await expect(
        page
          .getByRole("list", {
            name: "Grid records",
          })
          .getByRole("listitem"),
      ).toHaveCount(38);
    }
    expect(api.groupedQueryRequests.at(-1)).toMatchObject({
      limit: 50,
      offset: 0,
      group_limit: 50,
      group_offset: 0,
      selected_group: { kind: "value", value: inServiceChoiceId },
    });
    expect(api.recordQueryRequests).toHaveLength(ordinaryRequestCount);

    if (layout === "table") {
      const groupedRequestsBefore = api.groupedQueryRequests.length;
      await page
        .getByRole("table")
        .getByRole("row")
        .nth(1)
        .getByRole("button", { name: "In service", exact: true })
        .click();
      const inspector = page.getByRole("dialog", { name: "Record details" });
      await expect(
        inspector.getByRole("heading", { name: "In service" }),
      ).toBeVisible();
      await inspector.getByRole("button", { name: "Next record" }).click();
      await expect(page).toHaveURL(
        /record=00000000-0000-4000-8000-000000000101/,
      );
      await inspector.getByRole("button", { name: "Previous record" }).click();
      await expect(page).toHaveURL(
        /record=00000000-0000-4000-8000-000000000100/,
      );
      expect(api.groupedQueryRequests).toHaveLength(groupedRequestsBefore);
    }
  });
}

test("saved table presentation controls persist and drive the rendered table", async ({
  page,
}) => {
  const longName =
    "Centrifugal pump assembly with a deliberately long equipment description";
  const api = await installViewsApi(page, {
    cardFieldsNotInColumns: true,
    disableInitialSearch: true,
    recordName: longName,
    initialPresentation: {
      column_field_ids: [nameFieldId, statusFieldId, serialFieldId],
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
    },
  });

  // Phones list records as rows; the table's controls show from 768px.
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const table = page.getByRole("table");
  // The first column holds a writer's selection boxes (SI-5.1).
  await expect(table.getByRole("columnheader")).toHaveText([
    "",
    "Equipment name",
    "Status",
    "Serial number",
    "+ Calculated field",
    "Updated",
  ]);
  const longCell = table.getByRole("cell").filter({ hasText: longName });
  // Measure painted text against its own cell, allowing any local clipping
  // mechanism. Page scroll width alone cannot detect overlap into a neighbour.
  const noWrapBounds = await longCell.evaluate((cell) => {
    const value = cell.querySelector("button") ?? cell;
    const range = document.createRange();
    range.selectNodeContents(value);
    let paintedRight = range.getBoundingClientRect().right;
    for (
      let ancestor: Element | null = value;
      ancestor && cell.contains(ancestor);
      ancestor = ancestor.parentElement
    ) {
      if (getComputedStyle(ancestor).overflowX !== "visible")
        paintedRight = Math.min(
          paintedRight,
          ancestor.getBoundingClientRect().right,
        );
    }
    return {
      rawText: cell.textContent,
      paintedRight,
      cellRight: cell.getBoundingClientRect().right,
    };
  });
  await test.info().attach("table-no-wrap-paint-bounds", {
    body: JSON.stringify(noWrapBounds),
    contentType: "application/json",
  });
  expect(noWrapBounds.rawText).toBe(longName);
  expect(noWrapBounds.paintedRight).toBeLessThanOrEqual(noWrapBounds.cellRight);

  const columnsDialog = await openColumns(page);
  await columnsDialog.getByRole("button", { name: "Move Status up" }).click();
  await columnsDialog.getByRole("checkbox", { name: "Pin Status" }).click();
  await columnsDialog
    .getByRole("checkbox", { name: "Show Serial number" })
    .click();
  await columnsDialog.getByLabel("Row density").selectOption("compact");
  await columnsDialog.getByRole("checkbox", { name: "Wrap long text" }).click();
  await closeDialog(columnsDialog);
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect(
    page.getByRole("status").filter({
      hasText: "“Equipment register” was saved.",
    }),
  ).toBeVisible();
  expect(api.saved().presentation).toMatchObject({
    column_field_ids: [statusFieldId, nameFieldId],
    pinned_field_ids: [statusFieldId],
    density: "compact",
    wrap: true,
  });

  await page.reload();
  await expect(table.getByRole("columnheader")).toHaveText([
    "",
    "Status",
    "Equipment name",
    "+ Calculated field",
    "Updated",
  ]);
  const reloadedColumns = await openColumns(page);
  await expect(
    reloadedColumns.getByRole("checkbox", { name: "Show Serial number" }),
  ).toHaveAttribute("aria-checked", "false");
  await expect(
    reloadedColumns.getByRole("checkbox", { name: "Pin Status" }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(reloadedColumns.getByLabel("Row density")).toHaveValue(
    "compact",
  );
  await expect(
    reloadedColumns.getByRole("checkbox", { name: "Wrap long text" }),
  ).toHaveAttribute("aria-checked", "true");
  await closeDialog(reloadedColumns);

  const pinnedHeader = table.getByRole("columnheader", { name: "Status" });
  const pinnedCell = table
    .getByRole("rowgroup")
    .nth(1)
    .getByRole("row")
    .first()
    .getByRole("cell")
    .nth(1);
  await expect(pinnedHeader).toHaveCSS("position", "sticky");
  await expect(pinnedHeader).toHaveCSS("left", "40px");
  await expect(pinnedCell).toHaveCSS("position", "sticky");
  await expect(pinnedCell).toHaveCSS("left", "40px");
  const initialPinnedLeft = await pinnedHeader.evaluate(
    (element) => element.getBoundingClientRect().left,
  );
  const scrolled = await table.evaluate((element) => {
    const container = element.parentElement;
    if (!container) return false;
    // The table fits at 768px; a narrower container makes it scroll.
    container.style.width = "360px";
    container.scrollLeft = container.scrollWidth;
    return container.scrollLeft > 0;
  });
  expect(scrolled).toBe(true);
  await expect
    .poll(() =>
      pinnedHeader.evaluate((element) => element.getBoundingClientRect().left),
    )
    .toBe(initialPinnedLeft);
  // From 1280px the table scrolls inside the page and its heads stick.
  const narrow = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await rowContentOverHeads(table)).toEqual([]);
  // The table fills its panel, however short its values are.
  const emptyWidth = await table.evaluate((element) => {
    const container = element.parentElement!;
    container.style.width = "";
    return container.clientWidth - element.getBoundingClientRect().width;
  });
  expect(Math.abs(emptyWidth)).toBeLessThanOrEqual(1);
  if (narrow) await page.setViewportSize(narrow);

  const firstDataRow = table
    .getByRole("rowgroup")
    .nth(1)
    .getByRole("row")
    .first();
  await expect(firstDataRow.getByRole("cell").nth(1)).toHaveCSS(
    "padding-top",
    "4px",
  );
  await expect(firstDataRow.getByRole("cell").nth(2)).toHaveCSS(
    "white-space",
    "normal",
  );
  await expect(firstDataRow.getByText(longName)).toBeVisible();
});

for (const layout of ["grid"] as const) {
  test(`${layout} consumes saved card fields, wrapping, and size after reload`, async ({
    page,
  }) => {
    const longName =
      "Centrifugal pump assembly with a deliberately long equipment description";
    const api = await installViewsApi(page, {
      cardFieldsNotInColumns: true,
      disableInitialSearch: true,
      recordName: longName,
      initialPresentation: {
        layout,
        column_field_ids: [
          nameFieldId,
          statusFieldId,
          unselectedQueryFieldId,
          serialFieldId,
        ],
        pinned_field_ids: [],
        primary_field_id: nameFieldId,
        secondary_field_id: null,
        card_size: "comfortable",
        wrap: false,
      },
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const records = page.getByRole("list", {
      name: "Grid records",
    });
    const firstCard = records
      .getByRole("listitem")
      .first()
      .getByRole("article");
    await expect(
      firstCard.getByRole("button", {
        name: `Open record: ${longName}`,
        exact: true,
      }),
    ).toBeVisible();
    expect(
      (await firstCard.locator("dt").allTextContents()).map((text) =>
        text.trim(),
      ),
    ).toEqual(["Status", "Unselected query field", "Serial number"]);

    const columnsDialog = await openColumns(page);
    await columnsDialog
      .getByRole("button", { name: "Move Serial number up" })
      .click();
    const hiddenDetail = columnsDialog.getByRole("checkbox", {
      name: "Show Unselected query field",
    });
    await hiddenDetail.click();
    await expect(hiddenDetail).toHaveAttribute("aria-checked", "false");
    await columnsDialog.getByLabel("Card size").selectOption("compact");
    await columnsDialog
      .getByRole("checkbox", { name: "Wrap long text" })
      .click();
    await closeDialog(columnsDialog);
    await page.getByRole("button", { name: "Save view", exact: true }).click();
    await expect(
      page.getByRole("status").filter({
        hasText: "“Equipment register” was saved.",
      }),
    ).toBeVisible();
    expect(api.saved().presentation).toMatchObject({
      column_field_ids: [nameFieldId, statusFieldId, serialFieldId],
      card_size: "compact",
      wrap: true,
    });

    await page.reload();
    const reloadedColumns = await openColumns(page);
    await expect(reloadedColumns.getByLabel("Card size")).toHaveValue(
      "compact",
    );
    await expect(
      reloadedColumns.getByRole("checkbox", { name: "Wrap long text" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      reloadedColumns.getByRole("checkbox", {
        name: "Show Unselected query field",
      }),
    ).toHaveAttribute("aria-checked", "false");
    await closeDialog(reloadedColumns);

    const firstVisibleCard = records.getByRole("listitem").first();
    const article = firstVisibleCard.getByRole("article");
    await expect(article).toHaveCSS("padding-top", "12px");
    const title = firstVisibleCard.getByRole("button", {
      name: `Open record: ${longName}`,
      exact: true,
    });
    await expect(title.locator("span")).toHaveCSS("white-space", "normal");
    expect(
      (await firstVisibleCard.locator("dt").allTextContents()).map((text) =>
        text.trim(),
      ),
    ).toEqual(["Status", "Serial number"]);
    await expect(
      firstVisibleCard.getByText("Unselected query field"),
    ).toHaveCount(0);
  });
}

test("Grid uses the current server page and saves only the selected layout", async ({
  page,
}) => {
  const api = await installViewsApi(page, { cardFieldsNotInColumns: true });
  const initialPresentation = structuredClone(api.saved().presentation);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  // The view picker names the selected saved view (OD1).
  await expect(selectedView(page)).toHaveText(/^Equipment register/);

  const layout = page.getByRole("button", { name: /^Layout: / });
  await expect(layout).toHaveAccessibleName("Layout: Table");
  await page.getByRole("searchbox", { name: "Search Equipment" }).fill("");
  // The header's meta line counts the matching records (OD1).
  await expect(page.getByText(/ · 30 records$/)).toBeVisible();
  await chooseLayout(page, "Grid");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "“Equipment register” was saved." }),
  ).toBeVisible();

  expect(api.saved().presentation).toMatchObject({
    ...initialPresentation,
    layout: "grid",
  });
  const grid = page.getByRole("list", { name: "Grid records" });
  await expect(grid.getByRole("listitem")).toHaveCount(30);
  const firstGridRecord = grid.getByRole("listitem").first();
  await expect(
    firstGridRecord.getByRole("button", {
      name: "Open record: S",
      exact: true,
    }),
  ).toBeVisible();
  await expect(firstGridRecord.getByText("Status: In service")).toBeVisible();
  await expect(
    grid.getByText("Do not surface this query-only field", { exact: true }),
  ).toHaveCount(0);
  const shortTitle = firstGridRecord.getByRole("button", {
    name: "Open record: S",
    exact: true,
  });
  const shortTitleBounds = await shortTitle.boundingBox();
  expect(shortTitleBounds?.width).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");

  await grid.getByRole("button", { name: "Open record: SN-55" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(
    new RegExp(`record=00000000-0000-4000-8000-000000000055`),
  );
});

test("a saved Gallery view opens as Grid with its fields and filters and can be renamed", async ({
  page,
}) => {
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    cardFieldsNotInColumns: true,
    initialPresentation: {
      layout: "gallery" as SavedViewLayout,
      column_field_ids: [nameFieldId, statusFieldId, serialFieldId],
      pinned_field_ids: [],
      primary_field_id: nameFieldId,
      secondary_field_id: statusFieldId,
      card_size: "compact",
      wrap: true,
    },
  });
  api.saved().definition.filters = [
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
  ];

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.getByRole("button", { name: /^Layout: / }),
  ).toHaveAccessibleName("Layout: Grid");
  const grid = page.getByRole("list", { name: "Grid records" });
  await expect(
    grid.getByRole("listitem").first().getByText("Status: In service"),
  ).toBeVisible();
  await expect(grid.getByRole("listitem").first().locator("dt")).toHaveText([
    "Serial number",
  ]);
  await expect(page.getByRole("table")).toHaveCount(0);
  expect(api.recordQueryRequests.at(-1)?.definition.filters).toEqual([
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
  ]);

  await openViewAction(page, "Rename view…");
  const renameDialog = page.getByRole("dialog", { name: "Rename view" });
  await renameDialog.getByLabel("View name").fill("Renamed equipment cards");
  await renameDialog
    .getByRole("button", { name: "Rename view", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({
      hasText: "“Renamed equipment cards” was saved.",
    }),
  ).toBeVisible();
  expect(api.saved().name).toBe("Renamed equipment cards");
  expect(api.saved().presentation).toMatchObject({
    layout: "grid",
    column_field_ids: [nameFieldId, statusFieldId, serialFieldId],
    primary_field_id: nameFieldId,
    secondary_field_id: statusFieldId,
    card_size: "compact",
    wrap: true,
  });
  expect(api.saved().definition.filters).toEqual([
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
  ]);
});

test("an old link with gallery layout opens as Grid with its fields and filters", async ({
  page,
}) => {
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    cardFieldsNotInColumns: true,
  });
  const changes = Buffer.from(
    JSON.stringify({
      d: {
        filters: [
          {
            fieldId: statusFieldId,
            expectedType: "select",
            operator: "eq",
            value: inServiceChoiceId,
          },
        ],
      },
      p: {
        layout: "gallery",
        columnFieldIds: [nameFieldId, statusFieldId, serialFieldId],
        primaryFieldId: nameFieldId,
        secondaryFieldId: statusFieldId,
      },
    }),
    "utf8",
  ).toString("base64url");

  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${viewId}&changes=${changes}`,
  );
  await expect(
    page.getByRole("button", { name: /^Layout: / }),
  ).toHaveAccessibleName("Layout: Grid");
  const grid = page.getByRole("list", { name: "Grid records" });
  await expect(grid.getByRole("listitem").first().locator("dt")).toHaveText([
    "Serial number",
  ]);
  expect(api.recordQueryRequests.at(-1)?.definition.filters).toEqual([
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
  ]);
});

test("the quick filter narrows the view by the first choice field with counts that ignore its own choice", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  const countRequests: { definition: { filters: unknown[] } }[] = [];
  await page.route("**/api/records/aggregate-query", async (route) => {
    const body = route.request().postDataJSON() as {
      dimension: { field_id: string };
      definition: { filters: unknown[] };
      limit: number;
      offset: number;
    };
    countRequests.push(body);
    expect(body.dimension.field_id).toBe(statusFieldId);
    await route.fulfill({
      json: {
        items: [
          {
            key: inServiceChoiceId,
            label: "In service",
            value: "20",
            record_count: 20,
          },
          {
            key: inspectionDueChoiceId,
            label: "Inspection due",
            value: "10",
            record_count: 10,
          },
        ],
        pagination: {
          limit: body.limit,
          offset: body.offset,
          count: 2,
          total: 2,
          has_more: false,
          total_is_capped: false,
        },
      },
    });
  });
  await page.goto(
    "/openview?section=views&module=" + moduleId + "&view=" + viewId,
  );
  const bar = filterBar(page);
  const statusDialog = await openFilterChip(page, "Status");
  await expect(statusDialog.getByText("20", { exact: true })).toBeVisible();
  await expect(statusDialog.getByText("10", { exact: true })).toBeVisible();
  await statusDialog.getByRole("checkbox", { name: /^Inspection due/ }).check();
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === statusFieldId &&
            filter.operator === "eq" &&
            filter.value === inspectionDueChoiceId,
        ),
      ),
    )
    .toBe(true);
  // The choice shows on its pinned blue chip, and counts ignore its own choice.
  await expect(
    bar.getByRole("button", { name: "Status: Inspection due" }),
  ).toBeVisible();
  expect(countRequests.at(-1)?.definition.filters).toEqual([]);
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await bar.getByRole("button", { name: "Remove filter: Status" }).click();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
});

test("a click anywhere on a record's row opens it, though its name cell is pinned", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  // All records: the default draft pins the name column.
  await page.goto("/openview?section=views&module=" + moduleId);
  const firstRow = page
    .getByRole("table")
    .getByRole("rowgroup")
    .nth(1)
    .getByRole("row")
    .first();
  // A real click on a cell outside the pinned name cell, past the
  // selection box and the Status value's menu (OD6, SI-1.1).
  const cell = await firstRow.getByRole("cell").nth(3).boundingBox();
  if (!cell) throw new Error("The fourth cell has no box");
  await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2);
  await expect(page).toHaveURL(/[?&]record=/);
  await expect(
    page.getByRole("dialog", { name: "Record details" }),
  ).toBeVisible();
});

test("Views exposes its filter, column, and layout editors on demand", async ({
  page,
}) => {
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    cardFieldsNotInColumns: true,
  });
  await page.goto(
    "/openview?section=views&module=" + moduleId + "&view=" + viewId,
  );

  const initialRevision = api.saved().revision;
  // The Layout menu lists Table and Grid only (BR77, N7).
  await page.getByRole("button", { name: /^Layout: / }).click();
  await expect(page.getByRole("menuitemradio")).toHaveText(["Table", "Grid"]);
  await page.keyboard.press("Escape");
  const sort = page.getByRole("combobox", { name: "Sort" });
  await sort.selectOption(statusFieldId + ":desc");
  await expect
    .poll(() =>
      api.recordQueryRequests.some(
        ({ definition }) =>
          definition.sort[0]?.field_id === statusFieldId &&
          definition.sort[0]?.direction === "desc",
      ),
    )
    .toBe(true);

  const columnsDialog = page.getByRole("dialog", { name: "Columns" });
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await expect(columnsDialog).toBeVisible();
  await columnsDialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(
    1,
  );
  expect(api.saved().revision).toBe(initialRevision);

  const filtersRegion = await openFilterChip(page, "Status");
  await filtersRegion
    .getByRole("checkbox", { name: /^Inspection due/ })
    .check();
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === statusFieldId &&
            filter.operator === "eq" &&
            filter.value === inspectionDueChoiceId,
        ),
      ),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(
    filterBar(page).getByRole("button", { name: "Status: Inspection due" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await expect(columnsDialog).toBeVisible();
  await columnsDialog
    .getByRole("checkbox", { name: "Show Serial number" })
    .click();
  await columnsDialog.getByRole("button", { name: "Close" }).click();

  const layoutDialog = await openLayoutSettings(page);
  await layoutDialog.getByRole("button", { name: "Add sort rule" }).click();
  await layoutDialog.getByLabel("Sort field 2").selectOption(serialFieldId);
  await layoutDialog.getByLabel("Sort direction 2").selectOption("asc");
  await layoutDialog.getByRole("button", { name: "Close" }).click();

  expect(api.saved().revision).toBe(1);
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect.poll(() => api.saved().revision).toBe(2);
  expect(api.saved().definition.filters).toEqual([
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inspectionDueChoiceId,
    },
  ]);
  expect(api.saved().definition.sort).toEqual([
    { field_id: statusFieldId, expected_type: "select", direction: "desc" },
    { field_id: serialFieldId, expected_type: "text", direction: "asc" },
  ]);
  expect(api.saved().presentation.column_field_ids).toEqual([
    nameFieldId,
    serialFieldId,
  ]);
});

test("Views inspector follows the filtered page in both directions and reopens safe links through record authorization", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");

  await page.getByRole("button", { name: "Equipment 25", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await expect(
    inspector.getByRole("heading", { name: "Equipment 25" }),
  ).toBeVisible();
  await inspector.getByRole("button", { name: "Next record" }).click();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 26" }),
  ).toBeVisible();
  await inspector.getByRole("button", { name: "Close" }).click();
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");
  await page.getByRole("button", { name: "Equipment 26", exact: true }).click();
  await inspector.getByRole("button", { name: "Previous record" }).click();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 25" }),
  ).toBeVisible();
  const resultOffsets = api.recordQueryRequests
    .filter(({ definition }) => definition.search === null)
    .map(({ offset }) => offset);
  expect(resultOffsets.every((offset) => offset === 0)).toBe(true);
  expect(api.saved().definition.search).toBeNull();

  await page.evaluate(() => {
    const copiedWindow = window as Window & { copiedSafeLink?: string };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          copiedWindow.copiedSafeLink = value;
        },
      },
    });
  });
  // Copy link is in the record menu of the sheet header (OD7).
  await inspector.getByRole("button", { name: "More record actions" }).click();
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  const copiedLink = await page.evaluate(
    () => (window as Window & { copiedSafeLink?: string }).copiedSafeLink,
  );
  expect(copiedLink).toBe(page.url());
  if (!copiedLink) throw new Error("The safe link was not copied");
  const copiedUrl = new URL(copiedLink);
  expect([...copiedUrl.searchParams.keys()]).toEqual([
    "section",
    "module",
    "view",
    "record",
  ]);

  await page.goto(copiedLink);
  await expect(
    inspector.getByRole("heading", { name: "Equipment 25" }),
  ).toBeVisible();
  await expect(
    inspector.getByRole("button", { name: "Next record" }),
  ).toHaveCount(0);
  api.denyRecordId("00000000-0000-4000-8000-000000000054");
  await page.reload();
  await expect(inspector.getByText("This record is unavailable")).toBeVisible();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 25" }),
  ).toHaveCount(0);
});

test("Views loads 50-row pages without page controls and inspector adjacency stays on loaded rows", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);

  const results = page.getByRole("region", { name: "Record results" });
  await expect(results.getByLabel("Rows per page")).toHaveCount(0);
  await expect(
    results.getByRole("navigation", { name: "Record result pages" }),
  ).toHaveCount(0);
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");
  expect(api.recordQueryRequests.at(-1)).toMatchObject({
    limit: 50,
    offset: 0,
  });
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(31);

  const resultReadsBefore = api.recordQueryRequests.filter(
    ({ definition }) => definition.search === null,
  ).length;
  await page.getByRole("button", { name: "Equipment 20", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await inspector.getByRole("button", { name: "Next record" }).click();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 21" }),
  ).toBeVisible();
  await inspector.getByRole("button", { name: "Previous record" }).click();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 20" }),
  ).toBeVisible();
  expect(
    api.recordQueryRequests.filter(
      ({ definition }) => definition.search === null,
    ),
  ).toHaveLength(resultReadsBefore);
  await inspector.getByRole("button", { name: "Close" }).click();
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");
});

test("Views grouped members load 50 rows with no page controls", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);

  const settings = await openLayoutSettings(page);
  await settings.getByLabel("Group records by").selectOption(statusFieldId);
  await closeDialog(settings);
  const group = page.getByRole("button", {
    name: "In service, 38 records",
  });
  await expect(group).toBeVisible();
  await expect(page.getByText("Groups 1–1 of 1").first()).toBeVisible();
  await group.click();

  const results = page.getByRole("region", { name: "Record results" });
  await expect(results.getByLabel("Rows per page")).toHaveCount(0);
  await expect(
    results.getByRole("navigation", { name: "Record result pages" }),
  ).toHaveCount(0);
  expect(api.groupedQueryRequests.at(-1)).toMatchObject({
    limit: 50,
    offset: 0,
    group_limit: 50,
    group_offset: 0,
    selected_group: { kind: "value", value: inServiceChoiceId },
  });
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(39);
  await expect(page.getByText("Groups 1–1 of 1").first()).toBeVisible();
});

test("Views inspector does not reveal a stale list row before record authorization finishes", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.getByRole("button", { name: "Centrifugal pump 04" }),
  ).toBeVisible();

  api.denyRecordId(recordOneId);
  const lookup = api.pauseNextRecordLookup();
  await page.getByRole("button", { name: "Centrifugal pump 04" }).click();
  await lookup.started;
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await expect(inspector.getByText("Loading linked record…")).toBeVisible();
  await expect(
    inspector.getByRole("heading", { name: "Centrifugal pump 04" }),
  ).toHaveCount(0);
  lookup.release();
  await expect(inspector.getByText("This record is unavailable")).toBeVisible();
});

test("closing record details returns to the page reached through inspector navigation", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");

  await page.getByRole("button", { name: "Equipment 25", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await inspector.getByRole("button", { name: "Next record" }).click();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 26" }),
  ).toBeVisible();
  await inspector.getByRole("button", { name: "Close" }).click();

  await expect(
    page.getByRole("button", { name: "Equipment 26", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("30 records");
});

test("OpenView invalidations refresh Views while preserving dirty edits and clear denied records", async ({
  page,
}) => {
  const api = await installViewsApi(page, { initialLayout: "table" });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);

  const search = page.getByRole("searchbox", {
    name: "Search Equipment",
    exact: true,
  });
  await search.fill("compressor");
  await expect(page.getByText("Compressor 01")).toBeVisible();
  await expect
    .poll(() => api.recordQueryRequests.at(-1)?.definition.search)
    .toBe("compressor");
  const viewReadsBefore = api.requests.filter((request) =>
    request.startsWith("GET /api/views?"),
  ).length;

  api.saved().name = "Changed in another session";
  await api.triggerInvalidation("saved_views");
  await expect
    .poll(
      () =>
        api.requests.filter((request) => request.startsWith("GET /api/views?"))
          .length,
    )
    .toBeGreaterThan(viewReadsBefore);
  await expect(search).toHaveValue("compressor");

  const recordQueriesBefore = api.recordQueryRequests.length;
  await api.triggerInvalidation("records");
  await expect
    .poll(() => api.recordQueryRequests.length)
    .toBeGreaterThan(recordQueriesBefore);
  await expect(search).toHaveValue("compressor");

  const deniedQueriesBefore = api.recordQueryRequests.length;
  api.denyRecordQueries();
  await api.triggerInvalidation("records");
  await expect
    .poll(() => api.recordQueryRequests.length)
    .toBeGreaterThan(deniedQueriesBefore);
  // A refused read hides every OpenView name and row, the editor included,
  // behind one message; the typed draft stays in state.
  await expect(page.getByText("Compressor 01")).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: /unavailable|no longer have access/i }),
  ).toHaveCount(1);

  // After an authorized read, the editor returns with the draft intact.
  api.allowRecordQueries();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(search).toHaveValue("compressor");
  await expect(page.getByText("Compressor 01")).toBeVisible();
});

test("default invalidation keeps an implicit selected view and its dirty draft anchored", async ({
  page,
}) => {
  const otherView = {
    ...baseView(),
    id: secondViewId,
    name: "Other register",
    definition: { ...baseView().definition, search: "panel" },
  };
  const api = await installViewsApi(page, {
    initialDefault: true,
    additionalViews: [otherView],
  });
  await page.goto(`/openview?section=views&module=${moduleId}`);
  const selected = page.getByRole("combobox", { name: "Saved view" });
  await expect(selected).toHaveValue(viewId);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await search.fill("compressor");
  await expect(search).toHaveValue("compressor");

  api.changeDefaultElsewhere(secondViewId);
  const defaultsReadCount = api.requests.filter((request) =>
    request.startsWith("GET /api/views?module_id"),
  ).length;
  await api.triggerInvalidation("saved_views");
  await expect
    .poll(
      () =>
        api.requests.filter((request) =>
          request.startsWith("GET /api/views?module_id"),
        ).length,
    )
    .toBeGreaterThan(defaultsReadCount);
  await expect(
    selected.locator(`option[value="${secondViewId}"]`),
  ).toContainText("default");
  await expect(selected).toHaveValue(viewId);
  await expect(search).toHaveValue("compressor");
  await expect(
    page.getByRole("button", { name: "Save view", exact: true }),
  ).toBeEnabled();
  await expect(page).not.toHaveURL(new RegExp(`[?&]view=${secondViewId}`));
});

test("default invalidation follows the new default after an implicit draft is reverted", async ({
  page,
}) => {
  const otherView = {
    ...baseView(),
    id: secondViewId,
    name: "Other register",
    definition: { ...baseView().definition, search: "panel" },
  };
  const api = await installViewsApi(page, {
    initialDefault: true,
    additionalViews: [otherView],
  });
  await page.goto(`/openview?section=views&module=${moduleId}`);
  const selected = page.getByRole("combobox", { name: "Saved view" });
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(selected).toHaveValue(viewId);
  await search.fill("compressor");
  await search.fill("pump");
  await expect(search).toHaveValue("pump");

  api.changeDefaultElsewhere(secondViewId);
  await api.triggerInvalidation("saved_views");
  await expect(
    selected.locator(`option[value="${secondViewId}"]`),
  ).toContainText("default");
  await expect(selected).toHaveValue(secondViewId);
  await expect(search).toHaveValue("panel");
});

test("a draft the address no longer holds never follows the default to another view", async ({
  page,
}) => {
  const otherView = {
    ...baseView(),
    id: secondViewId,
    name: "Other register",
    definition: { ...baseView().definition, search: "panel" },
  };
  const api = await installViewsApi(page, {
    initialDefault: true,
    additionalViews: [otherView],
  });
  await page.goto(`/openview?section=views&module=${moduleId}`);
  const selected = page.getByRole("combobox", { name: "Saved view" });
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(selected).toHaveValue(viewId);
  await search.fill("compressor");
  await expect(page).toHaveURL(/[?&]changes=/);
  await settleReact(page);
  // Next updates useSearchParams after a replaceState, in a transition. The
  // native call holds that update back, so the page's search params still
  // show "compressor" when the view changes, as they can on a loaded machine.
  expect(
    await page.evaluate(
      () => window.history.replaceState !== History.prototype.replaceState,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    window.history.replaceState = History.prototype.replaceState.bind(
      window.history,
    );
  });
  await search.fill("pump");
  await expect(page).not.toHaveURL(/[?&]changes=/);

  api.changeDefaultElsewhere(secondViewId);
  await api.triggerInvalidation("saved_views");
  await expect(selected).toHaveValue(secondViewId);
  await expect(search).toHaveValue("panel");
});

test("a draft reverted before the page reads it back from the address stays off the next view", async ({
  page,
}) => {
  const otherView = {
    ...baseView(),
    id: secondViewId,
    name: "Other register",
    definition: { ...baseView().definition, search: "panel" },
  };
  const api = await installViewsApi(page, {
    initialDefault: true,
    additionalViews: [otherView],
  });
  await page.goto(`/openview?section=views&module=${moduleId}`);
  const selected = page.getByRole("combobox", { name: "Saved view" });
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(selected).toHaveValue(viewId);
  await settleReact(page);
  // The native call never reaches Next, so the page's search params do not
  // show "compressor" yet when it is reverted, as on a loaded machine.
  await page.evaluate(() => {
    window.history.replaceState = History.prototype.replaceState.bind(
      window.history,
    );
  });
  await search.fill("compressor");
  await expect(page).toHaveURL(/[?&]changes=/);
  await search.fill("pump");

  api.changeDefaultElsewhere(secondViewId);
  await api.triggerInvalidation("saved_views");
  await expect(selected).toHaveValue(secondViewId);
  await expect(search).toHaveValue("panel");
});

test("Back and Forward give each view its own draft, also when a read lands during the traversal", async ({
  page,
}) => {
  const otherView = {
    ...baseView(),
    id: secondViewId,
    name: "Other register",
    definition: { ...baseView().definition, search: "panel" },
  };
  const api = await installViewsApi(page, { additionalViews: [otherView] });
  // Registered before Next's listener, so it can hold a traversal back.
  await page.addInitScript(() => {
    window.addEventListener("popstate", (event) => {
      if (document.documentElement.dataset.holdTraversal)
        event.stopImmediatePropagation();
    });
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const selected = page.getByRole("combobox", { name: "Saved view" });
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(search).toHaveValue("pump");
  await search.fill("alpha");
  await expect(page).toHaveURL(/[?&]changes=/);
  const firstEntry = page.url();
  await selected.selectOption(secondViewId);
  await page.getByRole("button", { name: "Discard and continue" }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]view=${secondViewId}`));
  await expect(search).toHaveValue("panel");
  await search.fill("beta");
  await expect(page).toHaveURL(/[?&]changes=/);
  const secondEntry = page.url();

  await page.goBack();
  await expect(selected).toHaveValue(viewId);
  await expect(search).toHaveValue("alpha");
  await expect(page).toHaveURL(firstEntry);
  await page.goForward();
  await expect(selected).toHaveValue(secondViewId);
  await expect(search).toHaveValue("beta");
  await expect(page).toHaveURL(secondEntry);

  // The address moves at popstate, but the page keeps the old view until the
  // traversal commits. Holding Next's popstate listener keeps that window open.
  await page.evaluate(() => {
    document.documentElement.dataset.holdTraversal = "true";
  });
  await page.goBack();
  await expect(page).toHaveURL(firstEntry);
  await expect(search).toHaveValue("beta");
  // A read that changes only the open view's record reruns the address mirror.
  otherView.updated_at = "2026-10-02T09:00:00Z";
  const reread = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/views" &&
      response.request().method() === "GET",
  );
  await api.triggerInvalidation("saved_views");
  await reread;
  await settleReact(page);
  await expect(page).toHaveURL(firstEntry);
  await page.evaluate(() => {
    delete document.documentElement.dataset.holdTraversal;
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: window.history.state }),
    );
  });
  await expect(selected).toHaveValue(viewId);
  await expect(search).toHaveValue("alpha");
  await expect(page).toHaveURL(firstEntry);
});

test("a held Back cannot put one entry's draft on a view that becomes the default", async ({
  page,
}) => {
  const entryView = {
    ...baseView(),
    id: secondViewId,
    name: "Entry register",
    definition: { ...baseView().definition, search: "entry" },
  };
  const nextDefault = {
    ...baseView(),
    id: thirdViewId,
    name: "Next default",
    definition: { ...baseView().definition, search: "panel" },
  };
  const api = await installViewsApi(page, {
    initialDefault: true,
    additionalViews: [entryView, nextDefault],
  });
  // Registered before Next's listener, so it can hold a traversal back.
  await page.addInitScript(() => {
    window.addEventListener("popstate", (event) => {
      if (document.documentElement.dataset.holdTraversal)
        event.stopImmediatePropagation();
    });
  });
  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${secondViewId}`,
  );
  const selected = page.getByRole("combobox", { name: "Saved view" });
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await expect(search).toHaveValue("entry");
  await search.fill("alpha");
  await expect(page).toHaveURL(/[?&]changes=/);
  const firstEntry = page.url();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Equipment", exact: true })
    .click();
  await page.getByRole("button", { name: "Discard and continue" }).click();
  await expect(page).not.toHaveURL(/[?&]view=/);
  await expect(selected).toHaveValue(viewId);
  await expect(search).toHaveValue("pump");

  await page.evaluate(() => {
    document.documentElement.dataset.holdTraversal = "true";
  });
  await page.goBack();
  await expect(page).toHaveURL(firstEntry);
  api.changeDefaultElsewhere(thirdViewId);
  await api.triggerInvalidation("saved_views");
  await expect(selected).toHaveValue(thirdViewId);
  await expect(search).toHaveValue("panel");
  await expect(page).toHaveURL(firstEntry);

  await page.evaluate(() => {
    delete document.documentElement.dataset.holdTraversal;
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: window.history.state }),
    );
  });
  await expect(selected).toHaveValue(secondViewId);
  await expect(search).toHaveValue("alpha");
  await expect(page).toHaveURL(firstEntry);
});

for (const localAction of ["revert", "save"] as const) {
  test(`same-view invalidation refreshes a clean implicit editor after local ${localAction}`, async ({
    page,
  }) => {
    const api = await installViewsApi(page, { initialDefault: true });
    await page.goto(`/openview?section=views&module=${moduleId}`);
    const selected = page.getByRole("combobox", { name: "Saved view" });
    const search = page.getByRole("searchbox", { name: "Search Equipment" });
    await expect(selected).toHaveValue(viewId);
    await search.fill("compressor");
    if (localAction === "revert") {
      await search.fill("pump");
    } else {
      await page
        .getByRole("button", { name: "Save view", exact: true })
        .click();
      await expect.poll(() => api.saved().definition.search).toBe("compressor");
    }
    // While it saves, Save view reads its pending label (TASK-0061 rule 4),
    // so wait until neither name is left.
    await expect(
      page.getByRole("button", { name: /^(Save view|Saving…)$/ }),
    ).toHaveCount(0);

    api.changeSavedViewElsewhere("panel");
    await api.triggerInvalidation("saved_views");
    await expect(selected).toHaveValue(viewId);
    await expect(search).toHaveValue("panel");
    await expect(page.getByText("Cooling panel 02")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save view", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  });
}

test.describe("OpenView workspace regional dates", () => {
  test.use({ locale: "en-US", timezoneId: "UTC" });

  for (const layout of ["table", "grid"] as const) {
    test(`${layout} Updated dates use the workspace locale and cross-midnight date`, async ({
      page,
    }) => {
      const api = await installViewsApi(page, {
        initialLayout: layout,
        disableInitialSearch: true,
      });
      api.workspace.locale = "fr-FR";
      api.workspace.timezone = "America/Los_Angeles";
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      await expect(
        page
          .getByLabel("Record results", { exact: true })
          .getByText("22 sept. 2026", { exact: false })
          .first(),
      ).toBeVisible();
    });
  }

  test("record details and history localize workspace timestamps with their existing precision", async ({
    page,
  }) => {
    const api = await installViewsApi(page, { disableInitialSearch: true });
    api.workspace.locale = "fr-FR";
    api.workspace.timezone = "America/Los_Angeles";
    await page.route("**/api/audit-logs?**", (route) =>
      route.fulfill({
        json: keysetPageOf(
          [
            {
              id: "00000000-0000-4000-8000-000000000199",
              created_at: "2026-09-23T00:00:00Z",
              performed_by: userId,
              action: "update",
              before: { data: { [nameFieldId]: "Earlier title" } },
              after: { data: { [nameFieldId]: "Centrifugal pump 04" } },
              actor_label: "Regional test actor",
            },
          ],
          { limit: 50 },
        ),
      }),
    );
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
    );
    const inspector = page.getByRole("dialog", {
      name: "Record details",
      exact: true,
    });
    await expect(
      inspector.getByText("Updated 22 sept. 2026", { exact: false }),
    ).toBeVisible();
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    await expect(
      inspector.getByText(/22 sept\. 2026.*17:00/).first(),
    ).toBeVisible();
  });

  test("S4-C5: a reader opens a record's history by the record alone and sees readable changes only", async ({
    page,
  }) => {
    await installViewsApi(page, { disableInitialSearch: true });
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: authMeBody({
          id: userId,
          role: "member",
          access: [
            { department_id: departmentId, module_id: null, level: "read" },
          ],
        }),
      }),
    );
    const historyReads: URLSearchParams[] = [];
    await page.route("**/api/audit-logs?**", (route) => {
      historyReads.push(new URL(route.request().url()).searchParams);
      return route.fulfill({
        json: keysetPageOf(
          [
            // S4-C4: a redacted value counts as hidden for a reader, so
            // the panel leaves this entry out; other fields the server
            // already left out.
            {
              id: "00000000-0000-4000-8000-000000000198",
              created_at: "2026-09-24T00:00:00Z",
              performed_by: userId,
              action: "update",
              before: { data: { [nameFieldId]: "[REDACTED]" } },
              after: { data: { [nameFieldId]: "[REDACTED]" } },
              actor_label: null,
              actor_name: "Ana Cruz",
            },
            {
              id: "00000000-0000-4000-8000-000000000199",
              created_at: "2026-09-23T00:00:00Z",
              performed_by: userId,
              action: "update",
              before: { data: { [nameFieldId]: "Earlier title" } },
              after: { data: { [nameFieldId]: "Centrifugal pump 04" } },
              actor_label: null,
              actor_name: "Ana Cruz",
            },
          ],
          { limit: 50 },
        ),
      });
    });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
    );
    const inspector = page.getByRole("dialog", {
      name: "Record details",
      exact: true,
    });
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    const history = inspector.getByRole("list", {
      name: "Record history",
      exact: true,
    });
    await expect(history.getByRole("listitem").first()).toContainText(
      "Changed Equipment name",
    );
    await expect(history.getByRole("listitem").first()).toContainText(
      "Earlier title to Centrifugal pump 04",
    );
    await expect(history.getByRole("listitem").first()).toContainText(
      "Ana Cruz",
    );
    await expect(history).not.toContainText("no longer shown");
    // One entry: the redacted-only change is left out.
    await expect(history.locator(":scope > li")).toHaveCount(1);
    // The reader path: no department, the record's own read check.
    expect(historyReads.map((params) => params.toString())).toEqual([
      `entity_type=records&entity_id=${recordOneId}&limit=20`,
    ]);
  });

  test("a long record history loads older entries with the server cursor and ends the list", async ({
    page,
  }) => {
    await installViewsApi(page, { disableInitialSearch: true });
    const entries = Array.from({ length: 25 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(400 + index).padStart(12, "0")}`,
      created_at: `2026-09-${String(25 - index).padStart(2, "0")}T00:00:00Z`,
      performed_by: userId,
      action: "update",
      before: { data: { [nameFieldId]: `Before ${index + 1}` } },
      after: { data: { [nameFieldId]: `After ${index + 1}` } },
      actor_label: null,
      actor_name: "Ana Cruz",
    }));
    const reads: URLSearchParams[] = [];
    await page.route("**/api/audit-logs?**", (route) => {
      const params = new URL(route.request().url()).searchParams;
      reads.push(params);
      const cursor = params.get("cursor");
      const limit = Number(params.get("limit") ?? 20);
      const start = cursor
        ? Number(cursor.replace("after-", ""))
        : Number(params.get("offset") ?? 0);
      return route.fulfill({
        json: keysetPageOf(entries.slice(start, start + limit), {
          limit,
          offset: start,
          total: entries.length,
          cursorPage: Boolean(cursor),
        }),
      });
    });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
    );
    const inspector = page.getByRole("dialog", { name: "Record details" });
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    const history = inspector.getByRole("list", {
      name: "Record history",
      exact: true,
    });
    const historyItems = history.locator(":scope > li");
    await expect(historyItems).toHaveCount(20);
    await inspector
      .getByRole("button", { name: "Load more", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(historyItems).toHaveCount(25);
    await expect(
      inspector.getByText("End of list", { exact: true }),
    ).toBeVisible();
    expect(
      reads.map((params) => [params.get("cursor"), params.get("offset")]),
    ).toEqual([
      [null, null],
      ["after-20", null],
    ]);
  });

  test("a refused later record history page clears entries and Try again recovers", async ({
    page,
  }) => {
    await installViewsApi(page, { disableInitialSearch: true });
    const entries = Array.from({ length: 25 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(450 + index).padStart(12, "0")}`,
      created_at: `2026-09-${String(25 - index).padStart(2, "0")}T00:00:00Z`,
      performed_by: userId,
      action: "update",
      before: { data: { [nameFieldId]: `Before ${index + 1}` } },
      after: { data: { [nameFieldId]: `After ${index + 1}` } },
      actor_label: null,
      actor_name: "Ana Cruz",
    }));
    let refuseCursor = true;
    let refuseAll = false;
    await page.route("**/api/audit-logs?**", (route) => {
      const params = new URL(route.request().url()).searchParams;
      const cursor = params.get("cursor");
      if (refuseCursor && (cursor || refuseAll)) {
        refuseAll = true;
        return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      }
      const limit = Number(params.get("limit") ?? 20);
      const start = cursor
        ? Number(cursor.replace("after-", ""))
        : Number(params.get("offset") ?? 0);
      return route.fulfill({
        json: keysetPageOf(entries.slice(start, start + limit), {
          limit,
          offset: start,
          total: entries.length,
          cursorPage: Boolean(cursor),
        }),
      });
    });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
    );
    const inspector = page.getByRole("dialog", { name: "Record details" });
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    const history = inspector.getByRole("list", {
      name: "Record history",
      exact: true,
    });
    const historyItems = history.locator(":scope > li");
    await expect(historyItems).toHaveCount(20);
    await inspector
      .getByRole("button", { name: "Load more", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      inspector.getByText("History could not be loaded."),
    ).toBeVisible();
    await expect(historyItems).toHaveCount(0);
    // Revisiting History while still refused must stay denied (no cached page 1).
    await inspector.getByRole("tab", { name: "Details", exact: true }).click();
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    await expect(
      inspector.getByText("History could not be loaded."),
    ).toBeVisible();
    await expect(historyItems).toHaveCount(0);
    refuseCursor = false;
    refuseAll = false;
    await inspector.getByRole("button", { name: "Try again" }).click();
    await expect(historyItems).toHaveCount(20);
  });

  test("a 403 on one record's history denies the history family until Retry", async ({
    page,
  }) => {
    await installViewsApi(page, { disableInitialSearch: true });
    const entries = Array.from({ length: 25 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(475 + index).padStart(12, "0")}`,
      created_at: `2026-09-${String(25 - index).padStart(2, "0")}T00:00:00Z`,
      performed_by: userId,
      action: "update",
      before: { data: { [nameFieldId]: `Before ${index + 1}` } },
      after: { data: { [nameFieldId]: `After ${index + 1}` } },
      actor_label: null,
      actor_name: "Ana Cruz",
    }));
    let refuseAll = false;
    await page.route("**/api/audit-logs?**", (route) => {
      const params = new URL(route.request().url()).searchParams;
      const cursor = params.get("cursor");
      if (cursor || refuseAll) {
        refuseAll = true;
        return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      }
      const limit = Number(params.get("limit") ?? 20);
      return route.fulfill({
        json: keysetPageOf(entries.slice(0, limit), {
          limit,
          offset: 0,
          total: entries.length,
          cursorPage: false,
        }),
      });
    });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordTwoId}`,
    );
    const inspector = page.getByRole("dialog", { name: "Record details" });
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    const history = inspector.getByRole("list", {
      name: "Record history",
      exact: true,
    });
    await expect(history.locator(":scope > li")).toHaveCount(20);
    await inspector.getByRole("button", { name: "Close", exact: true }).click();
    await page
      .getByRole("button", { name: "Centrifugal pump 04", exact: true })
      .click();
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    await expect(history.locator(":scope > li")).toHaveCount(20);
    await inspector
      .getByRole("button", { name: "Load more", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      inspector.getByText("History could not be loaded."),
    ).toBeVisible();
    await inspector.getByRole("button", { name: "Close", exact: true }).click();
    // Returning to the other record whose page 1 was cached must stay denied.
    await page
      .getByRole("button", { name: "Cooling panel 02", exact: true })
      .click();
    await openedSheet(inspector);
    await inspector.getByRole("tab", { name: "History", exact: true }).click();
    await expect(
      inspector.getByText("History could not be loaded."),
    ).toBeVisible();
    await expect(history.locator(":scope > li")).toHaveCount(0);
  });

  test("failed regional reads keep record content usable and recover dates separately", async ({
    page,
  }) => {
    const api = await installViewsApi(page, { disableInitialSearch: true });
    api.workspace.locale = "fr-FR";
    api.workspace.timezone = "America/Los_Angeles";
    api.failWorkspaceRead(true);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const results = page.getByLabel("Record results", { exact: true });
    await expect(
      results.getByRole("button", { name: "Centrifugal pump 04", exact: true }),
    ).toBeVisible();
    await expect(
      results.getByText("Date unavailable", { exact: true }).first(),
    ).toBeVisible();
    api.failWorkspaceRead(false);
    await page
      .getByRole("button", {
        name: "Try again",
        description: /regional settings/i,
        exact: true,
      })
      .click();
    await expect(
      results.getByText("22 sept. 2026", { exact: false }).first(),
    ).toBeVisible();
    api.failWorkspaceRead(true);
    await api.triggerInvalidation("workspace_profiles");
    await expect(
      page.getByRole("button", {
        name: "Try again",
        description: /regional settings/i,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      results.getByText("22 sept. 2026", { exact: false }).first(),
    ).toBeVisible();
  });

  test("regional invalidation replaces a cold old read without discarding a local view draft", async ({
    page,
  }) => {
    const api = await installViewsApi(page, { disableInitialSearch: true });
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = true;
    await page.route("**/api/workspace", async (route) => {
      if (held) {
        await pending;
        await route
          .fulfill({
            json: { ...api.workspace, locale: "en-US", timezone: "UTC" },
          })
          .catch(() => {});
      } else await route.fulfill({ json: api.workspace });
    });
    try {
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const results = page.getByLabel("Record results", { exact: true });
      await expect(
        results.getByRole("button", {
          name: "Centrifugal pump 04",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        results.getByText("Date unavailable", { exact: true }).first(),
      ).toBeVisible();
      await page
        .getByRole("searchbox", { name: "Search Equipment", exact: true })
        .fill("Cooling");
      held = false;
      api.workspace.locale = "fr-FR";
      api.workspace.timezone = "America/Los_Angeles";
      await api.triggerInvalidation("workspace_profiles");
      await expect(
        results.getByText("22 sept. 2026", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("searchbox", { name: "Search Equipment", exact: true }),
      ).toHaveValue("Cooling");
      release();
      await expect(
        results.getByText("22 sept. 2026", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Save view", exact: true }),
      ).toBeEnabled();
    } finally {
      release();
    }
  });

  test("a prior account regional response cannot replace the next account dates", async ({
    page,
  }) => {
    const api = await installViewsApi(page, { disableInitialSearch: true });
    let actor = userId;
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: actor,
          organization_id: defaultOrganization.org_id,
          setup_required: false,
          default_organization_blocked: null,
        },
      }),
    );
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: authMeBody({
          id: actor,
          role: "admin",
          access: [],
          default_organization_blocked: null,
        }),
      }),
    );
    await page.route("**/api/workspace", async (route) => {
      if (actor === userId) {
        await pending;
        await route
          .fulfill({
            json: {
              ...api.workspace,
              locale: "fr-FR",
              timezone: "America/Los_Angeles",
            },
          })
          .catch(() => {});
      } else
        await route.fulfill({
          json: { ...api.workspace, locale: "ja-JP", timezone: "Asia/Tokyo" },
        });
    });
    try {
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const results = page.getByLabel("Record results", { exact: true });
      await expect(
        results.getByText("Date unavailable", { exact: true }).first(),
      ).toBeVisible();
      actor = otherAccountId;
      await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
      await expect(
        results.getByText("2026/09/23", { exact: false }).first(),
      ).toBeVisible();
      release();
      await expect(
        results.getByText("2026/09/23", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        results.getByText("22 sept. 2026", { exact: false }),
      ).toHaveCount(0);
    } finally {
      release();
    }
  });
});

test("stale conflict can reload the authoritative saved version without losing it implicitly", async ({
  page,
}) => {
  const api = await installViewsApi(page);

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  // The view picker names the selected saved view (OD1).
  await expect(selectedView(page)).toHaveText(/^Equipment register/);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await search.fill("my local edit");
  api.makeNextPatchStale();
  await page.getByRole("button", { name: "Save view", exact: true }).click();

  // The changed-fields text is owned by "server-backed Views preserve edits
  // through save, conflict, archive, restore, and module default changes".
  const conflictDialog = page.getByRole("dialog", {
    name: "Update saved view",
  });
  await expect(
    conflictDialog.getByText(/local search “my local edit”/),
  ).toBeVisible();
  expect(api.saved().definition.search).toBe("external edit");
  await conflictDialog.getByRole("button", { name: "Reload latest" }).click();

  await expect(conflictDialog).toBeHidden();
  await expect(search).toHaveValue("external edit");
  await expect(
    page.getByRole("button", { name: "Save view", exact: true }),
  ).toHaveCount(0);
  expect(api.saved().definition.search).toBe("external edit");
});

test("a save that ends after Back to another module never adds its view to that module's list", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, { includeReceivable: true });
  const { view, receivableModule, receivableView } = calculatedFieldIds;
  const save = gate();
  await page.route(`**/api/views/${view}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    save.signalStarted();
    await save.wait;
    return route.fulfill({
      status: 409,
      json: {
        detail: {
          code: "stale_revision",
          message: "View changed; reload before saving",
          current_revision: 2,
        },
      },
    });
  });
  await page.goto(
    `/openview?section=views&module=${receivableModule}&view=${receivableView}`,
  );
  await expect(selectedView(page)).toHaveText(/^All receivables/);
  const entries = await page.evaluate(() => window.history.length);
  await page.getByRole("link", { name: "Paylist", exact: true }).click();
  await expect(selectedView(page)).toHaveText(/^All paylists/);
  await page.getByRole("searchbox", { name: "Search Paylist" }).fill("late");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await save.started;
  // One jump back to the first module: the draft may hold its own entry. A loop
  // of `goBack` can leave the app, because it ends at any address event, also at
  // the page's own late one.
  await page.evaluate(
    (first) => window.history.go(first - window.history.length),
    entries,
  );
  await expect
    .poll(() => new URL(page.url()).searchParams.get("module"))
    .toBe(receivableModule);
  await expect(selectedView(page)).toHaveText(/^All receivables/);
  const latest = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/views/${view}` &&
      response.request().method() === "GET",
  );
  save.release();
  await latest;
  await settleReact(page);
  await expect(
    page.locator("#openview-saved-view option", { hasText: "All paylists" }),
  ).toHaveCount(0);
  await expect(page.locator("#openview-saved-view option")).toHaveText([
    "All records",
    "All receivables · default",
  ]);
  expect(new URL(page.url()).searchParams.get("module")).toBe(receivableModule);
});

test("a saved view beyond the first page loads through its UUID deep link", async ({
  page,
}) => {
  const api = await installViewsApi(page, { deepViewBeyondBound: true });

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  // The view picker names the selected saved view (OD1).
  await expect(selectedView(page)).toHaveText(/^Equipment register/);
  await expect(page.getByLabel("Saved view")).toHaveValue(viewId);
  await expect(
    page.getByRole("button", { name: "Load more metadata" }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "unavailable" }),
  ).toHaveCount(0);
  expect(api.requests).toContain(`GET /api/views/${viewId}`);
  await page.getByRole("button", { name: "Load more metadata" }).click();
  await expect(
    page.getByRole("button", { name: "Load more metadata" }),
  ).toHaveCount(0);
  await expect(
    page.locator(`#openview-saved-view option[value="${viewId}"]`),
  ).toHaveCount(1);

  await openViewAction(page, "Archive view");
  await page
    .getByRole("alertdialog", { name: "Archive saved view?" })
    .getByRole("button", { name: "Archive view" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "archived" }),
  ).toBeVisible();
  expect(api.saved().is_deleted).toBe(true);

  await expect(page).toHaveURL((url) => !url.searchParams.has("view"));
  await openArchivedViews(page);
  const archivedDialog = page.getByRole("dialog", { name: "Archived views" });
  await expect(
    archivedDialog.getByText("Equipment register", { exact: true }),
  ).toBeVisible();
  await expect(
    archivedDialog.getByRole("button", {
      name: "Restore Equipment register",
    }),
  ).toHaveCount(1);
  await archivedDialog
    .getByRole("button", { name: "Restore Equipment register" })
    .click();
  await expect(
    archivedDialog.getByRole("status").filter({ hasText: "restored" }),
  ).toBeVisible();
  expect(api.saved().is_deleted).toBe(false);
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("view") === viewId,
  );
  await archivedDialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByLabel("Saved view")).toHaveValue(viewId);
});

test("changing saved views resets loaded record rows and scroll", async ({
  page,
}) => {
  const secondView = {
    ...baseView(),
    id: secondViewId,
    name: "Compressor queue",
    definition: {
      ...baseView().definition,
      search: "compressor",
    },
  };
  await installViewsApi(page, {
    additionalViews: [secondView],
    recordCount: 120,
  });

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search Equipment" }).fill("");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Equipment register” was saved" }),
  ).toBeVisible();
  const footer = page.locator('[data-slot="infinite-list-footer"]');
  await expect(footer).toContainText("120 records");
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(96);
  await expect(footer).toContainText("120 records");

  await page.getByLabel("Saved view").selectOption(secondViewId);
  await expect(page.getByText("Compressor 01")).toBeVisible();
  await expect(page.getByText("Centrifugal pump 04")).toHaveCount(0);
  await expect(footer).toContainText("1 record");
});

test("invalid UUID view links recover to the first active catalog source", async ({
  page,
}) => {
  await installViewsApi(page);

  await page.goto("/openview?section=views&module=bad-module&view=bad-view");
  await expect(
    page.getByRole("heading", { level: 1, name: "Equipment" }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("searchbox", { name: "Search Equipment" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Return to workspace" }).click();
  await expect(page).toHaveURL(`/openview?section=views&module=${moduleId}`);
  await expect(
    page.getByRole("alert").filter({ hasText: "unavailable" }),
  ).toHaveCount(0);
});

test("a legacy sample Board URL cannot create a local OpenView record link", async ({
  page,
}) => {
  const api = await installViewsApi(page);
  await page.route("**/api/boards**", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: "Board unavailable" }),
    }),
  );

  await page.goto("/boards?board=sample-board-organization&section=overview");
  await expect(
    page.getByText("It may have been removed, or you may not have access."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Organization board" }),
  ).toHaveCount(0);
  await expect(
    page.locator('a[href^="/openview?module=service-requests&record="]'),
  ).toHaveCount(0);
  await expect(page).toHaveURL(
    "/boards?board=sample-board-organization&section=overview",
  );
  // The sidebar's Departments section reads the catalog on every page; no
  // other OpenView read may start from the legacy link.
  expect(
    api.requests.filter(
      (request) => !/\/api\/views\/data-sources(\?|$)/.test(request),
    ),
  ).toHaveLength(0);
});

test("Dashboard section loads the live Dashboard API without fetching saved Views", async ({
  page,
}) => {
  let savedViewRequests = 0;
  let dashboardListRequests = 0;
  await page.route("**/api/views**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/views/data-sources") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: [
            {
              id: moduleId,
              name: "Equipment",
              department_id: departmentId,
              title_field_id: null,
            },
          ],
          pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
        }),
      });
    }
    savedViewRequests += 1;
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: "{}",
    });
  });
  // A new Dashboard needs a department to belong to.
  await page.route("**/api/departments**", async (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            id: departmentId,
            department_name: "Field service",
            created_at: "2026-09-23T00:00:00Z",
            updated_at: "2026-09-23T00:00:00Z",
            deleted_at: null,
            is_deleted: false,
            performed_by: null,
          },
        ],
        pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
      }),
    }),
  );
  await page.route("**/api/dashboards**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/dashboards") {
      dashboardListRequests += 1;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: [],
          pagination: wirePagination({ limit: 25, count: 0, total: 0 }),
        }),
      });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/openview?section=dashboards");
  await expect(
    page.getByRole("heading", { name: "Set up the Field service dashboard" }),
  ).toBeVisible();
  expect(dashboardListRequests).toBeGreaterThan(0);
  expect(savedViewRequests).toBe(0);
});

test("Views show authorized labels while filters keep stable choice and eligible user IDs", async ({
  page,
}) => {
  const choiceId = "00000000-0000-4000-8000-000000000031";
  const eligibleUserId = "00000000-0000-4000-8000-000000000032";
  const secondEligibleUserId = "00000000-0000-4000-8000-000000000035";
  const unavailableUserId = "00000000-0000-4000-8000-000000000033";
  const userFieldId = "00000000-0000-4000-8000-000000000034";
  const label = "Awaiting review";
  await installViewsApi(page, { disableInitialSearch: true });

  const view = baseView();
  view.definition = {
    ...view.definition,
    columns: [
      { field_id: nameFieldId, expected_type: "text" },
      { field_id: statusFieldId, expected_type: "select" },
      { field_id: userFieldId, expected_type: "user" },
    ],
    filters: [],
    search: null,
    search_fields: [],
  };
  view.presentation = {
    ...view.presentation,
    column_field_ids: [nameFieldId, statusFieldId, userFieldId],
    primary_field_id: nameFieldId,
    secondary_field_id: statusFieldId,
  };
  await page.route("**/api/views**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "GET" &&
      pathname === "/api/views/data-sources/" + moduleId + "/fields"
    ) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(
            [
              wireField({
                id: nameFieldId,
                module_id: moduleId,
                name: "Equipment name",
                type: "text",
                required: true,
                position: 0,
              }),
              wireField({
                id: statusFieldId,
                module_id: moduleId,
                name: "Status",
                type: "select",
                position: 1,
                config: {
                  options: [{ id: choiceId, label }],
                },
              }),
              wireField({
                id: userFieldId,
                module_id: moduleId,
                name: "Assignee",
                type: "user",
                position: 2,
              }),
            ],
            { limit: 100 },
          ),
        ),
      });
    }
    if (request.method() === "GET" && pathname === "/api/views")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pageOf([view], { limit: 100 })),
      });
    if (request.method() === "GET" && pathname === "/api/views/" + viewId)
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(view),
      });
    return route.fallback();
  });

  let assignableUsersPath: string | null = null;
  let assignableUsersRequests = 0;
  let eligibleUserAvailable = true;
  let assignableUsersHasMore = false;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === "/api/modules/" + moduleId + "/assignable-users" &&
      request.method() === "GET"
    )
      assignableUsersRequests += 1;
  });
  await page.route(
    "**/api/modules/" + moduleId + "/assignable-users**",
    async (route) => {
      const requestUrl = new URL(route.request().url());
      assignableUsersPath = requestUrl.pathname;
      const search = (requestUrl.searchParams.get("search") ?? "")
        .trim()
        .toLowerCase();
      const people = eligibleUserAvailable
        ? [
            {
              id: eligibleUserId,
              display_name: "Alex Reader",
              username: "alex.reader",
            },
            {
              id: secondEligibleUserId,
              display_name: "Sam Writer",
              username: "sam.writer",
            },
          ]
        : [];
      const matched = search
        ? people.filter(
            (person) =>
              person.display_name.toLowerCase().includes(search) ||
              person.username.toLowerCase().includes(search),
          )
        : people;
      return route.fulfill({
        headers: { "cache-control": "private, no-store" },
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(matched, { limit: 100, hasMore: assignableUsersHasMore }),
        ),
      });
    },
  );

  const rows = [
    {
      ...record(recordOneId, "Centrifugal pump 04", label),
      data: {
        ...record(recordOneId, "Centrifugal pump 04", label).data,
        [statusFieldId]: choiceId,
        [userFieldId]: eligibleUserId,
      },
      display_values: {
        [statusFieldId]: label,
        [userFieldId]: "Alex Reader",
      },
    },
    {
      ...record(recordTwoId, "Cooling panel 02", label),
      data: {
        ...record(recordTwoId, "Cooling panel 02", label).data,
        [statusFieldId]: choiceId,
        [userFieldId]: unavailableUserId,
      },
      display_values: {
        [statusFieldId]: label,
        [userFieldId]: "Unavailable user",
      },
    },
  ];
  let recordQueryCount = 0;
  await page.route("**/api/records/query", async (route) => {
    recordQueryCount += 1;
    const request = route.request().postDataJSON() as {
      definition: QueryDefinition;
      limit?: number;
      offset?: number;
    };
    const limit = request.limit ?? 25;
    const offset = request.offset ?? 0;
    const items = rows
      .map((row) => ({
        ...row,
        display_values: {
          ...row.display_values,
          [userFieldId]:
            row.data[userFieldId] === eligibleUserId && !eligibleUserAvailable
              ? "Unavailable user"
              : row.display_values[userFieldId],
        },
      }))
      .slice(offset, offset + limit);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        pageOf(items, { limit, offset, total: rows.length, hasMore: false }),
      ),
    });
  });

  await page.goto(
    "/openview?section=views&module=" + moduleId + "&view=" + viewId,
  );
  await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Alex Reader", { exact: true })).toBeVisible();
  const eligibleRecord = page
    .getByRole("row")
    .filter({ hasText: "Centrifugal pump 04" });
  await expect(
    eligibleRecord.getByText("Alex Reader", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Unavailable user", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(new RegExp(eligibleUserId))).toHaveCount(0);
  await expect(page.getByText(unavailableUserId, { exact: true })).toHaveCount(
    0,
  );

  const statusDialog = await openFilterChip(page, "Status");
  const choiceCheckbox = statusDialog.getByRole("checkbox", {
    name: new RegExp(`^${label}`),
  });
  await expect(choiceCheckbox).toBeVisible();
  const choiceRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/records/query" || request.method() !== "POST")
      return false;
    const body = request.postDataJSON() as { definition: QueryDefinition };
    return body.definition.filters.some(
      (filter) =>
        filter.field_id === statusFieldId && filter.value === choiceId,
    );
  });
  await choiceCheckbox.check();
  const choiceQuery = await choiceRequest;
  expect(
    (choiceQuery.postDataJSON() as { definition: QueryDefinition }).definition
      .filters,
  ).toContainEqual({
    field_id: statusFieldId,
    expected_type: "select",
    operator: "eq",
    value: choiceId,
  });
  await page.keyboard.press("Escape");

  const bar = filterBar(page);
  const userDialog = await openFilterChip(page, "Assignee");
  // N6-a: user fields keep membership ("is one of" / in) under More options.
  await userDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    userDialog
      .getByLabel("Condition", { exact: true })
      .getByRole("option", { name: "is one of", exact: true }),
  ).toHaveCount(1);
  await expect.poll(() => assignableUsersRequests).toBeGreaterThan(0);
  expect(assignableUsersPath).toBe(
    "/api/modules/" + moduleId + "/assignable-users",
  );
  const alexCheckbox = userDialog.getByRole("checkbox", {
    name: "Alex Reader",
  });
  const samCheckbox = userDialog.getByRole("checkbox", {
    name: "Sam Writer",
  });
  await expect(alexCheckbox).toBeVisible();
  await expect(
    userDialog.getByRole("checkbox", { name: unavailableUserId }),
  ).toHaveCount(0);
  const userRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/records/query" || request.method() !== "POST")
      return false;
    const body = request.postDataJSON() as { definition: QueryDefinition };
    return body.definition.filters.some(
      (filter) =>
        filter.field_id === userFieldId && filter.value === eligibleUserId,
    );
  });
  await alexCheckbox.check();
  const userQuery = await userRequest;
  expect(
    (userQuery.postDataJSON() as { definition: QueryDefinition }).definition
      .filters,
  ).toContainEqual({
    field_id: userFieldId,
    expected_type: "user",
    operator: "eq",
    value: eligibleUserId,
  });
  // Searching people must keep already-chosen Alex Reader visible and checked,
  // and must never mark Alex unavailable while a search is active.
  const searchPeople = userDialog.getByRole("searchbox", {
    name: "Search people",
  });
  const searchSam = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/modules/" + moduleId + "/assignable-users" &&
      url.searchParams.get("search") === "Sam"
    );
  });
  await searchPeople.fill("Sam");
  await searchSam;
  await expect(samCheckbox).toBeVisible();
  await expect(alexCheckbox).toBeVisible();
  await expect(alexCheckbox).toBeChecked();
  await expect(userDialog.getByText(/unavailable/i)).toHaveCount(0);

  // Selecting a second person upgrades the user filter to membership (in).
  const multiUserRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/records/query" || request.method() !== "POST")
      return false;
    const body = request.postDataJSON() as { definition: QueryDefinition };
    return body.definition.filters.some(
      (filter) =>
        filter.field_id === userFieldId &&
        filter.operator === "in" &&
        Array.isArray(filter.value) &&
        filter.value.length === 2,
    );
  });
  await samCheckbox.check();
  const multiUserQuery = await multiUserRequest;
  expect(
    (multiUserQuery.postDataJSON() as { definition: QueryDefinition })
      .definition.filters,
  ).toContainEqual({
    field_id: userFieldId,
    expected_type: "user",
    operator: "in",
    value: [eligibleUserId, secondEligibleUserId],
  });
  await expect(
    bar.getByRole("button", { name: "Assignee: Alex Reader, Sam Writer" }),
  ).toBeVisible();
  await searchPeople.fill("");
  await expect(samCheckbox).toBeVisible();
  await samCheckbox.uncheck();
  await expect(page.getByText(eligibleUserId, { exact: true })).toHaveCount(0);
  await expect(page.getByText(unavailableUserId, { exact: true })).toHaveCount(
    0,
  );
  // Incomplete paginated list must not mark the chosen person unavailable.
  assignableUsersHasMore = true;
  eligibleUserAvailable = false;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "group_access",
    module_id: moduleId,
  });
  await expect(
    userDialog.getByText(
      "Showing the first 100 people. Search to narrow the list.",
    ),
  ).toBeVisible();
  await expect(userDialog.getByText(/unavailable/i)).toHaveCount(0);

  // Complete empty list after revocation reports the unavailable person plainly.
  const readsBeforeEligibilityChange = recordQueryCount;
  assignableUsersHasMore = false;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "group_access",
    module_id: moduleId,
  });
  await expect
    .poll(() => recordQueryCount)
    .toBeGreaterThan(readsBeforeEligibilityChange);
  await expect(
    eligibleRecord.getByText("Unavailable user", { exact: true }),
  ).toBeVisible();
  await expect(
    eligibleRecord.getByText("Alex Reader", { exact: true }),
  ).toHaveCount(0);
  await expect(
    userDialog.getByText("One selected person is unavailable."),
  ).toBeVisible();
});

async function installRecordCommands(page: Page) {
  const calls: {
    method: string;
    path: string;
    ifMatch?: string;
    body?: Record<string, unknown>;
  }[] = [];
  let staleNextSave = false;
  await page.route("**/api/records**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (
      /\/api\/records\/(query|grouped-query|window-query|aggregate-query)$/.test(
        path,
      )
    )
      return route.fallback();
    const body = request.postData()
      ? (request.postDataJSON() as Record<string, unknown>)
      : undefined;
    calls.push({
      method: request.method(),
      path,
      ifMatch: request.headers()["if-match"],
      body,
    });
    const stored = record(recordOneId, "Centrifugal pump 04", "In service");
    if (request.method() === "PATCH" && staleNextSave) {
      staleNextSave = false;
      return route.fulfill({
        status: 412,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Record changed" }),
      });
    }
    if (request.method() === "DELETE")
      return route.fulfill({ status: 204, body: "" });
    if (request.method() === "POST" && path === "/api/records")
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          ...stored,
          id: recordTwoId,
          data: (body?.data as Record<string, unknown>) ?? {},
          display_values: {},
        }),
      });
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...stored,
        updated_at:
          request.method() === "GET"
            ? stored.updated_at
            : "2026-09-24T00:00:00Z",
      }),
    });
  });
  return {
    calls,
    staleNextSave: () => {
      staleNextSave = true;
    },
  };
}

test("record details save every active value with the revision the user opened", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  const commands = await installRecordCommands(page);
  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
  );
  const details = page.getByRole("dialog", { name: "Record details" });
  await expect(
    details.getByRole("heading", { name: "Centrifugal pump 04" }),
  ).toBeVisible();

  await details.getByRole("button", { name: "Edit record" }).click();
  await details.getByLabel("Serial number").fill("SN-NEW");
  commands.staleNextSave();
  await details.getByRole("button", { name: "Save changes" }).click();
  await expect(
    details.getByText("This record changed after you opened it"),
  ).toBeVisible();
  const stale = commands.calls.find((call) => call.method === "PATCH");
  expect(stale?.ifMatch).toBe('"2026-09-23T00:00:00Z"');
  // A save replaces every active value, so unchanged values travel too.
  expect(stale?.body?.data).toMatchObject({
    [nameFieldId]: "Centrifugal pump 04",
    [serialFieldId]: "SN-NEW",
    [statusFieldId]: inServiceChoiceId,
  });
  await expect(details.getByLabel("Serial number")).toHaveValue("SN-NEW");

  await details.getByRole("button", { name: "Load latest values" }).click();
  await expect(details.getByLabel("Serial number")).toHaveValue("S");
  await details.getByLabel("Serial number").fill("SN-AGAIN");
  await details.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Record saved.")).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Edit record" }),
  ).toBeVisible();
  expect(
    commands.calls.filter((call) => call.method === "PATCH").at(-1)?.body?.data,
  ).toMatchObject({ [serialFieldId]: "SN-AGAIN" });
});

test("an administrator can preview and confirm deleted-record purging with a fresh password for each attempt", async ({
  page,
}) => {
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    deletedRecord: true,
  });
  await installRecordCommands(page);
  const recordPurgeCalls: {
    method: string;
    path: string;
    body?: Record<string, unknown>;
  }[] = [];
  const impact = {
    target_type: "record",
    target_id: recordOneId,
    operation: "purge",
    actor_id: userId,
    rows: [
      {
        entity_type: "records",
        entity_id: recordOneId,
        is_deleted: true,
        deleted_at: "2026-09-24T00:00:00Z",
        updated_at: "2026-09-24T00:00:00Z",
        state_fingerprint: "record-state",
        byte_count: null,
      },
      ...[
        "00000000-0000-4000-8000-000000000081",
        "00000000-0000-4000-8000-000000000082",
      ].map((entity_id) => ({
        entity_type: "record_events",
        entity_id,
        is_deleted: false,
        deleted_at: null,
        updated_at: "2026-09-24T00:00:00Z",
        state_fingerprint: "record-event-state",
      })),
      ...[
        "00000000-0000-4000-8000-000000000071",
        "00000000-0000-4000-8000-000000000072",
      ].map((entity_id) => ({
        entity_type: "relationship_edges",
        entity_id,
        is_deleted: true,
        deleted_at: "2026-09-24T00:00:00Z",
        updated_at: "2026-09-24T00:00:00Z",
        state_fingerprint: "link-state",
        byte_count: null,
      })),
    ],
    external_impacts: [
      {
        edge_id: "00000000-0000-4000-8000-000000000071",
        field_id: "00000000-0000-4000-8000-000000000073",
        external_record_id: "00000000-0000-4000-8000-000000000074",
        external_record_label: "Pump seal replacement",
        external_module_id: "00000000-0000-4000-8000-000000000075",
        external_module_name: "Work orders",
        external_department_id: "00000000-0000-4000-8000-000000000076",
        external_department_name: "Maintenance",
      },
    ],
    key_strips: [],
    derived_changes: [],
    blockers: [],
    impact_digest: "b".repeat(64),
    worksheet_count: 2,
  };
  const preview = {
    impact,
    token: "synthetic-record-challenge",
    expires_at: "2026-09-25T00:00:00Z",
    confirmation_name: "Server-supplied record title",
    last_successful_backup_at: null,
  };
  let rejectNextPurge = true;
  await page.route("**/api/records/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (
      path !== `/api/records/${recordOneId}/purge/preview` &&
      path !== `/api/records/${recordOneId}/purge`
    )
      return route.fallback();
    const body = request.postData()
      ? (request.postDataJSON() as Record<string, unknown>)
      : undefined;
    recordPurgeCalls.push({ method: request.method(), path, body });
    if (path.endsWith("/purge/preview"))
      return route.fulfill({ json: preview });
    if (rejectNextPurge) {
      rejectNextPurge = false;
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({
          detail: {
            code: "invalid_credentials",
            message: "Sensitive provider response",
          },
        }),
      });
    }
    return route.fulfill({
      json: { impact, operation_id: null },
    });
  });

  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
  );
  const details = page.getByRole("dialog", { name: "Record details" });
  await expect(
    details.getByRole("button", { name: "Restore record" }),
  ).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Delete forever", exact: true }),
  ).toBeVisible();

  await details
    .getByRole("button", { name: "Delete forever", exact: true })
    .click();
  const impactSummary = details
    .getByRole("status")
    .filter({ hasText: "This deletes" });
  await expect(impactSummary).toContainText("1 record");
  await expect(impactSummary).toContainText("2 links");
  await expect(impactSummary).toContainText("2 automation history entries");
  // Sheets on the record go with it: a count, never titles (sheets F2).
  await expect(details.getByText("2 sheets will be removed.")).toBeVisible();
  await expect(details.getByText(/Last successful backup/)).toHaveText(
    "Last successful backup: No successful backup recorded.",
  );
  await expect(details.getByText(/Work orders.*Maintenance/)).toBeVisible();
  await expect(
    details.getByText(/Pump seal replacement.*Work orders.*Maintenance/),
  ).toBeVisible();
  await expect(
    details.getByText(impact.external_impacts[0].external_record_id, {
      exact: true,
    }),
  ).toHaveCount(0);
  api.workspace.purge_enabled = false;
  await api.triggerInvalidation("workspace_profiles");
  await expect(details.getByLabel("Administrator password")).toHaveCount(0);
  await expect(
    details.getByRole("button", { name: "Restore record" }),
  ).toBeEnabled();
  api.workspace.purge_enabled = true;
  await api.triggerInvalidation("workspace_profiles");
  await details
    .getByRole("button", { name: "Delete forever", exact: true })
    .click();
  await expect(details.getByLabel("Administrator password")).toBeVisible();
  // The confirm fields have the height of every other field (V6B4).
  const desktop = page.viewportSize()!;
  for (const [size, height] of [
    [{ width: 1440, height: 900 }, 32],
    [{ width: 390, height: 844 }, 44],
  ] as const) {
    await page.setViewportSize(size);
    for (const label of ["Type the record name", "Administrator password"])
      await expect(details.getByLabel(label)).toHaveCSS(
        "height",
        `${height}px`,
      );
  }
  await page.setViewportSize(desktop);
  await details
    .getByLabel("Type the record name")
    .fill(preview.confirmation_name);
  await details
    .getByLabel("Administrator password")
    .fill("synthetic-test-passphrase");
  await details.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(details.getByText("Links to other records")).toHaveCount(0);
  expect(recordPurgeCalls.map(({ path }) => path)).toEqual([
    `/api/records/${recordOneId}/purge/preview`,
    `/api/records/${recordOneId}/purge/preview`,
  ]);
  await details
    .getByRole("button", { name: "Delete forever", exact: true })
    .click();
  await expect(
    details.getByText(/Pump seal replacement.*Work orders.*Maintenance/),
  ).toBeVisible();
  await expect(details.getByLabel("Type the record name")).toHaveValue("");
  await expect(details.getByLabel("Administrator password")).toHaveValue("");
  await details
    .getByLabel("Type the record name")
    .fill(preview.confirmation_name);
  await details
    .getByLabel("Administrator password")
    .fill("synthetic-test-passphrase");
  await details.getByRole("button", { name: "Delete record forever" }).click();
  await expect(details.getByRole("alert")).toHaveText(
    "Administrator verification failed. Confirm your password and access, then request a new review.",
  );

  await details
    .getByRole("button", { name: "Review again", exact: true })
    .click();
  await expect(details.getByLabel("Administrator password")).toHaveValue("");
  await details
    .getByLabel("Type the record name")
    .fill(preview.confirmation_name);
  await details
    .getByLabel("Administrator password")
    .fill("synthetic-test-passphrase");
  await details.getByRole("button", { name: "Delete record forever" }).click();
  await expect(page.getByText("Record deleted forever.")).toBeVisible();
  expect(recordPurgeCalls.map(({ method, path }) => [method, path])).toEqual([
    ["POST", `/api/records/${recordOneId}/purge/preview`],
    ["POST", `/api/records/${recordOneId}/purge/preview`],
    ["POST", `/api/records/${recordOneId}/purge/preview`],
    ["POST", `/api/records/${recordOneId}/purge`],
    ["POST", `/api/records/${recordOneId}/purge/preview`],
    ["POST", `/api/records/${recordOneId}/purge`],
  ]);
  expect(recordPurgeCalls[3]?.body).toEqual({
    token: preview.token,
    confirmation_name: preview.confirmation_name,
    password: "synthetic-test-passphrase",
  });
  expect(recordPurgeCalls[5]?.body).toEqual({
    token: preview.token,
    confirmation_name: preview.confirmation_name,
    password: "synthetic-test-passphrase",
  });
});

test("a blocked record purge lists the dependency and hides password confirmation", async ({
  page,
}) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    deletedRecord: true,
  });
  await installRecordCommands(page);
  let deletions = 0;
  await page.route(`**/api/records/${recordOneId}/purge**`, (route) => {
    if (!route.request().url().endsWith("/preview")) {
      deletions += 1;
      return route.fulfill({ status: 500 });
    }
    return route.fulfill({
      json: {
        token: "blocked-record-challenge",
        expires_at: "2026-09-25T00:00:00Z",
        confirmation_name: "Centrifugal pump 04",
        last_successful_backup_at: null,
        impact: {
          target_type: "record",
          target_id: recordOneId,
          operation: "purge",
          actor_id: userId,
          rows: [
            {
              entity_type: "records",
              entity_id: recordOneId,
              is_deleted: true,
              deleted_at: "2026-09-24T00:00:00Z",
              updated_at: "2026-09-24T00:00:00Z",
              state_fingerprint: "record-state",
            },
          ],
          external_impacts: [],
          key_strips: [],
          derived_changes: [],
          impact_digest: "b".repeat(64),
          blockers: [
            {
              code: "purge_board_dependency",
              entity_type: "board_record_links",
              entity_id: viewId,
              detail: "Remove the Board link before deleting this record.",
              conflicting_entity_type: null,
              conflicting_entity_id: null,
              field_id: null,
              field_name: null,
              module_id: null,
              module_name: null,
              department_id: null,
              department_name: null,
            },
          ],
        },
      },
    });
  });
  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
  );
  const details = page.getByRole("dialog", { name: "Record details" });
  await details
    .getByRole("button", { name: "Delete forever", exact: true })
    .click();
  await expect(details.getByRole("alert")).toContainText(
    "Remove the Board link before deleting this record.",
  );
  await expect(
    details.getByText("This deletes 1 record forever."),
  ).toBeVisible();
  // No sheets on the record: no sheet line.
  await expect(details.getByText(/will be removed\./)).toHaveCount(0);
  await expect(details.getByLabel("Administrator password")).toHaveCount(0);
  await expect(
    details.getByRole("button", { name: "Delete record forever" }),
  ).toHaveCount(0);
  expect(deletions).toBe(0);
});

test("members with write access can restore a deleted record but cannot see permanent deletion", async ({
  page,
}) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    deletedRecord: true,
    viewerRole: "member",
  });
  await installRecordCommands(page);
  await page.goto(
    `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
  );
  const details = page.getByRole("dialog", { name: "Record details" });
  await expect(
    details.getByRole("button", { name: "Restore record" }),
  ).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Delete forever", exact: true }),
  ).toHaveCount(0);
});

for (const state of ["disabled", "unknown", "unavailable"] as const) {
  test(`a deleted record remains restorable while permanent deletion is ${state}`, async ({
    page,
  }) => {
    const api = await installViewsApi(page, {
      disableInitialSearch: true,
      deletedRecord: true,
    });
    await installRecordCommands(page);
    api.workspace.purge_enabled = state === "unknown" ? undefined : false;
    api.failWorkspaceRead(state === "unavailable");
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}&record=${recordOneId}`,
    );
    const details = page.getByRole("dialog", { name: "Record details" });
    await expect(
      details.getByRole("button", { name: "Restore record" }),
    ).toBeEnabled();
    await expect(
      details.getByRole("button", { name: "Delete forever", exact: true }),
    ).toHaveCount(0);
  });
}

// Item 6: the 30th and last record of the views mock stands in for a record
// the person creates.
const createdRecordId = "00000000-0000-4000-8000-000000000059";
const createdRecordName = "Equipment 30";

/**
 * POST /api/records creates `createdRecordId`; a GET reads it, a PATCH
 * changes it and a DELETE deletes it, as the server would. Reads by its id answer from that
 * state: the match read (the view's deleted setting) finds it only while it
 * is active and no filter applies.
 */
async function installCreatedRecord(
  page: Page,
  { failMatch = false }: { failMatch?: boolean } = {},
) {
  await installRecordCommands(page);
  const matchReads: { filters: unknown[] }[] = [];
  const statusLabels: Record<string, string> = {
    [inServiceChoiceId]: "In service",
    [inspectionDueChoiceId]: "Inspection due",
  };
  let current: ReturnType<typeof record> | null = null;
  let deleted = false;
  const pageOfCurrent = (items: ReturnType<typeof record>[]) =>
    JSON.stringify(pageOf(items, { limit: 1, offset: 0, total: items.length }));
  await page.route("**/api/records", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    current = record(createdRecordId, createdRecordName, "In service");
    return route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(current),
    });
  });
  await page.route(`**/api/records/${createdRecordId}`, async (route) => {
    const method = route.request().method();
    if (!current || !["GET", "PATCH", "DELETE"].includes(method))
      return route.fallback();
    if (method === "GET")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(current),
      });
    if (method === "DELETE") {
      deleted = true;
      return route.fulfill({ status: 204, body: "" });
    }
    const { data } = route.request().postDataJSON() as {
      data: Record<string, unknown>;
    };
    const status = String(data[statusFieldId] ?? "");
    current = {
      ...current,
      data: { ...current.data, ...data },
      display_values: {
        ...current.display_values,
        [statusFieldId]: statusLabels[status] ?? status,
      },
      updated_at: "2026-09-24T00:00:00Z",
    };
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(current),
    });
  });
  await page.route("**/api/records/query", async (route: Route) => {
    const { definition } = route.request().postDataJSON() as {
      definition: QueryDefinition;
    };
    if (definition.search !== createdRecordId || !current)
      return route.fallback();
    if (definition.deleted === "include")
      return route.fulfill({
        contentType: "application/json",
        body: pageOfCurrent([
          deleted
            ? {
                ...current,
                is_deleted: true,
                deleted_at: "2026-09-24T00:00:00Z",
              }
            : current,
        ]),
      });
    matchReads.push({ filters: definition.filters });
    if (failMatch)
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Service unavailable" }),
      });
    return route.fulfill({
      contentType: "application/json",
      body: pageOfCurrent(
        deleted || definition.filters.length > 0 ? [] : [current],
      ),
    });
  });
  return { matchReads };
}

/** Creates "Equipment 30" through New record and waits for its sheet. */
async function createRecord(page: Page) {
  await page.getByRole("button", { name: "New record" }).click();
  const create = page.getByRole("dialog", { name: "New record" });
  await create.getByLabel("Equipment name").fill(createdRecordName);
  await create
    .getByRole("button", {
      name: "Create Equipment record",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(new RegExp(`record=${createdRecordId}`));
  await expect(
    page
      .getByRole("dialog", { name: "Record details" })
      .getByRole("heading", { name: createdRecordName }),
  ).toBeVisible();
}

const pageStatus = (page: Page) =>
  page.getByRole("status").filter({ hasText: /^Record created\./ });
/** The page meta line under the title (DA14). */
const metaLine = (page: Page) =>
  page
    .getByRole("navigation", { name: / page$/ })
    .locator("xpath=following-sibling::p[1]");
/** The item 6 status, the first status of the meta line, in the meta's place. */
const metaStatus = (page: Page) => metaLine(page).getByRole("status").first();

for (const presentation of [
  {
    name: "table",
    viewport: { width: 1440, height: 900 },
    layout: "table",
    first: (page: Page) => page.getByRole("table").getByRole("row").nth(1),
  },
  {
    name: "phone rows",
    viewport: { width: 390, height: 844 },
    layout: "table",
    first: (page: Page) =>
      page.getByRole("list", { name: "Records" }).getByRole("listitem").first(),
  },
  {
    name: "grid",
    viewport: { width: 1440, height: 900 },
    layout: "grid",
    first: (page: Page) =>
      page
        .getByRole("list", { name: "Grid records" })
        .getByRole("listitem")
        .first(),
  },
] as const) {
  test(`UF-C6.1: a created record that matches shows first in the ${presentation.name}, tagged New, with the status in the meta line`, async ({
    page,
  }) => {
    await page.setViewportSize(presentation.viewport);
    await installViewsApi(page, {
      disableInitialSearch: true,
      initialLayout: presentation.layout,
    });
    await viewAs(page, "writer");
    const { matchReads } = await installCreatedRecord(page);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const pager = page
      .locator('[data-slot="infinite-list-footer"]')
      .filter({ hasText: "30 records" });
    await expect(pager).toBeVisible();
    const toolbar = page.getByRole("searchbox", { name: "Search Equipment" });
    const toolbarTop = (await toolbar.boundingBox())?.y;

    await createRecord(page);

    // The open sheet hides the page; nothing asks about the match yet.
    expect(matchReads).toEqual([]);
    await page.keyboard.press("Escape");

    const first = presentation.first(page);
    await expect(first).toContainText(createdRecordName);
    await expect(first).toContainText("New");
    await expect(pageStatus(page)).toHaveText("Record created.");
    expect((await toolbar.boundingBox())?.y).toBe(toolbarTop);
    await expect(pager).toBeVisible();
    expect(matchReads).toHaveLength(1);
    // The pinned record opens its sheet like any row.
    await first
      .getByRole("button", { name: new RegExp(createdRecordName) })
      .click();
    await expect(page).toHaveURL(new RegExp(`record=${createdRecordId}`));
  });
}

test("UF-C6.2: a created record that the filters hide is not listed; the status says so and opens it", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await routeQuickFilterCounts(page);
  const { matchReads } = await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await chooseStatusChoice(page, "In service");
  await expect(page).toHaveURL(/[?&]changes=/);

  await createRecord(page);
  await page.keyboard.press("Escape");

  await expect(metaStatus(page)).toHaveText("Created, hidden by filters.", {
    useInnerText: true,
  });
  expect(matchReads).toHaveLength(1);
  expect(matchReads[0]?.filters).not.toEqual([]);
  await expect(
    page.getByRole("table").getByText("New", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Open record", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`record=${createdRecordId}`));
});

test("UF-C6.2: with search text applied, no match read is sent and the status offers Open record", async ({
  page,
}) => {
  await installViewsApi(page);
  await viewAs(page, "writer");
  const { matchReads } = await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.getByRole("searchbox", { name: "Search Equipment" }),
  ).toHaveValue("pump");

  await createRecord(page);
  await page.keyboard.press("Escape");

  await expect(pageStatus(page)).toHaveText("Record created.");
  await expect(
    page.getByRole("button", { name: "Open record", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("table").getByText("New", { exact: true }),
  ).toHaveCount(0);
  expect(matchReads).toEqual([]);
});

test("UF-C6.1 UF-C2.2: a pinned new record shows its value after an in-place change", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await createRecord(page);
  await page.keyboard.press("Escape");
  const first = page.getByRole("table").getByRole("row").nth(1);
  await expect(first).toContainText(createdRecordName);
  await expect(first).toContainText("In service");

  await first.getByRole("button", { name: createdRecordName }).click();
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  await sheet
    .getByRole("combobox", { name: "Status", exact: true })
    .selectOption({ label: "Inspection due" });
  await expect(
    sheet.getByRole("status").filter({ hasText: /^Status changed/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(first).toContainText(createdRecordName);
  await expect(first).toContainText("Inspection due");
  await expect(first).toContainText("New");
});

test("UF-C6.3: a deleted new record leaves the list", async ({ page }) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const pager = page.locator('[data-slot="infinite-list-footer"]');
  await expect(pager).toContainText("30 records");
  await createRecord(page);
  await page.keyboard.press("Escape");
  const table = page.getByRole("table");
  await table
    .getByRole("row")
    .nth(1)
    .getByRole("button", { name: createdRecordName })
    .click();
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  await sheet.getByRole("button", { name: "More record actions" }).click();
  // SI-9.1: the OpenView sheet deletes at once, with Undo in its header.
  await page.getByRole("menuitem", { name: "Delete record" }).click();
  await expect(sheet.locator("header").getByRole("status")).toHaveText(
    "Record deleted.",
  );
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // The server's first row leads again; the deleted record is not listed.
  await expect(table.getByRole("row").nth(1)).toContainText(
    "Centrifugal pump 04",
  );
  await expect(
    table.getByRole("button", { name: createdRecordName, exact: true }),
  ).toHaveCount(0);
  await expect(table.getByText("New", { exact: true })).toHaveCount(0);
  await expect(pager).toBeVisible();
  await expect(pager).not.toContainText("30 records");
});

// Item 6 (CI re-check): a department name far longer than the line, so the
// rule does not rest on a thin margin of any system's fonts.
const longDepartmentName =
  "Field service and preventive maintenance for the northern coastal region";

async function useLongDepartmentName(page: Page) {
  await page.route("**/api/departments**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: departmentId,
            department_name: longDepartmentName,
            created_at: "2026-09-23T00:00:00Z",
            updated_at: "2026-09-23T00:00:00Z",
            deleted_at: null,
            is_deleted: false,
            performed_by: null,
          },
        ],
        pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
      },
    }),
  );
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
] as const) {
  for (const scene of [
    { name: "filters hide it", words: "Created, hidden by filters." },
    { name: "grouped view", words: "Record created." },
    { name: "record matches", words: "Record created." },
  ] as const) {
    test(`UF-C6.1 UF-C6.2: at ${viewport.width}px the ${scene.name} status takes the meta's place; the toolbar stays put`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await installViewsApi(page, {
        disableInitialSearch: true,
        ...(scene.name === "grouped view"
          ? { initialGroupByFieldId: statusFieldId }
          : {}),
      });
      await useLongDepartmentName(page);
      await viewAs(page, "writer");
      await routeQuickFilterCounts(page);
      await installCreatedRecord(page);
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const metaText = metaLine(page).getByText(longDepartmentName, {
        exact: false,
      });
      await expect(metaText).toBeVisible();
      if (scene.name === "filters hide it") {
        await chooseStatusChoice(page, "In service");
        await expect(page).toHaveURL(/[?&]changes=/);
      }
      const filters = filterBar(page).getByRole("button", {
        name: "Filter",
        exact: true,
      });
      const title = page.getByRole("heading", { level: 1 });
      const belowTitle = async () =>
        (await box(filters)).y - (await box(title)).y;
      // Measure at rest: a page status ("Refreshing records…") sits beside
      // the meta text for a moment after a filter.
      await expect(metaLine(page).getByRole("status").last()).toHaveText("", {
        useInnerText: true,
      });
      const before = await belowTitle();

      await createRecord(page);
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("dialog", { name: "Record details" }),
      ).toHaveCount(0);

      // DR-6.1, DR-6.5: the status takes the meta text's place at every
      // width; the meta text leaves the page and the accessibility tree.
      const status = metaStatus(page);
      await expect(status).toHaveText(scene.words, { useInnerText: true });
      await expect(metaText).toBeHidden();
      expect(await metaLine(page).ariaSnapshot()).not.toContain(
        "preventive maintenance",
      );
      const size = await status.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return {
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
          boxHeight: element.getBoundingClientRect().height,
          textHeight: text.getBoundingClientRect().height,
        };
      });
      expect(size.scrollWidth, "status width").toBeLessThanOrEqual(
        size.clientWidth,
      );
      expect(size.scrollHeight, "status height").toBeLessThanOrEqual(
        size.clientHeight,
      );
      expect(size.textHeight, "status text height").toBeLessThanOrEqual(
        size.boxHeight,
      );
      expect(await belowTitle()).toBe(before);
      // Counts sit in the meta line, never in the module tabs.
      if (scene.name !== "grouped view")
        await expect(page.getByLabel("Equipment page")).not.toContainText("30");
      const openRecord = page.getByRole("button", {
        name: "Open record",
        exact: true,
      });
      if (scene.name === "record matches")
        await expect(openRecord).toHaveCount(0);
      else {
        await expect(openRecord).toBeVisible();
        // The line-sized button takes a 44px tap target, 32px from 1280px:
        // measure where a tap on its middle column still lands on it.
        const target = await box(openRecord);
        const hit = await page.evaluate(
          ([x, top, bottom]) => {
            const lands = (y: number) =>
              document.elementFromPoint(x, y)?.closest("button")
                ?.textContent === "Open record";
            let first = top;
            while (lands(first - 1)) first -= 1;
            let last = bottom;
            while (lands(last + 1)) last += 1;
            return last - first + 1;
          },
          [
            target.x + target.width / 2,
            Math.ceil(target.y),
            Math.floor(target.y + target.height) - 1,
          ],
        );
        expect(hit).toBeGreaterThanOrEqual(viewport.width >= 1280 ? 32 : 44);
        expect(target.width).toBeGreaterThanOrEqual(44);
        // Nothing beside the status covers any part of it: a tap on its
        // left, middle or right lands on it (the header actions sit on the
        // title's line).
        const across = await page.evaluate(
          ([left, width, y]) =>
            [0.15, 0.5, 0.85].map(
              (share) =>
                document
                  .elementFromPoint(left + width * share, y)
                  ?.closest("button")?.textContent === "Open record",
            ),
          [target.x, target.width, target.y + target.height / 2],
        );
        expect(across).toEqual([true, true, true]);
      }

      // The next action ends the status, and the meta text returns.
      await page
        .getByRole("searchbox", { name: "Search Equipment" })
        .fill("pump");
      // (The search changes the count, so the meta text may wrap anew.)
      await expect(status).toHaveText("", { useInnerText: true });
      await expect(metaText).toBeVisible();
    });
  }
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  for (const department of ["long", "short"] as const) {
    test(`UF-C6.2 UF-C1.3: at ${viewport.width}px, ${department} department: Unsaved changes yields to the status`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await installViewsApi(page, { disableInitialSearch: true });
      if (department === "long") await useLongDepartmentName(page);
      await routeQuickFilterCounts(page);
      await installCreatedRecord(page);
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      await chooseStatusChoice(page, "In service");
      const badge = metaLine(page).getByText("Unsaved changes", {
        exact: true,
      });
      await expect(badge).toBeVisible();
      const filters = filterBar(page).getByRole("button", {
        name: "Filter",
        exact: true,
      });
      const title = page.getByRole("heading", { level: 1 });
      const belowTitle = async () =>
        (await box(filters)).y - (await box(title)).y;
      // Measure at rest: a page status ("Refreshing records…") sits beside
      // the meta text for a moment after a filter.
      await expect(metaLine(page).getByRole("status").last()).toHaveText("", {
        useInnerText: true,
      });
      const before = await belowTitle();

      await createRecord(page);
      await page.keyboard.press("Escape");

      const status = metaStatus(page);
      await expect(status).toHaveText("Created, hidden by filters.", {
        useInnerText: true,
      });
      // The badge yields with the meta text: not seen, not in the
      // accessibility tree; Save view, the primary, still shows the change.
      await expect(badge).toBeHidden();
      expect(await metaLine(page).ariaSnapshot()).not.toContain(
        "Unsaved changes",
      );
      await expect(
        page.getByRole("button", { name: "Save view", exact: true }),
      ).toBeVisible();
      await expect(
        metaLine(page).getByRole("button", {
          name: "Open record",
          exact: true,
        }),
      ).toBeVisible();
      expect(await belowTitle()).toBe(before);

      // The next action ends the status; the badge returns with the meta.
      await page
        .getByRole("searchbox", { name: "Search Equipment" })
        .fill("pump");
      await expect(status).toHaveText("", { useInnerText: true });
      await expect(badge).toBeVisible();
    });
  }
}

test("UF-C6.1 UF-C6.2: one status region on the meta line announces Refreshing records… and the new-record status", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await routeQuickFilterCounts(page);
  await installCreatedRecord(page);
  // Holds the list read of the quick chip, so "Refreshing records…" stays.
  let release = () => {};
  let hold = false;
  await page.route("**/api/records/query", async (route: Route) => {
    const { definition } = route.request().postDataJSON() as {
      definition: QueryDefinition;
    };
    const quickChipRead = definition.filters.some(
      (filter) => filter.value === inServiceChoiceId,
    );
    if (!hold || !quickChipRead) return route.fallback();
    hold = false;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const regions = metaLine(page).getByRole("status");
  await expect(regions).toHaveCount(1);

  hold = true;
  const statusDialog = await openFilterChip(page, "Status");
  await statusDialog.getByRole("checkbox", { name: /^In service/ }).check();
  await page.keyboard.press("Escape");
  await expect(regions).toHaveText("Refreshing records…");
  // Mark this element: the next status must come from the same node.
  await regions.evaluate((element) =>
    element.setAttribute("data-test-region", "page"),
  );
  release();
  await expect(regions).toHaveText("");

  await createRecord(page);
  await page.keyboard.press("Escape");

  await expect(regions).toHaveCount(1);
  await expect(regions).toHaveText("Created, hidden by filters.", {
    useInnerText: true,
  });
  await expect(regions).toHaveAttribute("data-test-region", "page");
});

test("UF-C9.2: Layout settings name sort and group in plain words, with the default order stated", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);

  const dialog = await openLayoutSettings(page);

  await expect(
    dialog.getByRole("heading", { name: "Sort and group", exact: true }),
  ).toBeVisible();
  // One priority hint, under "Sort order"; none under the heading.
  await expect(
    dialog.getByText("Use up to three rules. The first one counts most.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByText("The first sort rule counts most.", { exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByText("With no rule, the oldest records come first.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Choose a group to see its records.", { exact: true }),
  ).toBeVisible();
  const words = (await dialog.innerText()).toLowerCase();
  for (const word of [
    "query",
    "source order",
    "server",
    "paged",
    "highest priority",
  ])
    expect(words, `"${word}" in Layout settings`).not.toContain(word);
});

test("UF-C9.2: the grouped list says once, in plain words, to choose a group", async ({
  page,
}) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    initialGroupByFieldId: statusFieldId,
  });
  await viewAs(page, "writer");
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);

  await expect(
    page.getByText("Choose a group to see its records.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Counts include all matching records/),
  ).toHaveCount(0);
  await expect(page.getByText(/page of records is loaded/)).toHaveCount(0);
  await expect(
    page.getByText("Select a group to load its records."),
  ).toHaveCount(0);
});

test("UF-C9.3: a saved view that holds empty keeps its operator, reads it apart on text, and sends empty", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: nameFieldId,
      expected_type: "text",
      operator: "empty",
      value: null,
    },
    {
      field_id: numberFieldId,
      expected_type: "number",
      operator: "not_empty",
      value: null,
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);

  const bar = filterBar(page);
  await expect(
    bar.getByRole("button", { name: "Equipment name: is empty (exact)" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Measurement: is not empty" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Measurement: is not empty (exact)" }),
  ).toHaveCount(0);
  const nameFilter = await openFilterChip(page, "Equipment name");
  const nameCondition = nameFilter.getByRole("combobox", {
    name: "Condition",
  });
  await expect(nameCondition).toHaveValue("empty");
  await expect(nameCondition.locator("option:checked")).toHaveText(
    "is empty (exact)",
  );
  await page.keyboard.press("Escape");
  const numberFilter = await openFilterChip(page, "Measurement");
  const numberCondition = numberFilter.getByRole("combobox", {
    name: "Condition",
  });
  await expect(numberCondition).toHaveValue("not_empty");
  await expect(numberCondition.locator("option:checked")).toHaveText(
    "is not empty",
  );
  // The same records as before: the read still sends the stored operators.
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === nameFieldId && filter.operator === "empty",
        ),
      ),
    )
    .toBe(true);
  expect(
    api.recordQueryRequests.some(({ definition }) =>
      definition.filters.some((filter) => filter.operator === "blank"),
    ),
  ).toBe(false);
});

test("UF-C6.1: opening the pinned record from the list clears the status and keeps its first place and tag", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await createRecord(page);
  await page.keyboard.press("Escape");
  await expect(pageStatus(page)).toHaveText("Record created.");
  const first = page.getByRole("table").getByRole("row").nth(1);

  await first.getByRole("button", { name: createdRecordName }).click();
  await openedSheet(page.getByRole("dialog", { name: "Record details" }));
  await page.keyboard.press("Escape");

  // The meta line's status settles empty, not on a passing refresh.
  await expect(metaStatus(page)).toHaveText("");
  await expect(first).toContainText(createdRecordName);
  await expect(first).toContainText("New");
});

test("UF-C6.1: on a phone the New tag sits on the title line, after the title", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await createRecord(page);
  await page.keyboard.press("Escape");
  const first = page
    .getByRole("list", { name: "Records" })
    .getByRole("listitem")
    .first();
  // Measure once the match read has pinned the row.
  await expect(first.getByText("New", { exact: true })).toBeVisible();
  const title = await box(first.getByText(createdRecordName, { exact: true }));
  const tag = await box(first.getByText("New", { exact: true }));

  expect(tag.x).toBeGreaterThanOrEqual(title.x + title.width);
  expect(
    Math.abs(tag.y + tag.height / 2 - (title.y + title.height / 2)),
  ).toBeLessThanOrEqual(4);
});

test("UF-C6.2: a failed match check adds no row and keeps Record created. with Open record", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  const { matchReads } = await installCreatedRecord(page, { failMatch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await createRecord(page);
  await page.keyboard.press("Escape");

  await expect(pageStatus(page)).toHaveText("Record created.");
  expect(matchReads).toHaveLength(1);
  await expect(
    page.getByRole("table").getByText("New", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Open record", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`record=${createdRecordId}`));
});

test("UF-C6.3: a sort change ends the New tag and the status; the record shows only at its sorted place", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await viewAs(page, "writer");
  await installCreatedRecord(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const pager = page
    .locator('[data-slot="infinite-list-footer"]')
    .filter({ hasText: "30 records" });
  await expect(pager).toBeVisible();
  await createRecord(page);
  await page.keyboard.press("Escape");
  const table = page.getByRole("table");
  await expect(table.getByText("New", { exact: true })).toHaveCount(1);

  await page
    .getByRole("combobox", { name: "Sort" })
    .selectOption(`${nameFieldId}:desc`);

  await expect(table.getByText("New", { exact: true })).toHaveCount(0);
  await expect(pageStatus(page)).toHaveCount(0);
  // The server's order puts it last; the list holds it once.
  await expect(table.getByRole("row")).toHaveCount(31);
  await expect(
    table
      .getByRole("row")
      .last()
      .getByRole("button", { name: createdRecordName, exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("button", { name: createdRecordName, exact: true }),
  ).toHaveCount(1);
  await expect(pager).toBeVisible();
});

// Item 12: a long record name, so a narrow title column would wrap far.
const longRecordName =
  "UX audit test contact with a long name that wraps in a narrow header";
const recordHeaderActions = [
  "Previous record",
  "Next record",
  "Edit record",
  "More record actions",
  "Close",
] as const;

/** Opens the long-named record from the list, so Previous and Next show. */
async function openLongRecord(page: Page) {
  await installViewsApi(page, {
    disableInitialSearch: true,
    recordName: longRecordName,
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page.getByRole("button", { name: longRecordName }).click();
  // Measure the header only once the sheet has stopped sliding in.
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  const title = sheet.getByRole("heading", { level: 2, name: longRecordName });
  await expect(title).toBeVisible();
  for (const name of recordHeaderActions)
    await expect(
      sheet.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  return { sheet, title };
}

const box = async (locator: Locator) => {
  const value = await locator.boundingBox();
  if (!value) throw new Error("The element is not laid out.");
  return value;
};

test("UF-C12.1: on a phone the record header puts its actions in one row above a full-width title of two lines at most", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { sheet, title } = await openLongRecord(page);
  const sheetBox = await box(sheet);
  const titleBox = await box(title);
  const actionBoxes = await Promise.all(
    recordHeaderActions.map((name) =>
      box(sheet.getByRole("button", { name, exact: true })),
    ),
  );

  // One action row, above the title.
  const rowTop = actionBoxes[0]?.y ?? 0;
  for (const action of actionBoxes) {
    expect(Math.abs(action.y - rowTop)).toBeLessThanOrEqual(1);
    expect(action.y + action.height).toBeLessThanOrEqual(titleBox.y);
    expect(action.width).toBeGreaterThanOrEqual(44);
    expect(action.height).toBeGreaterThanOrEqual(44);
  }
  // The title takes the sheet width, less the header padding, in 2 lines.
  expect(titleBox.width).toBeGreaterThanOrEqual(sheetBox.width - 40);
  const lines = await title.evaluate((element) =>
    Math.round(
      element.getBoundingClientRect().height /
        Number.parseFloat(getComputedStyle(element).lineHeight),
    ),
  );
  expect(lines).toBeLessThanOrEqual(2);
  // Screen readers still meet the title first; nothing scrolls sideways.
  const titleFirst = await title.evaluate(
    (element, close) =>
      Boolean(
        close &&
        element.compareDocumentPosition(close) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    await sheet
      .getByRole("button", { name: "Close", exact: true })
      .elementHandle(),
  );
  expect(titleFirst).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await sheet.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
});

test("UF-C12.2: from 1440 px the record header keeps the title and its actions on one row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { sheet, title } = await openLongRecord(page);
  const titleBox = await box(title);
  for (const name of recordHeaderActions) {
    const action = await box(sheet.getByRole("button", { name, exact: true }));
    expect(action.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
    expect(action.y).toBeLessThan(titleBox.y + titleBox.height);
  }
});

test("UF-C6.1: New record checks required values, opens the created record, then lists it once, first, tagged New", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  const commands = await installRecordCommands(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page.getByRole("button", { name: "New record" }).click();
  const create = page.getByRole("dialog", { name: "New record" });
  await create
    .getByRole("button", {
      name: "Create Equipment record",
      exact: true,
    })
    .click();
  await expect(create.getByText("Enter a value.")).toBeVisible();
  expect(commands.calls.some((call) => call.method === "POST")).toBe(false);

  await create.getByLabel("Equipment name").fill("Booster pump 09");
  await create
    .getByRole("button", {
      name: "Create Equipment record",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(new RegExp(`record=${recordTwoId}`));
  const created = commands.calls.find((call) => call.method === "POST");
  expect(created?.body).toMatchObject({
    module_id: moduleId,
    data: { [nameFieldId]: "Booster pump 09" },
  });
  // The created record is already on this page: it shows once, first.
  await page.keyboard.press("Escape");
  const firstRow = page.getByRole("table").getByRole("row").nth(1);
  await expect(firstRow).toContainText("Cooling panel 02");
  await expect(firstRow).toContainText("New");
  await expect(
    page.getByRole("button", { name: "Cooling panel 02", exact: true }),
  ).toHaveCount(1);
});

test("a Comms example record link shows a notice and returns to live Views", async ({
  page,
}) => {
  await installViewsApi(page, { initialDefault: true });
  await page.goto("/openview?record=sample-sr-1004");

  const notice = page
    .getByRole("status")
    .filter({ hasText: "This example record is not in OpenView" });
  await expect(notice).toBeVisible();
  const views = notice.getByRole("link", { name: "Views", exact: true });
  await expect(views).toHaveAttribute("href", "/openview?section=views");
  await views.click();

  // Live Views then selects its module; assert the settled URL, not the moment
  // before that selection is written.
  await expect(page).toHaveURL(
    new RegExp(`/openview\\?section=views&module=${moduleId}$`),
  );
  await expect(page.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    viewId,
  );
  await expect(
    page.getByText("This example record is not in OpenView", { exact: true }),
  ).toHaveCount(0);
});

for (const current of [
  {
    section: "Views",
    url: `/openview?section=views&module=${moduleId}&view=${viewId}`,
    detail: "Private database routing detail",
  },
]) {
  test(`${current.section} request failures use safe destructive feedback without server detail and keep Retry visible`, async ({
    page,
  }) => {
    await installViewsApi(page);
    await page.route("**/api/views/data-sources?*", (route) =>
      route.fulfill({ status: 503, json: { detail: current.detail } }),
    );
    await page.goto(current.url);
    const failure = page
      .getByRole("alert")
      .filter({ hasText: "temporarily unavailable" });
    await expect(failure).toBeVisible();
    await expect(failure).toHaveAttribute("data-variant", "destructive");
    await expect(
      failure.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(current.detail)).toHaveCount(0);
  });
}

for (const layout of ["table"] as const) {
  for (const mode of ["light", "dark"] as const) {
    test(`${layout} Saved view controls fit mobile Larger Spacious in ${mode}`, async ({
      page,
    }) => {
      await installViewsApi(page, {
        initialLayout: layout,
        initialGroupByFieldId: statusFieldId,
      });
      await page.route(`**/api/users/${userId}/preferences`, (route) =>
        route.fulfill({
          json: {
            user_id: userId,
            theme: mode,
            appearance: { motion: "system", keyboard_shortcuts: true },
          },
        }),
      );
      await page.addInitScript(() => {
        localStorage.setItem("slateops-text-size", "125");
        localStorage.setItem("slateops-density", "spacious");
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const saved = page.getByRole("combobox", {
        name: "Saved view",
        exact: true,
      });
      const more = page.getByRole("button", {
        name: "More view actions",
        exact: true,
      });
      await expect(saved).toHaveValue(viewId);
      await expect(saved).toBeEnabled();
      await expect(more).toBeEnabled();
      for (const control of [
        saved,
        more,
        page.locator('label[for="openview-saved-view"]'),
      ]) {
        const box = await control.boundingBox();
        if (!box) throw new Error("Saved view control geometry unavailable");
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
      await more.click();
      await page.getByRole("menuitem", { name: /^Archived views/ }).click();
      await expect(
        page.getByRole("dialog", { name: "Archived views", exact: true }),
      ).toBeVisible();
    });
  }
}

// S16: synthetic attachments are independent of the production serializer.
const s16Csv =
  "Status,Equipment name,Serial number\r\n" +
  Array.from(
    { length: 13 },
    (_, index) => `In service,Export equipment ${index + 1},S${index + 1}\r\n`,
  ).join("");
const s16Workbook = Buffer.from(
  "UEsDBBQAAAAIADt8SV0cdPw42AAAAPYBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2RvU4DMQzHX+WUtWpcGDqgXhfKCgy8gJvz9aLLl2K3XN++uVAYUIGFyUr+Hz9L3rydE3EzeRe4VYNIegBgM5BH1jFRKEofs0cpz3yAhGbEA8H9arUGE4NQkKXMHWq72VGPRyfN01S+2cbQqkyOVfP4YZxZrcKUnDUoRYdT6L5RlleCLsnq4cEmXhSDgpuEWfkZcM29nChn21Hzilme0RcXTA7eYx73MY7695IbW8a+t4a6aI6+RDSnTNjxQCTe6Tq1RxsWf/OrmaGOu39e5Kv/cw+o595eAFBLAwQUAAAACAA7fEld/luGcooAAADwAAAACwAAAF9yZWxzLy5yZWxzjc8xDsIwDAXQq1Q+QF0YGFDaiaUr4gImddqqTRw5QZTbk7EgBkbrf70vmyuvlGcJaZpjqja/htTClHM8IyY7sadUS+RQEifqKZdTR4xkFxoZj01zQt0b0Jm9WfVDC9oPB6hur8j/2OLcbPki9uE55B8TX40ik46cW9hWfIoud5GlLihgZ/Djwe4NUEsDBBQAAAAIADt8SV2vROrqkwAAAOUAAAAPAAAAeGwvd29ya2Jvb2sueG1sjY8xDsIwDEWvEvkAuGVgqNpOLKzcICQuidrEkR0Ex6dq6c5k///l9+X+zTI/mGfzSUvWAUKtpUNUFyhZPXGhvCYTS7J1lfJELULWayCqacFz01ww2ZhhJ3TyD4OnKTq6snslynWHCC22Rs4aYlEY+61Bf9Nkm2iAOzkWr2A28+YHaMFIF9dFbr4FHHs87vB4bfwCUEsDBBQAAAAIADt8SV22VKrPjgAAAPEAAAAaAAAAeGwvX3JlbHMvd29ya2Jvb2sueG1sLnJlbHONzz0OwjAMBeCrVDlA3TIwoCYTS1fEBaLUbaI2P7KNgNsTMaAiMTBZfpa+Jw8X3KyEnNiHws0jbom18iLlBMDOY7Tc5oKpXuZM0UpdaYFi3WoXhEPXHYH2hjLD3mzGSSsap14112fBf+w8z8HhObtbxCQ/KuCeaWWPKBW1tKBo9YkY3qNvq6rADPD1oXkBUEsDBBQAAAAIADt8SV2d9fu6iQAAALYAAAAYAAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sTY5NCgIxDIWvUnoAM+PChbQFQU/gCUqNttg/08h4fDOzEBcv5H0hj2eWRs8REVl9Sq7D6sjcjwAjRCx+7FrHKpd7o+JZLD1gdEJ/255Khv00HaD4VLUzGzt79s5QWxRZPQsN63KatWKrU82p4pVJeBrOsLu83qkXrGyAnYEVQhBJgMy/RPhVdV9QSwECFAMUAAAACAA7fEldHHT8ONgAAAD2AQAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIADt8SV3+W4ZyigAAAPAAAAALAAAAAAAAAAAAAACAAQkBAABfcmVscy8ucmVsc1BLAQIUAxQAAAAIADt8SV2vROrqkwAAAOUAAAAPAAAAAAAAAAAAAACAAbwBAAB4bC93b3JrYm9vay54bWxQSwECFAMUAAAACAA7fEldtlSqz44AAADxAAAAGgAAAAAAAAAAAAAAgAF8AgAAeGwvX3JlbHMvd29ya2Jvb2sueG1sLnJlbHNQSwECFAMUAAAACAA7fEldnfX7uokAAAC2AAAAGAAAAAAAAAAAAAAAgAFCAwAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sUEsFBgAAAAAFAAUARQEAAAEEAAAAAA==",
  "base64",
);
const s16AttachmentHeaders = {
  "Content-Disposition":
    'attachment; filename="Equipment-register-2026-09-20.csv"',
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
type S16Reply = {
  status?: number;
  body?: string | Buffer;
  contentType?: string;
  headers?: Record<string, string>;
  json?: unknown;
};
async function installS16Export(
  page: Page,
  role: "member" | "guest" = "member",
  serialFieldName?: string,
) {
  const views = await installViewsApi(page, {
    cardFieldsNotInColumns: true,
    serialFieldName,
    initialPresentation: {
      column_field_ids: [nameFieldId, statusFieldId, serialFieldId],
      pinned_field_ids: [statusFieldId],
    },
  });
  let actor = userId;
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: actor,
        organization_id: defaultOrganization.org_id,
        setup_required: false,
        default_organization_blocked: null,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: actor,
        role,
        access: [
          { department_id: departmentId, module_id: moduleId, level: "read" },
        ],
      }),
    }),
  );
  const requests: unknown[] = [];
  const downloads: string[] = [];
  const writes: string[] = [];
  page.on("download", (download) =>
    downloads.push(download.suggestedFilename()),
  );
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/views") && request.method() !== "GET")
      writes.push(`${request.method()} ${path}`);
  });
  let reply: S16Reply = {};
  let hold: {
    started: () => void;
    wait: Promise<void>;
    finished: () => void;
  } | null = null;
  await page.route("**/api/records/export", async (route) => {
    requests.push(route.request().postDataJSON());
    const captured = reply;
    const barrier = hold;
    hold = null;
    barrier?.started();
    if (barrier) await barrier.wait;
    try {
      await route.fulfill(
        captured.json !== undefined
          ? {
              status: captured.status ?? 503,
              json: captured.json,
            }
          : {
              status: captured.status ?? 200,
              body: captured.body ?? s16Csv,
              contentType: captured.contentType ?? "text/csv; charset=utf-8",
              headers: captured.headers ?? s16AttachmentHeaders,
            },
      );
    } catch (error) {
      // A cancelled browser request may have already detached its route.
      if (!barrier) throw error;
    } finally {
      barrier?.finished();
    }
  });
  return {
    views,
    requests,
    downloads,
    writes,
    reply: (value: S16Reply) => {
      reply = value;
    },
    account: (value: string) => {
      actor = value;
    },
    hold: () => {
      let started = () => {},
        release = () => {},
        finished = () => {};
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const done = new Promise<void>((resolve) => {
        finished = resolve;
      });
      hold = { started, wait, finished };
      return { began, release, done };
    },
  };
}
async function openS16Export(page: Page) {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export records" });
  await expect(dialog).toBeVisible();
  return dialog;
}
async function s16DownloadedBytes(page: Page, action: () => Promise<void>) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    action(),
  ]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return {
    filename: download.suggestedFilename(),
    bytes: Buffer.concat(chunks),
  };
}

test.describe("export journeys", () => {
  for (const role of ["member", "guest"] as const) {
    test(`UF-C1.1: ${role} exports current query and pinned columns without saving`, async ({
      page,
    }) => {
      const api = await installS16Export(page, role);
      api.views.saved().definition.filters = [
        {
          field_id: statusFieldId,
          expected_type: "select",
          operator: "eq",
          value: inServiceChoiceId,
        },
      ];
      api.views.saved().definition.sort = [
        { field_id: nameFieldId, expected_type: "text", direction: "desc" },
      ];
      const chosenCsv =
        "Status,Serial number\r\n" +
        Array.from(
          { length: 13 },
          (_, index) => `In service,S${index + 1}\r\n`,
        ).join("");
      api.reply({ body: chosenCsv });
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const search = page.getByRole("searchbox", { name: "Search Equipment" });
      await search.fill("valve");
      await expect(page).toHaveURL(/[?&]changes=/);
      const address = page.url();
      await expect(
        page.getByRole("button", { name: "Save view", exact: true }),
      ).toHaveCount(0);
      const dialog = await openS16Export(page);
      await expect(
        dialog
          .getByRole("list", { name: "Export columns" })
          .getByRole("checkbox"),
      ).toHaveCount(3);
      await expect(
        dialog.getByRole("button", { name: "Move Status up" }),
      ).toBeDisabled();
      await dialog
        .getByRole("button", { name: "Move Serial number up" })
        .click();
      await dialog
        .getByRole("checkbox", { name: "Equipment name", exact: true })
        .click();
      const file = await s16DownloadedBytes(page, () =>
        dialog
          .getByRole("button", { name: "Download records", exact: true })
          .click(),
      );
      expect(file.filename).toBe("Equipment-register-2026-09-20.csv");
      expect(file.bytes.toString("utf8")).toBe(chosenCsv);
      expect(api.requests).toEqual([
        {
          module_id: moduleId,
          view_id: viewId,
          format: "csv",
          include_record_id: false,
          definition: {
            version: 1,
            logic: "and",
            columns: [
              { field_id: statusFieldId, expected_type: "select" },
              { field_id: serialFieldId, expected_type: "text" },
            ],
            filters: [
              {
                field_id: statusFieldId,
                expected_type: "select",
                operator: "eq",
                value: inServiceChoiceId,
              },
            ],
            sort: [
              {
                field_id: nameFieldId,
                expected_type: "text",
                direction: "desc",
              },
            ],
            deleted: "exclude",
            search: "valve",
            search_fields: [{ field_id: nameFieldId, expected_type: "text" }],
          },
        },
      ]);
      await expect(dialog).toHaveCount(0);
      await expect(search).toHaveValue("valve");
      await expect(page).toHaveURL(address);
      await expect(
        page.getByText("Unsaved changes", { exact: true }),
      ).toHaveCount(0);
      expect(api.writes).toEqual([]);
    });
  }

  test("Excel choices stay local across format changes and preserve workbook bytes", async ({
    page,
  }) => {
    const api = await installS16Export(page);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const dialog = await openS16Export(page);
    await expect(dialog.getByLabel("Title", { exact: true })).toHaveCount(0);
    await dialog.getByLabel("Format", { exact: true }).selectOption("xlsx");
    await expect(
      dialog.getByRole("checkbox", { name: "Include details", exact: true }),
    ).toBeChecked();
    await expect(dialog.getByLabel("Accent")).toHaveValue("theme");
    await expect(
      dialog.getByRole("checkbox", { name: "Banded rows", exact: true }),
    ).not.toBeChecked();
    await expect(
      dialog.getByRole("checkbox", { name: "Numeric totals", exact: true }),
    ).not.toBeChecked();
    await dialog
      .getByLabel("Title", { exact: true })
      .fill("Maintenance register");
    await expect(dialog.getByLabel("Title", { exact: true })).toHaveAttribute(
      "maxlength",
      "120",
    );
    await dialog
      .getByRole("checkbox", { name: "Include details", exact: true })
      .uncheck();
    await dialog.getByLabel("Accent").selectOption("gray");
    await dialog
      .getByRole("checkbox", { name: "Banded rows", exact: true })
      .check();
    await dialog
      .getByRole("checkbox", { name: "Numeric totals", exact: true })
      .check();
    await dialog
      .getByRole("checkbox", { name: "Include Record ID", exact: true })
      .check();
    await dialog.getByLabel("Format", { exact: true }).selectOption("csv");
    await expect(dialog.getByLabel("Title", { exact: true })).toHaveCount(0);
    await dialog.getByLabel("Format", { exact: true }).selectOption("xlsx");
    await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue(
      "Maintenance register",
    );
    api.reply({
      body: s16Workbook,
      contentType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: {
        ...s16AttachmentHeaders,
        "Content-Disposition": 'attachment; filename="Equipment.xlsx"',
      },
    });
    const file = await s16DownloadedBytes(page, () =>
      dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click(),
    );
    expect(file.bytes).toEqual(s16Workbook);
    expect(file.filename).toBe("Equipment.xlsx");
    expect(api.requests[0]).toMatchObject({
      format: "xlsx",
      title: "Maintenance register",
      include_details: false,
      include_record_id: true,
      accent: "gray",
      banded: true,
      totals: true,
    });
  });

  test("empty columns require an explicit Record ID and never restore removed fields", async ({
    page,
  }) => {
    const api = await installS16Export(page);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const dialog = await openS16Export(page);
    for (const name of ["Status", "Equipment name", "Serial number"])
      await dialog.getByRole("checkbox", { name, exact: true }).uncheck();
    await expect(
      dialog.getByRole("button", { name: "Download records", exact: true }),
    ).toBeDisabled();
    await expect(
      dialog.getByText("Choose at least one column or include Record ID."),
    ).toBeVisible();
    expect(api.requests).toEqual([]);
    await dialog
      .getByRole("checkbox", { name: "Include Record ID", exact: true })
      .check();
    api.reply({ body: `Record ID\r\n${recordOneId}\r\n` });
    const file = await s16DownloadedBytes(page, () =>
      dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click(),
    );
    expect(file.bytes.toString("utf8")).toBe(`Record ID\r\n${recordOneId}\r\n`);
    expect(api.requests[0]).toMatchObject({
      include_record_id: true,
      definition: { columns: [] },
    });
  });

  // Every other invalid reply is owned by
  // isolated/openview/records-export-api.spec.ts.
  test("a wrong MIME reply is never an attachment and Retry keeps options", async ({
    page,
  }) => {
    const api = await installS16Export(page);
    api.reply({ contentType: "text/html" });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const dialog = await openS16Export(page);
    await dialog
      .getByRole("checkbox", { name: "Serial number", exact: true })
      .uncheck();
    await dialog
      .getByRole("button", { name: "Download records", exact: true })
      .click();
    await expect(dialog.getByRole("alert")).toContainText(
      "could not be downloaded",
    );
    expect(api.downloads).toEqual([]);
    await expect(
      dialog.getByRole("checkbox", { name: "Serial number", exact: true }),
    ).not.toBeChecked();
    api.reply({});
    await s16DownloadedBytes(page, () =>
      dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click(),
    );
    expect(api.requests).toHaveLength(2);
  });
  for (const failure of [
    { status: 404, code: "not_found", expected: "no longer available" },
    {
      status: 503,
      code: "private_failure",
      expected: "could not be downloaded",
    },
    { status: 422, code: "export_limit_exceeded", expected: "10,000 rows" },
    {
      status: 422,
      code: "export_no_columns",
      expected: "Choose at least one column",
    },
  ]) {
    test(`safe ${failure.code} failure retains query and allows recovery`, async ({
      page,
    }) => {
      const api = await installS16Export(page);
      api.reply({
        status: failure.status,
        json: {
          detail: { code: failure.code, message: "PRIVATE_EXPORT_SENTINEL" },
        },
      });
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const address = page.url();
      const dialog = await openS16Export(page);
      await dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toContainText(failure.expected);
      await expect(page.getByText("PRIVATE_EXPORT_SENTINEL")).toHaveCount(0);
      expect(api.downloads).toEqual([]);
      expect(page.url()).toBe(address);
      api.reply({});
      await s16DownloadedBytes(page, () =>
        dialog
          .getByRole("button", { name: "Download records", exact: true })
          .click(),
      );
      expect(api.writes).toEqual([]);
    });
  }

  test("a denied export hides all retained read data and never exposes private details", async ({
    page,
  }) => {
    const api = await installS16Export(page);
    api.reply({
      status: 403,
      json: {
        detail: { code: "forbidden", message: "PRIVATE_EXPORT_SENTINEL" },
      },
    });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const dialog = await openS16Export(page);
    await dialog
      .getByRole("button", { name: "Download records", exact: true })
      .click();
    await expect(
      page.getByText("Equipment register", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("PRIVATE_EXPORT_SENTINEL")).toHaveCount(0);
    expect(api.downloads).toEqual([]);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    api.reply({});
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: "Export",
        exact: true,
        includeHidden: true,
      }),
    ).toBeEnabled();
    // Recovery requires a new explicit export action; the refused dialog stays closed.
    await expect(dialog).toHaveCount(0);
    const fresh = await openS16Export(page);
    await s16DownloadedBytes(page, () =>
      fresh
        .getByRole("button", { name: "Download records", exact: true })
        .click(),
    );
    expect(api.requests).toHaveLength(2);
  });

  for (const end of ["cancel", "account", "refusal", "navigation"] as const) {
    test(`one submit and late ${end} completion cannot download or announce success`, async ({
      page,
    }) => {
      const api = await installS16Export(page);
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const button = page.getByRole("button", { name: "Export", exact: true });
      const dialog = await openS16Export(page);
      const held = api.hold();
      await dialog
        .getByRole("button", { name: "Download records", exact: true })
        .dblclick();
      await held.began;
      await expect(
        dialog.getByRole("button", { name: "Downloading…" }),
      ).toBeDisabled();
      expect(api.requests).toHaveLength(1);
      if (end === "cancel") {
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(button).toBeFocused();
      } else if (end === "account") {
        api.account(otherAccountId);
        await page.evaluate(() =>
          window.dispatchEvent(new FocusEvent("focus")),
        );
        await expect(dialog).toHaveCount(0);
      } else if (end === "refusal") {
        api.views.denyRecordQueries();
        await api.views.triggerInvalidation("records");
        await expect(
          page.getByText("Equipment register", { exact: true }),
        ).toHaveCount(0);
      } else {
        await page.goto(`/openview?section=views&module=${moduleId}`);
        await expect(dialog).toHaveCount(0);
      }
      held.release();
      await held.done;
      expect(api.downloads).toEqual([]);
      await expect(
        page.getByText("Export downloaded.", { exact: true }),
      ).toHaveCount(0);
    });
  }

  test("a refused record read hides the register when the count answers first", async ({
    page,
  }) => {
    const api = await installS16Export(page);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    await expect(
      page.getByRole("combobox", { name: "Saved view" }),
    ).toHaveValue(viewId);
    const register = page.getByText("Equipment register", { exact: true });
    await expect(register).toHaveCount(1);
    // N6: choice counts read while the choice filter menu is open under `and`.
    await openFilterChip(page, "Status");
    api.views.denyRecordQueries();
    const counted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/records/aggregate-query",
    );
    await page.route("**/api/records/query", async (route) => {
      await counted;
      await route.fallback();
    });
    await api.views.triggerInvalidation("records");
    await expect(register).toHaveCount(0);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`${theme} keyboard, mobile and pending/error controls remain usable`, async ({
      page,
    }) => {
      const longLabel =
        "Serial number and maintenance reference for equipment with a deliberately long column label";
      const api = await installS16Export(page, "member", longLabel);
      await page.route(/\/api\/users\/[^/]+\/preferences$/, (route) =>
        route.fulfill({
          json: {
            user_id: userId,
            theme,
            appearance: { motion: "reduce", keyboard_shortcuts: true },
          },
        }),
      );
      await page.goto(
        `/openview?section=views&module=${moduleId}&view=${viewId}`,
      );
      const opener = page.getByRole("button", { name: "Export", exact: true });
      // The header shows Export at once, disabled until the view is ready;
      // a disabled button cannot take focus.
      await expect(opener).toBeEnabled();
      await opener.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Export records" });
      await expect(dialog).toBeVisible();
      await hideDevOverlay(page);
      await expect(
        dialog.getByText("Exports up to 10,000 rows. Your export is recorded."),
      ).toBeVisible();
      await dialog
        .getByRole("button", { name: "Move Equipment name up" })
        .focus();
      await page.keyboard.press("Enter");
      await dialog.getByLabel("Format", { exact: true }).selectOption("xlsx");
      const bounds = async () => {
        const box = await dialog.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(
          page.viewportSize()!.width,
        );
        const cancel = dialog.getByRole("button", {
          name: "Cancel",
          exact: true,
        });
        await cancel.scrollIntoViewIfNeeded();
        const control = await cancel.boundingBox();
        // Slim controls are 32px from 1280px; phones keep the 44px floor.
        expect(control!.height).toBeGreaterThanOrEqual(
          page.viewportSize()!.width >= 1280 ? 32 : 44,
        );
        expect(control!.y + control!.height).toBeLessThanOrEqual(
          page.viewportSize()!.height,
        );
      };
      const checkLayout = async (showLongLabel: boolean) => {
        const originalViewport = page.viewportSize();
        const originalScrollY = await page.evaluate(() => window.scrollY);
        await page.evaluate(() => window.scrollTo(0, 0));
        for (const viewport of [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ]) {
          await page.setViewportSize(viewport);
          await bounds();
          if (showLongLabel) {
            await dialog.evaluate((node) => {
              node.scrollTop = 0;
            });
            await expect(
              dialog.getByRole("checkbox", { name: longLabel, exact: true }),
            ).toBeVisible();
          }
        }
        if (originalViewport) await page.setViewportSize(originalViewport);
        await page.evaluate((y) => window.scrollTo(0, y), originalScrollY);
      };
      await checkLayout(true);
      api.reply({ status: 503, json: { detail: "PRIVATE_EXPORT_SENTINEL" } });
      await dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await checkLayout(false);
      const held = api.hold();
      await dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click();
      await held.began;
      await checkLayout(false);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      held.release();
      await held.done;
      await expect(opener).toBeFocused();
      expect(api.downloads).toEqual([]);
    });
  }

  test("CSV after Excel omits every Excel-only option", async ({ page }) => {
    const api = await installS16Export(page);
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const dialog = await openS16Export(page);
    await dialog.getByLabel("Format", { exact: true }).selectOption("xlsx");
    await dialog.getByLabel("Title", { exact: true }).fill("Local title");
    await dialog
      .getByRole("checkbox", { name: "Banded rows", exact: true })
      .check();
    await dialog.getByLabel("Format", { exact: true }).selectOption("csv");
    await s16DownloadedBytes(page, () =>
      dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click(),
    );
    const request = api.requests[0] as Record<string, unknown>;
    expect(request.format).toBe("csv");
    for (const key of [
      "title",
      "include_details",
      "accent",
      "banded",
      "totals",
    ])
      expect(request).not.toHaveProperty(key);
  });

  test("UF-C3.1: an incomplete filter keeps Export enabled and out of the request", async ({
    page,
  }) => {
    const api = await installS16Export(page);
    api.views.saved().definition.filters = [
      {
        field_id: nameFieldId,
        expected_type: "text",
        operator: "eq",
        value: "",
      },
    ];
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const dialog = await openS16Export(page);
    await s16DownloadedBytes(page, () =>
      dialog
        .getByRole("button", { name: "Download records", exact: true })
        .click(),
    );
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({
      view_id: viewId,
      definition: { filters: [] },
    });
  });
});

// N5 & N14: the Records / Reports / Sheets / Automations tabs stay at the left
// edge under the title across every tab and while loading, carry no counts,
// and read only the open tab's count (at 1440, 1024, and 390).
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
] as const) {
  test(`module page tabs stay in one spot across tabs and skeleton with no counts at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const fieldsGate = gate();
    const otherTabReads: string[] = [];
    await installViewsApi(page, {
      disableInitialSearch: true,
      recordTotal: 300,
    });
    // Hold the module fields read once on load so the loading skeleton shows.
    let heldFieldsOnce = false;
    await page.route(
      `**/api/views/data-sources/${moduleId}/fields*`,
      async (route) => {
        if (!heldFieldsOnce) {
          heldFieldsOnce = true;
          fieldsGate.signalStarted();
          await fieldsGate.wait;
        }
        return route.fallback();
      },
    );
    await page.route(`**/api/modules/${moduleId}/guards*`, (route) => {
      otherTabReads.push("guards");
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
    });
    await page.route("**/api/fields/relationships*", (route) => {
      otherTabReads.push("relationships");
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
    });
    await page.route(`**/api/modules/${moduleId}/automations*`, (route) => {
      otherTabReads.push("automations");
      return route.fulfill({
        json: pageOf(
          Array.from({ length: 12 }, (_, index) =>
            makeSeededRule({
              id: `00000000-0000-4000-8000-000000000e${String(index + 1).padStart(2, "0")}`,
              module_id: moduleId,
              module_name: "Equipment",
              name: `Rule ${index + 1}`,
              position: index,
            }),
          ),
          { limit: 100 },
        ),
      });
    });
    await page.route(`**/api/reports*`, (route) => {
      otherTabReads.push("reports");
      return route.fulfill({ json: pageOf([], { limit: 25 }) });
    });
    await page.route(`**/api/modules/${moduleId}/worksheets*`, (route) => {
      otherTabReads.push("worksheets");
      return route.fulfill({
        json: pageOf(
          [
            wireSheetSummary(
              "00000000-0000-4000-8000-0000000008c1",
              "Inspection list",
              { moduleId, moduleName: "Equipment", rows: 5 },
            ),
          ],
          { limit: 50 },
        ),
      });
    });

    const navigation = page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    await fieldsGate.started;
    const skeletonTabs = page.locator('[data-slot="tabs-list"]').first();
    await expect(skeletonTabs).toBeVisible();
    const skeletonBox = await skeletonTabs.boundingBox();
    if (!skeletonBox) throw new Error("Skeleton tab list has no box");
    fieldsGate.release();
    await navigation;

    const nav = page.getByRole("navigation", { name: "Equipment page" });
    await expect(nav).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "Equipment" }),
    ).toBeVisible();

    const tabLabels = ["Records", "Reports", "Sheets", "Automations"];
    const measureTabs = async () =>
      Promise.all(
        tabLabels.map(async (label) => {
          const rect = await nav
            .getByRole("link", { name: label, exact: true })
            .boundingBox();
          if (!rect) throw new Error(`Missing tab ${label}`);
          return rect;
        }),
      );

    await expect(nav.getByRole("link")).toHaveText(tabLabels);
    await expect(metaLine(page)).toContainText("300 records");
    // Only the open tab (Records) reads its count on initial load.
    expect(otherTabReads).toEqual([]);

    const loadedRail = await nav.boundingBox();
    if (!loadedRail) throw new Error("Loaded tab rail has no box");
    expect(Math.abs(skeletonBox.x - loadedRail.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(skeletonBox.y - loadedRail.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(skeletonBox.width - loadedRail.width)).toBeLessThanOrEqual(
      8,
    );

    const beforeTabs = await measureTabs();
    if (viewport.width >= 640) {
      const titleBox = await page
        .getByRole("heading", { level: 1, name: "Equipment" })
        .boundingBox();
      if (!titleBox) throw new Error("Title has no box");
      expect(Math.abs(loadedRail.x - titleBox.x)).toBeLessThanOrEqual(1);
    }

    // Visit every tab and verify every tab keeps its exact position.
    for (const label of tabLabels.slice(1)) {
      await nav.getByRole("link", { name: label, exact: true }).click();
      await expect(
        nav.getByRole("link", { name: label, exact: true }),
      ).toHaveAttribute("aria-current", "page");
      const current = await measureTabs();
      for (let i = 0; i < tabLabels.length; i += 1) {
        expect(
          Math.abs(current[i].x - beforeTabs[i].x),
          `tab ${i} x on ${label}`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(current[i].y - beforeTabs[i].y),
          `tab ${i} y on ${label}`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });
}

test("a module with 300 records shows no count in the Records tab and reads only the open tab", async ({
  page,
}) => {
  const otherTabReads: string[] = [];
  await installViewsApi(page, {
    disableInitialSearch: true,
    recordTotal: 300,
  });
  await page.route(`**/api/reports*`, (route) => {
    otherTabReads.push("reports");
    return route.fulfill({ json: pageOf([], { limit: 25 }) });
  });
  await page.route(`**/api/modules/${moduleId}/worksheets*`, (route) => {
    otherTabReads.push("worksheets");
    return route.fulfill({ json: pageOf([], { limit: 50 }) });
  });
  await page.route(`**/api/modules/${moduleId}/guards*`, (route) => {
    otherTabReads.push("guards");
    return route.fulfill({ json: pageOf([], { limit: 100 }) });
  });
  await page.route(`**/api/modules/${moduleId}/automations*`, (route) => {
    otherTabReads.push("automations");
    return route.fulfill({ json: pageOf([], { limit: 100 }) });
  });
  await page.route("**/api/fields/relationships*", (route) => {
    otherTabReads.push("relationships");
    return route.fulfill({ json: pageOf([], { limit: 100 }) });
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const nav = page.getByRole("navigation", { name: "Equipment page" });
  await expect(
    nav.getByRole("link", { name: "Records", exact: true }),
  ).toHaveText("Records");
  await expect(metaLine(page)).toContainText("300 records");
  expect(otherTabReads).toEqual([]);
});

test("filter row keeps Status visible under or, switches Match inside More options, shows counts only under and, and drops empty new filters on close", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await routeQuickFilterCounts(page);
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = page.getByRole("region", { name: "Search Equipment controls" });
  const statusChip = bar.getByRole("button", { name: /^Status:/ });

  // Zero active filters: no joiner, no Status pills, no Filters panel button.
  await expect(statusChip).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Filters", exact: true }),
  ).toHaveCount(0);
  await expect(bar.getByRole("group", { name: "Status" })).toHaveCount(0);
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);

  // Opening + Filter and closing an empty new filter removes it cleanly.
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Equipment name", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Equipment name filter" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", { name: /^Equipment name:/ }),
  ).toHaveCount(0);

  // Choose one Status value: blue active chip with its own remove button, still no joiner.
  await statusChip.click();
  const statusDialog = page.getByRole("dialog", { name: "Status filter" });
  await expect(statusDialog.getByText("29", { exact: true })).toBeVisible();
  await statusDialog.getByRole("checkbox", { name: /^In service/ }).check();
  await page.keyboard.press("Escape");
  const activeStatus = bar.getByRole("button", { name: "Status: In service" });
  await expect(activeStatus).toBeVisible();
  await expect(activeStatus).toHaveClass(/bg-action-tint/);
  await expect(
    bar.getByRole("button", { name: "Remove filter: Status" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);

  // Add a second active filter: "and" stays hidden; switch Match to "or" inside More options.
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Equipment name", exact: true })
    .click();
  const nameDialog = page.getByRole("dialog", {
    name: "Equipment name filter",
  });
  await nameDialog.getByRole("textbox", { name: "Contains" }).fill("pump");
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);
  await nameDialog.getByRole("button", { name: "More options" }).click();
  await nameDialog.getByRole("combobox", { name: "Match" }).selectOption("or");
  await page.keyboard.press("Escape");
  const joiner = bar.getByRole("button", {
    name: "Filters are joined by or. Change to and",
  });
  await expect(joiner).toHaveText("or");
  // Status stays visible under "or" and hides choice counts because they would be wrong.
  await expect(activeStatus).toBeVisible();
  await activeStatus.click();
  await expect(statusDialog.getByText("29", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => api.recordQueryRequests.at(-1)?.definition.logic)
    .toBe("or");

  // Match goes back to "and" from any active filter, and from the joiner itself.
  const match = statusDialog.getByRole("combobox", { name: "Match" });
  await activeStatus.click();
  await statusDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    statusDialog.getByText("Applies to all filters in this list.", {
      exact: true,
    }),
  ).toBeVisible();
  await match.selectOption("and");
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);
  await activeStatus.click();
  await statusDialog.getByRole("button", { name: "More options" }).click();
  await match.selectOption("or");
  await page.keyboard.press("Escape");
  await joiner.click();
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);
});

test("module without a choice field shows no pinned choice filter", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await page.route(`**/api/views/data-sources/${moduleId}/fields*`, (route) =>
    route.fulfill({
      json: pageOf(
        [
          wireField({
            id: nameFieldId,
            module_id: moduleId,
            name: "Equipment name",
            type: "text",
            required: true,
            position: 0,
          }),
          wireField({
            id: numberFieldId,
            module_id: moduleId,
            name: "Measurement",
            type: "number",
            position: 1,
          }),
        ],
        { limit: 100 },
      ),
    }),
  );
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = page.getByRole("region", { name: "Search Equipment controls" });
  await expect(
    bar.getByRole("button", { name: "Filter", exact: true }),
  ).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Status:/ })).toHaveCount(0);
});

test("every field type condition can be chosen, saved, and reopened from its filter chip menu", async ({
  page,
}) => {
  const booleanFieldId = "00000000-0000-4000-8000-000000000097";
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await page.route(`**/api/views/data-sources/${moduleId}/fields*`, (route) =>
    route.fulfill({
      json: pageOf(
        [
          wireField({
            id: nameFieldId,
            module_id: moduleId,
            name: "Equipment name",
            type: "text",
            required: true,
            position: 0,
          }),
          wireField({
            id: statusFieldId,
            module_id: moduleId,
            name: "Status",
            type: "select",
            position: 1,
            config: {
              options: [
                { id: inServiceChoiceId, label: "In service" },
                { id: inspectionDueChoiceId, label: "Inspection due" },
              ],
            },
          }),
          wireField({
            id: numberFieldId,
            module_id: moduleId,
            name: "Measurement",
            type: "number",
            position: 2,
          }),
          wireField({
            id: timelineStartFieldId,
            module_id: moduleId,
            name: "Start date",
            type: "date",
            position: 3,
          }),
          wireField({
            id: booleanFieldId,
            module_id: moduleId,
            name: "Calibrated",
            type: "boolean",
            position: 4,
          }),
        ],
        { limit: 100 },
      ),
    }),
  );
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = page.getByRole("region", { name: "Search Equipment controls" });

  // Text: suffix condition.
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Equipment name", exact: true })
    .click();
  const textDialog = page.getByRole("dialog", {
    name: "Equipment name filter",
  });
  await textDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    textDialog.getByRole("combobox", { name: "Condition" }).locator("option"),
  ).toHaveText([
    "is",
    "is not",
    "is empty",
    "is not empty",
    "contains",
    "starts with",
    "ends with",
  ]);
  await textDialog
    .getByRole("combobox", { name: "Condition" })
    .selectOption("suffix");
  await textDialog.getByRole("textbox", { name: "Value" }).fill("04");
  await page.keyboard.press("Escape");

  // Select: is not condition.
  await bar.getByRole("button", { name: /^Status:/ }).click();
  const statusDialog = page.getByRole("dialog", { name: "Status filter" });
  await statusDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    statusDialog.getByRole("combobox", { name: "Condition" }).locator("option"),
  ).toHaveText([
    "is",
    "is not",
    "is empty",
    "is not empty",
    "contains",
    "is one of",
  ]);
  await statusDialog
    .getByRole("combobox", { name: "Condition" })
    .selectOption("neq");
  await statusDialog
    .getByRole("combobox", { name: "Value" })
    .selectOption(inspectionDueChoiceId);
  await page.keyboard.press("Escape");

  // Number: greater than or equal condition.
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Measurement", exact: true })
    .click();
  const numberDialog = page.getByRole("dialog", { name: "Measurement filter" });
  await numberDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    numberDialog.getByRole("combobox", { name: "Condition" }).locator("option"),
  ).toHaveText([
    "is",
    "is not",
    "is empty",
    "is not empty",
    "less than",
    "at most",
    "greater than",
    "at least",
    "between",
  ]);
  await numberDialog
    .getByRole("combobox", { name: "Condition" })
    .selectOption("gte");
  await numberDialog.getByRole("spinbutton", { name: "Value" }).fill("10");
  await page.keyboard.press("Escape");

  // Date: on or before condition (Start date is pinned on the row from 768px).
  await bar.getByRole("button", { name: /^Start date:/ }).click();
  const dateDialog = page.getByRole("dialog", { name: "Start date filter" });
  await dateDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    dateDialog.getByRole("combobox", { name: "Condition" }).locator("option"),
  ).toHaveText([
    "is",
    "is not",
    "is empty",
    "is not empty",
    "before",
    "on or before",
    "after",
    "on or after",
    "in period",
    "between",
  ]);
  await dateDialog
    .getByRole("combobox", { name: "Condition" })
    .selectOption("lte");
  await dateDialog.getByLabel("Value").fill("2026-10-01");
  await page.keyboard.press("Escape");

  // Boolean: Yes row (plus all existing conditions inside More options).
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: "Calibrated", exact: true }).click();
  const boolDialog = page.getByRole("dialog", { name: "Calibrated filter" });
  await boolDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    boolDialog.getByRole("combobox", { name: "Condition" }).locator("option"),
  ).toHaveText(["is", "is not", "is empty", "is not empty"]);
  await boolDialog.getByRole("radio", { name: "Yes", exact: true }).click();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect.poll(() => api.saved().definition.filters.length).toBe(5);
  await page.reload();
  await expect(
    bar.getByRole("button", { name: "Status: is not Inspection due" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Equipment name: ends with 04" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", {
      name: "Measurement: at least 10",
    }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", {
      name: "Start date: on or before 2026-10-01",
    }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Calibrated: Yes" }),
  ).toBeVisible();
});

test("deleted records filter is added from the Filter menu and never joins and/or", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = page.getByRole("region", { name: "Search Equipment controls" });

  await bar.getByRole("button", { name: /^Status:/ }).click();
  await page
    .getByRole("dialog", { name: "Status filter" })
    .getByRole("checkbox", { name: /^In service/ })
    .check();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Show deleted records", exact: true })
    .click();
  await expect(
    bar.getByRole("button", { name: "Deleted records: Shown" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);
  await page
    .getByRole("menuitemradio", { name: "Show only deleted records" })
    .click();
  await expect(
    bar.getByRole("button", { name: "Deleted records: Only" }),
  ).toBeVisible();
  await bar
    .getByRole("button", { name: "Remove filter: Deleted records" })
    .click();
  await expect(
    bar.getByRole("button", { name: /^Deleted records:/ }),
  ).toHaveCount(0);
});

test("saved view with ten filters including two on Status shows and operates all ten", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "neq",
      value: inspectionDueChoiceId,
    },
    {
      field_id: nameFieldId,
      expected_type: "text",
      operator: "contains",
      value: "pump",
    },
    {
      field_id: serialFieldId,
      expected_type: "text",
      operator: "prefix",
      value: "SN",
    },
    {
      field_id: unselectedQueryFieldId,
      expected_type: "text",
      operator: "blank",
      value: null,
    },
    {
      field_id: timelineStartFieldId,
      expected_type: "date",
      operator: "gte",
      value: "2026-01-01",
    },
    {
      field_id: timelineEndFieldId,
      expected_type: "date",
      operator: "lte",
      value: "2026-12-31",
    },
    {
      field_id: numberFieldId,
      expected_type: "number",
      operator: "gt",
      value: 1,
    },
    {
      field_id: integerFieldId,
      expected_type: "int",
      operator: "lt",
      value: 99,
    },
    {
      field_id: timelineProgressFieldId,
      expected_type: "decimal",
      operator: "not_blank",
      value: null,
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = page.getByRole("region", { name: "Search Equipment controls" });

  await expect(
    bar.getByRole("button", { name: /^Remove filter: / }),
  ).toHaveCount(10);
  await expect(
    bar.getByRole("button", { name: "Status: In service" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Status: is not Inspection due" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);
  await bar.getByRole("button", { name: "Status: In service" }).click();
  const statusPopover = page.getByRole("dialog", { name: "Status filter" });
  await statusPopover.getByRole("button", { name: "More options" }).click();
  await statusPopover
    .getByRole("combobox", { name: "Match" })
    .selectOption("or");
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(9);
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Equipment name" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "Show deleted records" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await bar
    .getByRole("button", { name: "Remove filter: Status" })
    .nth(1)
    .click();
  await expect(
    bar.getByRole("button", { name: /^Remove filter: / }),
  ).toHaveCount(9);
});

test("filter row wraps cleanly at 390px with 44px targets and no horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
    {
      field_id: nameFieldId,
      expected_type: "text",
      operator: "contains",
      value: "pump",
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = page.getByRole("region", { name: "Search Equipment controls" });

  for (const control of [
    bar.getByRole("searchbox", { name: "Search Equipment" }),
    bar.getByRole("button", { name: "Status: In service" }),
    bar.getByRole("button", { name: "Remove filter: Status" }),
    bar.getByRole("button", { name: "Filter", exact: true }),
    bar.getByRole("combobox", { name: "Sort" }),
  ]) {
    await expect(control).toBeVisible();
    const rect = await control.boundingBox();
    expect(rect?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("choice field contains condition uses the choice list, saves, and reopens", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);

  const statusDialog = await openFilterChip(page, "Status");
  await statusDialog.getByRole("button", { name: "More options" }).click();
  await statusDialog
    .getByRole("combobox", { name: "Condition" })
    .selectOption("contains");
  const value = statusDialog.getByRole("combobox", { name: "Value" });
  await expect(value).toBeVisible();
  await value.selectOption(inspectionDueChoiceId);
  await page.keyboard.press("Escape");
  await expect(statusDialog).toBeHidden();

  await expect(
    bar.getByRole("button", { name: "Status: contains Inspection due" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect
    .poll(() => api.saved().definition.filters)
    .toEqual([
      {
        field_id: statusFieldId,
        expected_type: "select",
        operator: "contains",
        value: inspectionDueChoiceId,
      },
    ]);

  await page.reload();
  await expect(
    bar.getByRole("button", { name: "Status: contains Inspection due" }),
  ).toBeVisible();
  const reopened = await openFilterChip(page, "Status");
  await expect(
    reopened.getByRole("combobox", { name: "Condition" }),
  ).toHaveValue("contains");
  await expect(reopened.getByRole("combobox", { name: "Value" })).toHaveValue(
    inspectionDueChoiceId,
  );
  await expect(
    reopened.getByRole("combobox", { name: "Value" }).locator("option:checked"),
  ).toHaveText("Inspection due");
});

test("ten filters on other fields disable the pinned choice filter with a plain reason", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: nameFieldId,
      expected_type: "text",
      operator: "contains",
      value: "pump",
    },
    {
      field_id: serialFieldId,
      expected_type: "text",
      operator: "prefix",
      value: "SN",
    },
    {
      field_id: unselectedQueryFieldId,
      expected_type: "text",
      operator: "blank",
      value: null,
    },
    {
      field_id: timelineStartFieldId,
      expected_type: "date",
      operator: "gte",
      value: "2026-01-01",
    },
    {
      field_id: timelineEndFieldId,
      expected_type: "date",
      operator: "lte",
      value: "2026-12-31",
    },
    {
      field_id: numberFieldId,
      expected_type: "number",
      operator: "gt",
      value: 1,
    },
    {
      field_id: integerFieldId,
      expected_type: "int",
      operator: "lt",
      value: 99,
    },
    {
      field_id: timelineProgressFieldId,
      expected_type: "decimal",
      operator: "not_blank",
      value: null,
    },
    {
      field_id: calendarDateFieldId,
      expected_type: "datetime",
      operator: "eq",
      value: "2026-06-01T18:30:00.000Z",
    },
    {
      field_id: timelineDeadlineFieldId,
      expected_type: "date",
      operator: "neq",
      value: "2026-07-01",
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  const statusChip = bar.getByRole("button", { name: "Status: any" });
  const reason = "A view can hold 10 filters. Remove one first.";

  await expect(
    bar.getByRole("button", { name: /^Remove filter: / }),
  ).toHaveCount(10);
  await expect(statusChip).toBeDisabled();
  await expect(bar.getByText(reason, { exact: true })).toBeVisible();
  await expect(statusChip).toHaveAccessibleDescription(reason);

  await bar
    .getByRole("button", { name: "Remove filter: Equipment name" })
    .click();
  await expect(
    bar.getByRole("button", { name: /^Remove filter: / }),
  ).toHaveCount(9);
  await expect(statusChip).toBeEnabled();
  await expect(bar.getByText(reason, { exact: true })).toHaveCount(0);
});

test("user filter keeps searched names across searches, clear, and reload when more than 100 people exist", async ({
  page,
}) => {
  const userFieldId = "00000000-0000-4000-8000-000000000084";
  const zaraId = "00000000-0000-4000-8000-000000000101";
  const benId = "00000000-0000-4000-8000-000000000102";
  const firstPage = Array.from({ length: 100 }, (_, index) => {
    const number = String(index + 1).padStart(3, "0");
    return {
      id: `00000000-0000-4000-8000-000000001${number}`,
      display_name: `Member ${number}`,
      username: `member.${number}`,
    };
  });
  const allPeople = [
    ...firstPage,
    { id: zaraId, display_name: "Zara Field", username: "zara.field" },
    { id: benId, display_name: "Ben Local", username: "ben.local" },
  ];
  await installViewsApi(page, { disableInitialSearch: true });
  const view = baseView();
  view.definition = {
    ...view.definition,
    columns: [
      { field_id: nameFieldId, expected_type: "text" },
      { field_id: userFieldId, expected_type: "user" },
    ],
    filters: [],
    search: null,
    search_fields: [],
  };
  view.presentation = {
    ...view.presentation,
    column_field_ids: [nameFieldId, userFieldId],
    primary_field_id: nameFieldId,
    secondary_field_id: userFieldId,
  };
  await page.route("**/api/views**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "GET" &&
      pathname === "/api/views/data-sources/" + moduleId + "/fields"
    ) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(
            [
              wireField({
                id: nameFieldId,
                module_id: moduleId,
                name: "Equipment name",
                type: "text",
                required: true,
                position: 0,
              }),
              wireField({
                id: userFieldId,
                module_id: moduleId,
                name: "Assignee",
                type: "user",
                position: 1,
              }),
            ],
            { limit: 100 },
          ),
        ),
      });
    }
    if (request.method() === "GET" && pathname === "/api/views")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pageOf([view], { limit: 100 })),
      });
    if (request.method() === "GET" && pathname === "/api/views/" + viewId)
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(view),
      });
    if (request.method() === "PATCH" && pathname === "/api/views/" + viewId) {
      const patch = request.postDataJSON() as { definition?: QueryDefinition };
      if (patch.definition) view.definition = patch.definition;
      view.revision += 1;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(view),
      });
    }
    return route.fallback();
  });

  let failPeople = false;
  await page.route(
    "**/api/modules/" + moduleId + "/assignable-users**",
    async (route) => {
      if (failPeople) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal_error" } }),
        });
      }
      const search = (
        new URL(route.request().url()).searchParams.get("search") ?? ""
      )
        .trim()
        .toLowerCase();
      const matched = search
        ? allPeople.filter(
            (person) =>
              person.display_name.toLowerCase().includes(search) ||
              person.username.toLowerCase().includes(search),
          )
        : allPeople.slice(0, 100);
      return route.fulfill({
        headers: { "cache-control": "private, no-store" },
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(matched, {
            limit: 100,
            hasMore: search ? matched.length > 100 : true,
          }),
        ),
      });
    },
  );

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  const userDialog = await openFilterChip(page, "Assignee");
  const searchPeople = userDialog.getByRole("searchbox", {
    name: "Search people",
  });

  await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/modules/" + moduleId + "/assignable-users" &&
        url.searchParams.get("search") === "Zara"
      );
    }),
    searchPeople.fill("Zara"),
  ]);
  const zaraCheckbox = userDialog.getByRole("checkbox", { name: "Zara Field" });
  await zaraCheckbox.check();
  await expect(
    bar.getByRole("button", { name: "Assignee: Zara Field" }),
  ).toBeVisible();
  await expect(bar.getByText(/Unavailable person/)).toHaveCount(0);

  await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/modules/" + moduleId + "/assignable-users" &&
        url.searchParams.get("search") === "Ben"
      );
    }),
    searchPeople.fill("Ben"),
  ]);
  await expect(
    userDialog.getByRole("checkbox", { name: "Ben Local" }),
  ).toBeVisible();
  await expect(zaraCheckbox).toBeVisible();
  await expect(zaraCheckbox).toBeChecked();
  await expect(userDialog.getByText(/unavailable/i)).toHaveCount(0);

  await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/modules/" + moduleId + "/assignable-users" &&
        (url.searchParams.get("search") ?? "") === ""
      );
    }),
    searchPeople.fill(""),
  ]);
  await expect(zaraCheckbox).toBeVisible();
  await expect(zaraCheckbox).toBeChecked();
  await expect(
    bar.getByRole("button", { name: "Assignee: Zara Field" }),
  ).toBeVisible();
  await expect(userDialog.getByText(/unavailable/i)).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await expect
    .poll(() => view.definition.filters)
    .toEqual([
      {
        field_id: userFieldId,
        expected_type: "user",
        operator: "eq",
        value: zaraId,
      },
    ]);

  await page.reload();
  await expect(
    bar.getByRole("button", { name: "Assignee: Person" }),
  ).toBeVisible();
  await expect(bar.getByText(/Unavailable person/)).toHaveCount(0);

  // "is not" also says Person (never Unavailable person) while incomplete or on error.
  view.definition = {
    ...view.definition,
    filters: [
      {
        field_id: userFieldId,
        expected_type: "user",
        operator: "neq",
        value: zaraId,
      },
    ],
  };
  await page.reload();
  await expect(
    bar.getByRole("button", { name: "Assignee: is not Person" }),
  ).toBeVisible();
  await expect(bar.getByText(/Unavailable person/)).toHaveCount(0);
  const neqDialog = await openFilterChip(page, "Assignee");
  await expect(
    neqDialog
      .getByRole("combobox", { name: "Value" })
      .locator("option:checked"),
  ).toHaveText("Person");
  await expect(neqDialog.getByText(/unavailable/i)).toHaveCount(0);

  failPeople = true;
  await page.reload();
  await expect(
    bar.getByRole("button", { name: "Assignee: is not Person" }),
  ).toBeVisible();
  const errorDialog = await openFilterChip(page, "Assignee");
  await expect(
    errorDialog.getByText("People could not be loaded."),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Assignee: is not Person" }),
  ).toBeVisible();
  await expect(bar.getByText(/Unavailable person/)).toHaveCount(0);
});

test("removing the last unavailable choice with the keyboard closes the menu and returns focus", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: "00000000-0000-4000-8000-000000000099",
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  const statusChip = bar.getByRole("button", {
    name: "Status: Unavailable option",
  });
  await statusChip.focus();
  await page.keyboard.press("Enter");
  const statusDialog = page.getByRole("dialog", { name: "Status filter" });
  await expect(statusDialog).toBeVisible();

  const removeButton = statusDialog.getByRole("button", {
    name: "Remove unavailable options",
  });
  await removeButton.focus();
  await page.keyboard.press("Enter");
  await expect(statusDialog).toBeHidden();
  const clearedStatusChip = bar.getByRole("button", { name: "Status: any" });
  await expect(clearedStatusChip).toBeVisible();
  await expect(clearedStatusChip).toBeFocused();
});

test("removing the last unavailable person with the keyboard closes the menu and returns focus", async ({
  page,
}) => {
  const userFieldId = "00000000-0000-4000-8000-000000000094";
  const missingUserId = "00000000-0000-4000-8000-000000000099";
  await installViewsApi(page, { disableInitialSearch: true });
  const view = baseView();
  view.definition = {
    ...view.definition,
    columns: [
      { field_id: nameFieldId, expected_type: "text" },
      { field_id: userFieldId, expected_type: "user" },
    ],
    filters: [
      {
        field_id: userFieldId,
        expected_type: "user",
        operator: "eq",
        value: missingUserId,
      },
    ],
    search: null,
    search_fields: [],
  };
  await page.route("**/api/views**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "GET" &&
      pathname === "/api/views/data-sources/" + moduleId + "/fields"
    ) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pageOf(
            [
              wireField({
                id: nameFieldId,
                module_id: moduleId,
                name: "Equipment name",
                type: "text",
                required: true,
                position: 0,
              }),
              wireField({
                id: userFieldId,
                module_id: moduleId,
                name: "Assignee",
                type: "user",
                position: 1,
              }),
            ],
            { limit: 100 },
          ),
        ),
      });
    }
    if (request.method() === "GET" && pathname === "/api/views")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pageOf([view], { limit: 100 })),
      });
    if (request.method() === "GET" && pathname === "/api/views/" + viewId)
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(view),
      });
    return route.fallback();
  });
  await page.route(
    "**/api/modules/" + moduleId + "/assignable-users**",
    async (route) =>
      route.fulfill({
        headers: { "cache-control": "private, no-store" },
        contentType: "application/json",
        body: JSON.stringify(pageOf([], { limit: 100, hasMore: false })),
      }),
  );

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  const userChip = bar.getByRole("button", {
    name: "Assignee: Unavailable person",
  });
  await userChip.focus();
  await page.keyboard.press("Enter");
  const userDialog = page.getByRole("dialog", { name: "Assignee filter" });
  await expect(userDialog).toBeVisible();

  const removeButton = userDialog.getByRole("button", {
    name: "Remove unavailable people",
  });
  await removeButton.focus();
  await page.keyboard.press("Enter");
  await expect(userDialog).toBeHidden();
  await expect(
    bar.getByRole("button", { name: "Assignee: any" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Assignee: any" }),
  ).toBeFocused();
});

test("shows choice, person, and date chips with More options closed at 1440px and defaults new text filters to contains", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const userFieldId = "00000000-0000-4000-8000-000000000085";
  const booleanFieldId = "00000000-0000-4000-8000-000000000086";
  const api = await installViewsApi(page, { disableInitialSearch: true });
  await routeQuickFilterCounts(page);
  await page.route(`**/api/views/data-sources/${moduleId}/fields*`, (route) =>
    route.fulfill({
      json: pageOf(
        [
          wireField({
            id: nameFieldId,
            module_id: moduleId,
            name: "Equipment name",
            type: "text",
            required: true,
            position: 0,
          }),
          wireField({
            id: statusFieldId,
            module_id: moduleId,
            name: "Status",
            type: "select",
            position: 1,
            config: {
              options: [
                { id: inServiceChoiceId, label: "In service" },
                { id: inspectionDueChoiceId, label: "Inspection due" },
              ],
            },
          }),
          wireField({
            id: userFieldId,
            module_id: moduleId,
            name: "Assignee",
            type: "user",
            position: 2,
          }),
          wireField({
            id: timelineStartFieldId,
            module_id: moduleId,
            name: "Start date",
            type: "date",
            position: 3,
          }),
          wireField({
            id: numberFieldId,
            module_id: moduleId,
            name: "Measurement",
            type: "number",
            position: 4,
          }),
          wireField({
            id: booleanFieldId,
            module_id: moduleId,
            name: "Calibrated",
            type: "boolean",
            position: 5,
          }),
        ],
        { limit: 100 },
      ),
    }),
  );
  await page.route(`**/api/modules/${moduleId}/assignable-users**`, (route) =>
    route.fulfill({
      headers: { "cache-control": "private, no-store" },
      json: pageOf(
        [
          {
            id: "00000000-0000-4000-8000-000000000105",
            display_name: "Alex Reader",
            username: "alex.reader",
          },
        ],
        { limit: 100, hasMore: false },
      ),
    }),
  );

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  await expect(bar.getByRole("button", { name: "Status: any" })).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Assignee: any" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Start date: any" }),
  ).toBeVisible();

  const statusDialog = await openFilterChip(page, "Status");
  await expect(statusDialog.getByText("29", { exact: true })).toBeVisible();
  await expect(
    statusDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");

  // User: Me first, then searchable people checklist (all existing conditions in More options).
  const userDialog = await openFilterChip(page, "Assignee");
  await expect(
    userDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "false");
  await userDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    userDialog.getByRole("combobox", { name: "Condition" }).locator("option"),
  ).toHaveText(["is", "is not", "is empty", "is not empty", "is one of"]);
  await userDialog.getByRole("button", { name: "More options" }).click();
  const meCheckbox = userDialog.getByRole("checkbox", {
    name: "Me",
    exact: true,
  });
  await expect(meCheckbox).toBeVisible();
  await expect(userDialog.getByRole("checkbox").first()).toHaveAccessibleName(
    "Me",
  );
  await meCheckbox.check();
  await expect(bar.getByRole("button", { name: "Assignee: Me" })).toBeVisible();
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === userFieldId &&
            filter.operator === "eq" &&
            filter.value === "me",
        ),
      ),
    )
    .toBe(true);
  await page.keyboard.press("Escape");

  const dateDialog = await openFilterChip(page, "Start date");
  await expect(
    dateDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "false");
  for (const preset of ["Today", "This week", "This month"])
    await expect(
      dateDialog.getByRole("button", { name: preset, exact: true }),
    ).toBeVisible();
  await dateDialog
    .getByRole("button", { name: "This week", exact: true })
    .click();
  await expect(
    bar.getByRole("button", { name: "Start date: This week" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === timelineStartFieldId &&
            filter.operator === "relative_date" &&
            filter.value === "this_week",
        ),
      ),
    )
    .toBe(true);
  await dateDialog.getByLabel("From").fill("2026-12-01");
  await dateDialog.getByLabel("To").fill("2026-12-31");
  await expect(
    bar.getByRole("button", { name: "Start date: 2026-12-01 to 2026-12-31" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Equipment name", exact: true })
    .click();
  const textDialog = page.getByRole("dialog", {
    name: "Equipment name filter",
  });
  await expect(
    textDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "false");
  await textDialog.getByRole("textbox", { name: "Contains" }).fill("pump");
  await expect
    .poll(() =>
      api.recordQueryRequests.some(({ definition }) =>
        definition.filters.some(
          (filter) =>
            filter.field_id === nameFieldId &&
            filter.operator === "contains" &&
            filter.value === "pump",
        ),
      ),
    )
    .toBe(true);
  await page.keyboard.press("Escape");

  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Measurement", exact: true })
    .click();
  const numberDialog = page.getByRole("dialog", { name: "Measurement filter" });
  await expect(
    numberDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "false");
  // The wrong way around: a message, no save, and nothing sent.
  await numberDialog.getByLabel("At least").fill("70");
  await numberDialog.getByLabel("At most").fill("50");
  await expect(
    numberDialog.getByText("At least must be no greater than At most."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save view" })).toBeDisabled();
  await numberDialog.getByLabel("At least").fill("10");
  await expect(page.getByRole("button", { name: "Save view" })).toBeEnabled();
  expect(
    api.recordQueryRequests.some(({ definition }) =>
      JSON.stringify(definition.filters).includes('"min":70,"max":50'),
    ),
  ).toBe(false);
  await expect(
    bar.getByRole("button", { name: "Measurement: 10 to 50" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: "Calibrated", exact: true }).click();
  const boolDialog = page.getByRole("dialog", { name: "Calibrated filter" });
  await expect(
    boolDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "false");
  await boolDialog.getByRole("radio", { name: "Yes", exact: true }).click();
  await expect(
    bar.getByRole("button", { name: "Calibrated: Yes" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("opens More options automatically for a saved is-not date filter with date words", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: timelineStartFieldId,
      expected_type: "date",
      operator: "neq",
      value: "2026-10-01",
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const dateDialog = await openFilterChip(page, "Start date");
  await expect(
    dateDialog.getByRole("button", { name: "More options" }),
  ).toHaveAttribute("aria-expanded", "true");
  const condition = dateDialog.getByRole("combobox", { name: "Condition" });
  await expect(condition).toBeVisible();
  await expect(condition).toHaveValue("neq");
  await expect(condition.locator("option:checked")).toHaveText("is not");
  await expect(
    condition.getByRole("option", { name: "before", exact: true }),
  ).toHaveCount(1);
  await expect(
    condition.getByRole("option", { name: "after", exact: true }),
  ).toHaveCount(1);
});

test("moves Match to More options, shows or between active chips, and hides and", async ({
  page,
}) => {
  const api = await installViewsApi(page, { disableInitialSearch: true });
  api.saved().definition.filters = [
    {
      field_id: statusFieldId,
      expected_type: "select",
      operator: "eq",
      value: inServiceChoiceId,
    },
    {
      field_id: nameFieldId,
      expected_type: "text",
      operator: "contains",
      value: "pump",
    },
  ];
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);

  const statusDialog = await openFilterChip(page, "Status");
  await statusDialog.getByRole("button", { name: "More options" }).click();
  await expect(
    statusDialog.getByText("Applies to all filters in this list.", {
      exact: true,
    }),
  ).toBeVisible();
  await statusDialog
    .getByRole("combobox", { name: "Match" })
    .selectOption("or");
  await page.keyboard.press("Escape");

  const joiner = bar.getByRole("button", {
    name: "Filters are joined by or. Change to and",
  });
  await expect(joiner).toHaveText("or");
  await expect
    .poll(() => api.recordQueryRequests.at(-1)?.definition.logic)
    .toBe("or");

  const reopened = await openFilterChip(page, "Status");
  await reopened.getByRole("button", { name: "More options" }).click();
  await reopened.getByRole("combobox", { name: "Match" }).selectOption("and");
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", { name: /^Filters are joined by/ }),
  ).toHaveCount(0);
});

test("at 390px keeps only the first inactive pinned chip on the row and puts the rest in Filter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const userFieldId = "00000000-0000-4000-8000-000000000087";
  await installViewsApi(page, { disableInitialSearch: true });
  await page.route(`**/api/views/data-sources/${moduleId}/fields*`, (route) =>
    route.fulfill({
      json: pageOf(
        [
          wireField({
            id: nameFieldId,
            module_id: moduleId,
            name: "Equipment name",
            type: "text",
            required: true,
            position: 0,
          }),
          wireField({
            id: statusFieldId,
            module_id: moduleId,
            name: "Status",
            type: "select",
            position: 1,
            config: {
              options: [{ id: inServiceChoiceId, label: "In service" }],
            },
          }),
          wireField({
            id: userFieldId,
            module_id: moduleId,
            name: "Assignee",
            type: "user",
            position: 2,
          }),
          wireField({
            id: timelineStartFieldId,
            module_id: moduleId,
            name: "Start date",
            type: "date",
            position: 3,
          }),
        ],
        { limit: 100 },
      ),
    }),
  );
  await page.route(`**/api/modules/${moduleId}/assignable-users**`, (route) =>
    route.fulfill({
      headers: { "cache-control": "private, no-store" },
      json: pageOf([], { limit: 100, hasMore: false }),
    }),
  );

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const bar = filterBar(page);
  const search = bar.getByRole("searchbox", { name: "Search Equipment" });
  const statusChip = bar.getByRole("button", { name: "Status: any" });
  const addFilter = bar.getByRole("button", { name: "Filter", exact: true });
  await expect(search).toBeVisible();
  await expect(statusChip).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Assignee:/ })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: /^Start date:/ })).toHaveCount(
    0,
  );
  const barRect = await bar.boundingBox();
  const searchRect = await search.boundingBox();
  expect(searchRect?.width ?? 0).toBeGreaterThanOrEqual(
    (barRect?.width ?? 0) - 2,
  );
  for (const control of [search, statusChip, addFilter]) {
    const rect = await control.boundingBox();
    expect(rect?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const initialOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(initialOverflow).toBeLessThanOrEqual(0);

  await addFilter.click();
  const menuItems = page.getByRole("menuitem");
  await expect(menuItems.nth(0)).toHaveText("Assignee");
  await expect(menuItems.nth(1)).toHaveText("Start date");
  await menuItems.nth(0).click();
  const userDialog = page.getByRole("dialog", { name: "Assignee filter" });
  await expect(userDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(userDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  await addFilter.click();
  await menuItems.nth(0).click();
  await userDialog.getByRole("checkbox", { name: "Me", exact: true }).check();
  await page.keyboard.press("Escape");

  const activeAssignee = bar.getByRole("button", { name: "Assignee: Me" });
  await expect(activeAssignee).toBeVisible();
  expect(
    (await activeAssignee.boundingBox())?.height ?? 0,
  ).toBeGreaterThanOrEqual(44);
  const afterOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(afterOverflow).toBeLessThanOrEqual(0);
});

test("keeps the table vertical position steady when opening, choosing, closing, and clearing a filter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const userFieldId = "00000000-0000-4000-8000-000000000088";
  await installViewsApi(page, { disableInitialSearch: true });
  await routeQuickFilterCounts(page);
  await page.route(`**/api/views/data-sources/${moduleId}/fields*`, (route) =>
    route.fulfill({
      json: pageOf(
        [
          wireField({
            id: nameFieldId,
            module_id: moduleId,
            name: "Equipment name",
            type: "text",
            required: true,
            position: 0,
          }),
          wireField({
            id: statusFieldId,
            module_id: moduleId,
            name: "Status",
            type: "select",
            position: 1,
            config: {
              options: [
                { id: inServiceChoiceId, label: "In service" },
                { id: inspectionDueChoiceId, label: "Inspection due" },
              ],
            },
          }),
          wireField({
            id: userFieldId,
            module_id: moduleId,
            name: "Assigned to",
            type: "user",
            position: 2,
          }),
          wireField({
            id: timelineStartFieldId,
            module_id: moduleId,
            name: "Onboarded on",
            type: "date",
            position: 3,
          }),
        ],
        { limit: 100 },
      ),
    }),
  );

  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const table = page.getByRole("table");
  const bar = filterBar(page);
  await expect(table).toBeVisible();
  const statusChip = bar.getByRole("button", { name: "Status: any" });
  expect((await statusChip.boundingBox())?.height ?? 0).toBe(32);
  // The row stays one line, with and without an active filter.
  const oneLine = async () =>
    expect(
      (
        await bar
          .getByRole("button", { name: "Filter", exact: true })
          .boundingBox()
      )?.y,
    ).toBe((await bar.getByRole("searchbox").boundingBox())?.y);
  await oneLine();
  const initialY = (await table.boundingBox())?.y;

  const statusDialog = await openFilterChip(page, "Status");
  expect((await table.boundingBox())?.y).toBe(initialY);

  await statusDialog.getByRole("checkbox", { name: /^In service/ }).check();
  await page.keyboard.press("Escape");
  await expect(statusDialog).toBeHidden();
  await expect(
    bar.getByRole("button", { name: "Status: In service" }),
  ).toBeVisible();
  await oneLine();
  expect((await table.boundingBox())?.y).toBe(initialY);

  // One filter has its own remove button; two things to clear show Clear all.
  const clearAll = bar.getByRole("button", { name: "Clear all" });
  await expect(clearAll).toHaveCount(0);
  await bar.getByRole("searchbox").fill("pump");
  await clearAll.click();
  await expect(statusChip).toBeVisible();
  await expect(bar.getByRole("searchbox")).toHaveValue("");
  await (
    await openFilterChip(page, "Status")
  )
    .getByRole("checkbox", { name: /^In service/ })
    .check();
  await page.keyboard.press("Escape");

  await bar.getByRole("button", { name: "Remove filter: Status" }).click();
  await expect(statusChip).toBeVisible();
  expect((await table.boundingBox())?.y).toBe(initialY);
});

test("choice checkbox rows move focus with the arrow keys without checking or unchecking", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const dialog = await openFilterChip(page, "Status");
  const inService = dialog.getByRole("checkbox", { name: /^In service/ });
  const inspection = dialog.getByRole("checkbox", {
    name: /^Inspection due/,
  });
  await expect(inService).toBeVisible();
  await inService.focus();
  await page.keyboard.press("ArrowDown");
  await expect(inspection).toBeFocused();
  await expect(inService).not.toBeChecked();
  await expect(inspection).not.toBeChecked();
  await page.keyboard.press("ArrowUp");
  await expect(inService).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(inspection).toBeChecked();
});

test("N19-AC12: Next record appends page 2, opens record 51, and closing keeps the scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    recordCount: 120,
  });
  const page2 = gate();
  let held = true;
  await page.route("**/api/records/query", async (route) => {
    const body = route.request().postDataJSON() as {
      definition: QueryDefinition;
      offset?: number;
    };
    if (held && body.definition.search === null && body.offset === 45) {
      held = false;
      page2.signalStarted();
      await page2.wait;
    }
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect
    .poll(() => api.recordQueryRequests.at(-1))
    .toMatchObject({ limit: 50, offset: 0 });
  const results = page.getByRole("region", { name: "Record results" });
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page2.started;
  await page.getByRole("button", { name: "Equipment 50", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await expect(
    inspector.getByRole("heading", { name: "Equipment 50" }),
  ).toBeVisible();
  const scrollBefore = await scroller.evaluate((element) => element.scrollTop);
  await inspector.getByRole("button", { name: "Next record" }).click();
  page2.release();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 51" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/record=00000000-0000-4000-8000-000000000080/);
  await inspector.getByRole("button", { name: "Close" }).click();
  await expect(
    page.getByRole("dialog", { name: "Record details" }),
  ).toHaveCount(0);
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(96);
  expect(
    await scroller.evaluate((element) => element.scrollTop),
  ).toBeGreaterThanOrEqual(scrollBefore - 1);
  await expect(
    page.getByRole("button", { name: "Equipment 51", exact: true }),
  ).toBeVisible();
});

test("a failed next record page keeps the loaded rows and Try again appends", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installViewsApi(page, {
    disableInitialSearch: true,
    recordCount: 120,
  });
  let failOnce = true;
  await page.route("**/api/records/query", (route) => {
    const body = route.request().postDataJSON() as {
      definition: QueryDefinition;
      offset?: number;
    };
    if (failOnce && body.definition.search === null && body.offset === 45) {
      failOnce = false;
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Backend unavailable" },
      });
    }
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const results = page.getByRole("region", { name: "Record results" });
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(51);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const alert = results.getByRole("alert");
  await expect(alert).toContainText("More records could not be loaded.");
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(51);
  await alert.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(96);
});

test("after a failed next page, Next record in the sheet reads that page again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installViewsApi(page, {
    disableInitialSearch: true,
    recordCount: 120,
  });
  let failOnce = true;
  await page.route("**/api/records/query", (route) => {
    const body = route.request().postDataJSON() as {
      definition: QueryDefinition;
      offset?: number;
    };
    if (failOnce && body.definition.search === null && body.offset === 45) {
      failOnce = false;
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Backend unavailable" },
      });
    }
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true })
    .evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  await expect(
    page.getByText("More records could not be loaded."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Equipment 50", exact: true }).click();
  const inspector = page.getByRole("dialog", { name: "Record details" });
  await inspector.getByRole("button", { name: "Next record" }).click();
  await expect(
    inspector.getByRole("heading", { name: "Equipment 51" }),
  ).toBeVisible();
});

test("a live record invalidation on a scrolled list offers New updates available and Refresh reloads page 1", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    recordCount: 120,
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const results = page.getByRole("region", { name: "Record results" });
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(51);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(96);
  await api.triggerInvalidation("records");
  await expect(page.getByText("New updates available")).toBeVisible();
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(96);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText("New updates available")).toHaveCount(0);
  await expect(results.getByRole("table").getByRole("row")).toHaveCount(51);
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);
});

test("a filtered view with no matches shows its empty state and no footer", async ({
  page,
}) => {
  await installViewsApi(page, { disableInitialSearch: true });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await page
    .getByRole("searchbox", { name: "Search Equipment" })
    .fill("no-such-record-anywhere");
  await expect(
    page.getByText("No records match this view", { exact: true }),
  ).toBeVisible();
  await expect(page.locator('[data-slot="infinite-list-footer"]')).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
});

test("changing sort aborts a stale continuation and scrolls to the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installViewsApi(page, {
    disableInitialSearch: true,
    recordCount: 120,
  });
  const stale = gate();
  await page.route("**/api/records/query", async (route) => {
    const body = route.request().postDataJSON() as {
      definition: QueryDefinition;
      offset?: number;
    };
    if (
      body.definition.search === null &&
      body.offset === 45 &&
      body.definition.sort.length === 0
    ) {
      stale.signalStarted();
      await stale.wait;
    }
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  // The table scrolls only once the records have replaced its placeholder.
  await expect(scroller.locator("tbody tr")).toHaveCount(50);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await stale.started;
  await page
    .getByRole("combobox", { name: "Sort", exact: true })
    .selectOption(`${nameFieldId}:desc`);
  await expect
    .poll(() => api.recordQueryRequests.at(-1)?.definition.sort[0]?.direction)
    .toBe("desc");
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBe(0);
  stale.release();
  await settleReact(page);
  await expect(
    page
      .getByRole("region", { name: "Record results" })
      .getByRole("table")
      .getByRole("row"),
  ).toHaveCount(51);
  await expect(
    page.getByRole("region", { name: "Record results" }).getByRole("alert"),
  ).toHaveCount(0);
});

for (const status of [401, 403, 404] as const) {
  test(`losing access (${status}) on a later record page clears every loaded row`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installViewsApi(page, {
      disableInitialSearch: true,
      recordCount: 120,
    });
    let sessionEnded = false;
    if (status === 401) {
      await page.route("**/api/auth/session", (route) =>
        route.fulfill({
          json: sessionEnded
            ? { authenticated: false }
            : {
                authenticated: true,
                user_id: userId,
                organization_id: defaultOrganization.org_id,
                default_organization_blocked: null,
                setup_required: false,
              },
        }),
      );
      await page.route("**/api/auth/refresh", (route) =>
        route.fulfill({ status: 401, json: { detail: "Unauthenticated" } }),
      );
    }
    await page.route("**/api/records/query", (route) => {
      const body = route.request().postDataJSON() as {
        definition: QueryDefinition;
        offset?: number;
      };
      if (body.definition.search === null && body.offset === 45) {
        if (status === 401) sessionEnded = true;
        return route.fulfill({
          status,
          headers: answeredHeaders,
          json: { detail: "Access ended" },
        });
      }
      return route.fallback();
    });
    await page.goto(
      `/openview?section=views&module=${moduleId}&view=${viewId}`,
    );
    const results = page.getByRole("region", { name: "Record results" });
    await expect(results.getByRole("table").getByRole("row")).toHaveCount(51);
    const scroller = page
      .locator('[data-slot="table-container"]')
      .filter({ visible: true });
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    if (status === 401) {
      await expect(page).toHaveURL(/\/login$/);
    } else if (status === 403) {
      await expect(
        page
          .getByText(
            "OpenView data is unavailable. Sign in or ask for access, then retry.",
          )
          .first(),
      ).toBeVisible();
      await expect(page.getByRole("table")).toHaveCount(0);
    } else {
      await expect(
        page.getByText("Records could not be loaded", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("table")).toHaveCount(0);
      await page.getByRole("button", { name: "Try again: records" }).click();
      await expect(
        page
          .getByRole("region", { name: "Record results" })
          .getByRole("table")
          .getByRole("row"),
      ).toHaveCount(51);
    }
  });
}

test("a first-page refusal on another filter denies cached rows and starts no read while denied", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installViewsApi(page, { disableInitialSearch: true });
  const returnRead = gate();
  let holdReturn = false;
  await page.route("**/api/records/query", async (route) => {
    const body = route.request().postDataJSON() as {
      definition: QueryDefinition;
      offset?: number;
    };
    if (body.definition.search === "blocked")
      return route.fulfill({
        status: 404,
        headers: answeredHeaders,
        json: { detail: "Not found" },
      });
    if (holdReturn && body.definition.search === null && body.offset === 0) {
      holdReturn = false;
      returnRead.signalStarted();
      await returnRead.wait;
    }
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(31);
  const search = page.getByRole("searchbox", { name: "Search Equipment" });
  await search.fill("blocked");
  await expect(
    page.getByText("Records could not be loaded", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  holdReturn = true;
  await search.fill("");
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByRole("button", { name: "Try again: records" }).click();
  await returnRead.started;
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByText("Centrifugal pump 04")).toHaveCount(0);
  returnRead.release();
  await expect(page.getByText("Centrifugal pump 04")).toBeVisible();
});

test("groups load 50 at a time in their scroll box, append on scroll, and choosing a group resets members only", async ({
  page,
}) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    initialGroupByFieldId: statusFieldId,
    groupCount: 60,
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const groups = page.getByRole("list", { name: "View groups" });
  await expect(groups.getByRole("listitem")).toHaveCount(50);
  await expect(page.getByText("Groups 1–50 of 60").first()).toBeVisible();
  const scroller = page.locator('[data-slot="group-scroll"]');
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(groups.getByRole("listitem")).toHaveCount(60);
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await groups.getByRole("button", { name: "Group 55, 1 records" }).click();
  const scrollBefore = await scroller.evaluate((element) => element.scrollTop);
  await expect(
    page
      .getByRole("region", { name: "Record results" })
      .getByRole("table")
      .getByRole("row"),
  ).toHaveCount(2);
  await expect(
    page.getByText("Group 55 record", { exact: true }),
  ).toBeVisible();
  await groups.getByRole("button", { name: "Group 56, 1 records" }).click();
  await expect(
    page.getByText("Group 56 record", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Group 55 record", { exact: true })).toHaveCount(
    0,
  );
  await expect(groups.getByRole("listitem")).toHaveCount(60);
  expect(
    await scroller.evaluate((element) => element.scrollTop),
  ).toBeGreaterThanOrEqual(scrollBefore - 1);
});

test("Load more with the keyboard moves the focus to the first new group", async ({
  page,
}) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    initialGroupByFieldId: statusFieldId,
    groupCount: 60,
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const groups = page.getByRole("list", { name: "View groups" });
  await expect(groups.getByRole("listitem")).toHaveCount(50);
  const more = page
    .locator('[data-slot="group-scroll"]')
    .getByRole("button", { name: "Load more", exact: true });
  await more.evaluate((element) => element.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  await expect(groups.getByRole("listitem")).toHaveCount(60);
  await expect(groups.getByRole("button").nth(50)).toBeFocused();
});

test("groups show an empty state when no group matches", async ({ page }) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    initialGroupByFieldId: statusFieldId,
    groupCount: 0,
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  await expect(
    page.getByText("No groups match this view.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("list", { name: "View groups" })).toHaveCount(0);
});

test("a failed groups page keeps the loaded groups and Try again appends, and a live update holds groups", async ({
  page,
}) => {
  await installViewsApi(page, {
    disableInitialSearch: true,
    initialGroupByFieldId: statusFieldId,
    groupCount: 60,
  });
  let failOnce = true;
  await page.route("**/api/records/grouped-query", (route) => {
    const body = route.request().postDataJSON() as {
      group_offset?: number;
      selected_group?: unknown;
    };
    if (failOnce && body.selected_group === null && body.group_offset === 45) {
      failOnce = false;
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
    }
    return route.fallback();
  });
  await page.goto(`/openview?section=views&module=${moduleId}&view=${viewId}`);
  const grouping = page.getByRole("region", {
    name: "Grouping results",
    exact: true,
  });
  const groups = grouping.getByRole("list", { name: "View groups" });
  await expect(groups.getByRole("listitem")).toHaveCount(50);
  const scroller = grouping.locator('[data-slot="group-scroll"]');
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(grouping.getByRole("alert")).toContainText(
    "More groups could not be loaded.",
  );
  await expect(groups.getByRole("listitem")).toHaveCount(50);
  await grouping
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(groups.getByRole("listitem")).toHaveCount(60);
  await scroller.evaluate((element) => {
    element.scrollTop = 80;
  });
  await sendOpenViewEvent(page, "invalidate", { entity: "records" });
  await expect(grouping.getByText("New updates available")).toBeVisible();
  await expect(groups.getByRole("listitem")).toHaveCount(60);
  await grouping.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(grouping.getByText("New updates available")).toHaveCount(0);
  await expect(groups.getByRole("listitem")).toHaveCount(50);
});
