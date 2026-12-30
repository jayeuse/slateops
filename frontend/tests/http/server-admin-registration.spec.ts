import {
  expect,
  expectNoHorizontalScroll,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import { smallTargets } from "./helpers/layout";

const password = "synthetic acting password";
const serverAdminId = "00000000-0000-4000-8000-000000000901";
const codeOneId = "00000000-0000-4000-8000-000000000601";
const codeTwoId = "00000000-0000-4000-8000-000000000602";

type CodeItem = {
  id: string;
  note: string;
  ends_at: string;
  max_uses: number;
  uses: number;
  status: "active" | "ended" | "expired" | "used_up";
  created_at: string;
};

type RegistrationState = {
  mode: "closed" | "code" | "open";
  support_email: string | null;
  terms_url: string | null;
  terms_version: string | null;
  revision: number;
  email_ready: boolean;
  codes: CodeItem[];
  days: { day: string; started: number; finished: number; refused: number }[];
};

async function installServerRegistration(
  page: Page,
  options: {
    failFirstRead?: boolean;
    initial?: Partial<RegistrationState>;
  } = {},
) {
  await signedInAsServerAdmin(page);
  await page.route("**/api/server/notifications/unread-count", (route) =>
    route.fulfill({ json: { unread_count: 0 } }),
  );
  const disallowed: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    const allowed =
      url.pathname.startsWith("/api/server/") ||
      url.pathname.startsWith("/api/auth/") ||
      url.pathname === `/api/users/${serverAdminId}/preferences` ||
      url.pathname === "/api/workspace/appearance";
    if (!allowed) disallowed.push(`${request.method()} ${url.pathname}`);
  });

  let failedFirst = false;
  const state = {
    data: {
      mode: "closed" as const,
      support_email: "help@example.com",
      terms_url: "https://example.com/terms",
      terms_version: "2027-01",
      revision: 3,
      email_ready: true,
      codes: [
        {
          id: codeOneId,
          note: "Friends",
          ends_at: "2027-01-31T23:59:59Z",
          max_uses: 10,
          uses: 4,
          status: "active" as const,
          created_at: "2026-12-20T00:00:00Z",
        },
      ],
      days: [
        { day: "2026-12-30", started: 3, finished: 2, refused: 1 },
        { day: "2026-12-29", started: 1, finished: 1, refused: 0 },
      ],
      ...options.initial,
    },
    writes: [] as { method: string; path: string; body: unknown }[],
    refusePut: null as { status: number; code: string } | null,
    disallowed,
  };

  await page.route("**/api/server/registration**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      if (options.failFirstRead && !failedFirst) {
        failedFirst = true;
        return route.fulfill({ status: 500, json: { detail: "Server error" } });
      }
      return route.fulfill({ json: state.data });
    }
    state.writes.push({
      method: request.method(),
      path: url.pathname,
      body: request.postData() ? request.postDataJSON() : null,
    });
    if (request.method() === "PUT") {
      if (state.refusePut) {
        const { status, code } = state.refusePut;
        state.refusePut = null;
        return route.fulfill({
          status,
          json: { detail: { code, message: "refused" } },
        });
      }
      const body = request.postDataJSON() as {
        mode: "closed" | "code" | "open";
        support_email: string | null;
        terms_url: string | null;
        terms_version: string | null;
      };
      state.data = {
        ...state.data,
        mode: body.mode,
        support_email: body.support_email,
        terms_url: body.terms_url,
        terms_version: body.terms_version,
        revision: state.data.revision + 1,
      };
      return route.fulfill({ json: state.data });
    }
    if (url.pathname.endsWith("/codes")) {
      const body = request.postDataJSON() as {
        note: string;
        ends_at: string;
        max_uses: number;
      };
      const item: CodeItem = {
        id: codeTwoId,
        note: body.note,
        ends_at: body.ends_at,
        max_uses: body.max_uses,
        uses: 0,
        status: "active",
        created_at: "2026-12-30T10:00:00Z",
      };
      state.data = { ...state.data, codes: [item, ...state.data.codes] };
      return route.fulfill({
        status: 201,
        headers: { "Cache-Control": "no-store" },
        json: { code: "ABCD-EFGH-JKLM", item },
      });
    }
    if (url.pathname.endsWith("/end")) {
      state.data = {
        ...state.data,
        codes: state.data.codes.map((item) =>
          url.pathname.includes(item.id) ? { ...item, status: "ended" } : item,
        ),
      };
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });

  return state;
}

test("server admin changes the mode, makes a code, sees it once, and ends it at 1440x900", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await installServerRegistration(page);
  await page.goto("/server?view=accounts");
  await page.getByRole("link", { name: "Registration" }).click();
  await expect(page).toHaveURL(/\/server\?view=registration$/);
  await expect(
    page.getByRole("heading", { name: "Registration", exact: true }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  // The three cards stand apart.
  const cards = await Promise.all(
    ["Settings", "Codes", "Last 14 days"].map((name) =>
      page.getByRole("region", { name, exact: true }).boundingBox(),
    ),
  );
  expect(
    cards.slice(1).map((box, at) => box!.y - cards[at]!.y - cards[at]!.height),
  ).toEqual([16, 16]);

  await page.getByRole("radio", { name: "With a code" }).click();
  const saveButton = page.getByRole("button", { name: "Save" });
  await saveButton.click();

  const saveDialog = page.getByRole("dialog", {
    name: "Save registration settings",
  });
  await saveDialog.getByLabel("Your password").fill(password);
  state.refusePut = { status: 403, code: "password_invalid" };
  await saveDialog.getByRole("button", { name: "Save settings" }).click();
  await expect(saveDialog.getByRole("alert")).toContainText(
    "Your password is not correct.",
  );

  await saveDialog.getByRole("button", { name: "Save settings" }).click();
  await expect(saveDialog).toHaveCount(0);
  await expect(page.getByText("Registration settings saved")).toBeVisible();
  await expect(saveButton).toBeDisabled();

  const makeButton = page.getByRole("button", {
    name: "Make a code",
    exact: true,
  });
  await makeButton.click();
  const makeDialog = page.getByRole("dialog", { name: "Make a code" });
  await makeDialog.getByLabel("Note").fill("Beta team");
  await makeDialog.getByLabel("Maximum uses").fill("5");
  await makeDialog.getByRole("button", { name: "Make code" }).click();

  const codeDialog = page.getByRole("dialog", {
    name: "Copy this registration code",
  });
  const codeField = codeDialog.getByRole("textbox", {
    name: "Registration code",
  });
  await expect(codeField).toHaveValue("ABCD-EFGH-JKLM");
  await expect(codeField).toBeFocused();
  await expect(
    codeDialog.getByRole("button", { name: "Copy code" }),
  ).toBeVisible();
  await codeDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(makeButton).toBeFocused();

  const codesTable = page.getByRole("table", { name: "Registration codes" });
  await expect(
    codesTable.getByRole("row", { name: /Beta team/ }),
  ).toContainText("0 of 5");
  await expect(codesTable.getByRole("row", { name: /Friends/ })).toContainText(
    "4 of 10",
  );
  await expect(page.getByRole("table", { name: "Last 14 days" })).toContainText(
    "Dec 30, 2026",
  );

  await page.getByRole("button", { name: "End code Friends" }).click();
  const confirm = page.getByRole("alertdialog", { name: "End code?" });
  await confirm.getByRole("button", { name: "End code" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByText("Code ended")).toBeVisible();
  await expect(codesTable.getByRole("row", { name: /Friends/ })).toContainText(
    "Ended",
  );
  expect(state.disallowed).toEqual([]);
});

test("Registration handles phone width, error retry, empty codes, and email not set up", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installServerRegistration(page, {
    failFirstRead: true,
    initial: { email_ready: false, codes: [] },
  });
  await page.goto("/server?view=registration");

  await expect(
    page.getByText("Registration settings could not be loaded."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();

  await expect(page.getByText("Email is not set up.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Email" })).toHaveAttribute(
    "href",
    "/server?view=email",
  );
  await expect(page.getByText("No codes yet")).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page.getByRole("main"))).toEqual([]);
});

test("save keeps the revision of the draft after another tab saved first", async ({
  page,
}) => {
  const state = await installServerRegistration(page);
  await page.goto("/server?view=registration");
  await page.getByRole("radio", { name: "With a code" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const saveDialog = page.getByRole("dialog", {
    name: "Save registration settings",
  });
  await saveDialog.getByLabel("Your password").fill(password);

  // Another tab saves. The refused save then reads the newer revision into this page.
  state.data = { ...state.data, revision: 4 };
  for (const attempt of [1, 2]) {
    state.refusePut = { status: 409, code: "stale_revision" };
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === "/api/server/registration",
      ),
      saveDialog.getByRole("button", { name: "Save settings" }).click(),
    ]);
    await expect(saveDialog.getByRole("alert")).toContainText(
      "These settings changed in the meantime. Close this window to see the newest ones.",
    );
    expect(state.writes).toHaveLength(attempt);
  }
  expect(state.writes.map((write) => write.body)).toEqual([
    expect.objectContaining({ mode: "code", revision: 3 }),
    expect.objectContaining({ mode: "code", revision: 3 }),
  ]);
});
