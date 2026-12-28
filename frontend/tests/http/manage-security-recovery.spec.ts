import { expect, exitGuarded, heldResponse, test } from "./helpers/test";
import { mockManageSecurity } from "./helpers/manage-security";
import { backupRun, mockManageBackups } from "./helpers/manage-backups";
import { sendOpenViewEvent } from "./helpers/openview-event-source";
import { scrollToEnd } from "./helpers/layout";

test("Back up now queues real history and cancels without writes", async ({
  page,
}) => {
  const security = await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(6);

  const opener = page.getByRole("button", { name: "Back up now", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Back up now", exact: true });
  const name = dialog.getByLabel("Backup name", { exact: true });
  await name.fill(" ");
  await dialog
    .getByRole("button", { name: "Back up now", exact: true })
    .click();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText("Enter a backup name");
  expect(backup.queueRequests).toEqual([]);
  await name.fill("Cancelled backup");
  await dialog
    .getByRole("button", { name: "Close without backing up", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  expect(backup.queueRequests).toEqual([]);

  await opener.click();
  await dialog
    .getByLabel("Backup name", { exact: true })
    .fill("Working recovery point");
  await dialog
    .getByRole("button", { name: "Back up now", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await page
    .getByRole("button", {
      name: "Inspect Working recovery point",
      exact: true,
    })
    .click();
  const inspector = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await expect(inspector.getByText("Queued", { exact: true })).toBeVisible();
  await expect(inspector).toContainText("Not verified");
  // Who restores is the Backup meta line's one fact; the detail does not repeat it.
  await expect(inspector).not.toContainText("The person who runs your server");
  // Owner item 5 (rc.35 round): the owner restores from the settings program.
  await expect(inspector).toContainText(
    "Slate Operations settings on the server PC: Restore the latest backup",
  );
  await expect(
    inspector.getByRole("link", { name: "Restore procedure" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: /Restore snapshot|Compare with current|Snapshot actions|Simulate scheduled backup/,
    }),
  ).toHaveCount(0);
  expect(backup.queueRequests).toHaveLength(1);
  expect(backup.queueRequests[0]?.name).toBe("Working recovery point");
  expect(backup.queueRequests[0]?.key).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
  expect(security.writes).toEqual([]);
  expect(security.policyReads).toBe(0);
  expect(backup.patches).toEqual([]);
  await page.reload();
  await expect(
    page.getByRole("button", {
      name: "Inspect Working recovery point",
      exact: true,
    }),
  ).toBeVisible();
});

test("Backup request name validation and cancel restore focus without any local snapshot mutation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  await page.goto("/manage?view=backup");
  const opener = page.getByRole("button", { name: "Back up now", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Back up now", exact: true });
  const name = dialog.getByLabel("Backup name", { exact: true });
  const submit = dialog.getByRole("button", {
    name: "Back up now",
    exact: true,
  });
  await name.fill(" ");
  await submit.click();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText("Enter a backup name");
  expect(backup.queueRequests).toEqual([]);
  await name.fill("Preserved name");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  expect(backup.queueRequests).toEqual([]);
});

test("Backup schedule saves revisioned real policy and discards drafts without simulation", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  await page.goto("/manage?view=backup");
  await page
    .getByRole("button", { name: "Edit schedule", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Backup schedule",
    exact: true,
  });
  const schedule = dialog.getByLabel("Backup schedule", { exact: true });
  const retention = dialog.getByLabel("Keep backups for", { exact: true });
  await expect(schedule).toHaveValue("disabled");
  await schedule.selectOption("weekly");
  await retention.selectOption("90");
  expect(backup.patches).toEqual([]);
  await expect(schedule).toHaveValue("weekly");
  await dialog
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(schedule).toHaveValue("disabled");
  await expect(retention).toHaveValue("30");
  await schedule.selectOption("weekly");
  await retention.selectOption("90");
  await dialog
    .getByRole("button", { name: "Save schedule", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Discard changes", exact: true }),
  ).toHaveCount(0);
  expect(backup.patches).toEqual([
    { revision: 1, schedule: "weekly", retention_days: 90 },
  ]);
  await schedule.selectOption("daily");
  backup.policy.timezone = "UTC";
  await sendOpenViewEvent(page, "invalidate", { entity: "workspace_profiles" });
  await expect(dialog).toContainText("UTC");
  await expect(schedule).toHaveValue("daily");
  await expect(
    dialog.getByRole("button", { name: "Save schedule", exact: true }),
  ).toBeEnabled();
  await expect(
    dialog.getByRole("button", { name: "Review latest schedule", exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(dialog).toContainText("UTC");
  await expect(dialog).toContainText(
    "Old backups are removed only after a newer backup is checked.",
  );
  await expect(dialog).not.toContainText("does not set up the backup service");
  await expect(
    dialog.getByRole("button", {
      name: /Simulate|Preview retention candidates/,
    }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.reload();
  await page
    .getByRole("button", { name: "Edit schedule", exact: true })
    .click();
  await expect(schedule).toHaveValue("weekly");
  await expect(retention).toHaveValue("90");
});

test("Backup history loads 12 backups, keeps selection through filters, and shrinks on a live update", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 12 }, (_, index) =>
    backupRun(index + 1),
  ).map((run, index) => ({
    ...run,
    installation: index === 1 ? "previous" : "current",
    state: "queued",
    started_at: null,
    finished_at: null,
    reconciled_at: null,
    snapshot_id: null,
    manifest_sha256: null,
    verified_at: null,
  }));
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  const bar = page.getByRole("region", {
    name: "Search backups controls",
    exact: true,
  });
  const inspector = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Queued", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(12);
  await expect(page.getByText("12 backups", { exact: true })).toBeVisible();
  expect(backup.historyReads[0]?.get("limit")).toBe("50");
  expect(backup.historyReads[0]?.get("offset")).toBe("0");
  await expect(
    page.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Backup pages" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Inspect Backup 1", exact: true })
    .click();
  await expect(inspector).toBeVisible();

  // A live update that leaves two queued backups shrinks the list in place;
  // the selected backup keeps its detail.
  backup.runs = backup.runs.map((run, index) =>
    index < 2 ? run : backupRun(index + 1),
  );
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_runs" });
  await expect(rows).toHaveCount(2);
  await expect(page.getByText("2 backups", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Inspect Backup 1", exact: true }),
  ).toBeVisible();
  await expect(inspector).toBeVisible();
  expect(backup.historyReads.at(-1)?.get("offset")).toBe("0");
  expect(backup.historyReads.at(-1)?.get("limit")).toBe("50");
  expect(backup.historyReads.at(-1)?.get("state")).toBe("queued");

  await bar
    .getByRole("button", { name: "Status: Queued", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "All", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(12);
  await expect(inspector).toHaveCount(0);
  await page
    .getByRole("searchbox", { name: "Search backups" })
    .fill("Backup 6");
  await expect(rows).toHaveCount(1);
  expect(backup.historyReads.at(-1)?.get("offset")).toBe("0");
  await page.getByRole("searchbox", { name: "Search backups" }).fill("");
  await expect(rows).toHaveCount(12);
  await page
    .getByRole("button", { name: "Inspect Backup 2", exact: true })
    .click();
  await expect(inspector).toContainText("Previous installation");
  await page.getByLabel("Sort backups").selectOption("name");
  await expect(inspector).toHaveCount(0);
  await expect(rows).toHaveCount(12);
  expect(backup.historyReads.at(-1)?.get("sort_by")).toBe("name");
  await bar
    .getByRole("button", { name: "Installation: any", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Installation filter", exact: true })
    .getByRole("radio", { name: "Previous", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  expect(backup.historyReads.at(-1)?.get("installation")).toBe("previous");
  expect(backup.historyReads.at(-1)?.get("deleted")).toBe("exclude");
  expect(backup.historyReads.at(-1)?.has("schedule")).toBe(false);
});

test("Backup history ignores selecting Status All when it is already chosen", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 12 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  await expect(page.getByText("12 backups", { exact: true })).toBeVisible();
  const inspector = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await page
    .getByRole("button", { name: "Inspect Backup 12", exact: true })
    .click();
  await expect(
    inspector.getByRole("heading", { name: "Backup 12", exact: true }),
  ).toBeVisible();
  const readsBefore = backup.historyReads.length;
  await page
    .getByRole("region", { name: "Search backups controls", exact: true })
    .getByRole("button", { name: "Status: all", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "All", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    inspector.getByRole("heading", { name: "Backup 12", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("12 backups", { exact: true })).toBeVisible();
  expect(backup.historyReads.length).toBe(readsBefore);
});

test("fifteen backups load in one 50-row list without page buttons", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 15 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(15);
  await expect(page.getByText("15 backups", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Backup pages" }),
  ).toHaveCount(0);
  expect(backup.historyReads.at(-1)?.get("limit")).toBe("50");
  expect(backup.historyReads.at(-1)?.get("offset")).toBe("0");
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`Backup history virtualizes 150 rows at ${viewport.width}px across scrolling, opening and printing`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mockManageSecurity(page);
    const backup = await mockManageBackups(page);
    backup.runs = Array.from({ length: 150 }, (_, index) =>
      backupRun(index + 1),
    );
    const holdPage3 = heldResponse();
    let holdOnce = true;
    await page.route(/\/api\/backups\?/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const url = new URL(route.request().url());
      if (url.searchParams.get("offset") === "100" && holdOnce) {
        holdOnce = false;
        holdPage3.enter();
        await holdPage3.released;
      }
      await route.fallback();
    });
    await page.goto("/manage?view=backup");
    const desktop = viewport.width === 1440;
    const list = page.getByRole("list", {
      name: "Backup history",
      exact: true,
    });
    const rows = list.locator("li[data-backup-id]");
    const scroller = desktop ? page.locator("[data-history-scroll]") : null;
    const scrollTop = async () =>
      scroller
        ? scroller.evaluate((el) => el.scrollTop)
        : page.evaluate(() => window.scrollY);
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("150 backups", { exact: true })).toBeVisible();

    // Page 2 reaches 100 rows: still plain DOM.
    await scrollToEnd(page, scroller);
    await expect
      .poll(() => backup.historyReads.at(-1)?.get("offset"))
      .toBe("50");
    await expect(rows).toHaveCount(100);
    const row90 = rows.filter({ hasText: "Backup 90" });
    const row90Button = row90.getByRole("button", {
      name: "Inspect Backup 90",
      exact: true,
    });
    await row90Button.focus();
    await expect(row90Button).toBeFocused();
    if (scroller) {
      const box = (await scroller.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    } else {
      await page.mouse.move(viewport.width / 2, viewport.height / 2);
    }
    await page.mouse.wheel(0, 2400);
    await holdPage3.entered;
    const before = await scrollTop();
    expect(before).toBeGreaterThan(0);
    holdPage3.release();
    await expect
      .poll(() => backup.historyReads.at(-1)?.get("offset"))
      .toBe("100");
    await expect.poll(() => rows.count()).toBeLessThan(60);
    expect(await scrollTop()).toBeGreaterThanOrEqual(before - 1);
    await expect(row90Button).toBeFocused();

    if (!scroller) {
      // A middle row shows as the wheel scrolls further down the page.
      await expect
        .poll(async () => {
          await page.mouse.wheel(0, 300);
          return rows.filter({ hasText: "Backup 120" }).isVisible();
        })
        .toBe(true);
    }

    await expect
      .poll(async () => {
        if (scroller) await scrollToEnd(page, scroller);
        else await page.mouse.wheel(0, 2400);
        return page.getByText("End of list", { exact: true }).isVisible();
      })
      .toBe(true);
    await expect(page.getByText("150 backups", { exact: true })).toBeVisible();
    expect(await rows.count()).toBeLessThan(60);
    const last = rows.filter({ hasText: "Backup 150" });
    await expect(last).toBeVisible();
    const lastButton = last.getByRole("button", {
      name: "Inspect Backup 150",
      exact: true,
    });
    await lastButton.click();
    const detail = page.getByRole("region", {
      name: "Selected backup",
      exact: true,
    });
    await expect(
      detail.getByRole("heading", { name: "Backup 150", exact: true }),
    ).toBeVisible();
    if (!desktop) {
      await detail
        .getByRole("button", { name: "Back to History", exact: true })
        .click();
      await expect(list).toBeVisible();
      await expect(lastButton).toBeFocused();
      await expect(list.locator('li[role="presentation"]')).toHaveCount(0);
    }
    await page.emulateMedia({ media: "print" });
    await expect(rows).toHaveCount(150);
  });
}

test("a new Backup row focused from Load more scrolls below the page header at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 150 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .locator("li[data-backup-id]");
  await expect(rows).toHaveCount(50);
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await expect.poll(() => backup.historyReads.at(-1)?.get("offset")).toBe("50");
  await expect(rows).toHaveCount(100);
  const loadMore = page.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => backup.historyReads.at(-1)?.get("offset"))
    .toBe("100");
  await expect.poll(() => rows.count()).toBeLessThan(60);
  const newRow = rows.filter({ hasText: "Backup 101" });
  const newButton = newRow.getByRole("button", {
    name: "Inspect Backup 101",
    exact: true,
  });
  await expect(newButton).toBeFocused();
  const box = (await newButton.boundingBox())!;
  const headerBox = (await page
    .locator('header[data-skin="topbar"]')
    .boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
});

test("Backup history keeps scroll position and rows when resizing between 1440px and 1024px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 150 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  const list = page.getByRole("list", {
    name: "Backup history",
    exact: true,
  });
  const rows = list.locator("li[data-backup-id]");
  const scroller = page.locator("[data-history-scroll]");
  await expect(rows).toHaveCount(50);
  for (let pageNumber = 2; pageNumber <= 3; pageNumber++) {
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() => backup.historyReads.length)
      .toBeGreaterThanOrEqual(pageNumber);
  }
  await expect.poll(() => rows.count()).toBeLessThan(60);
  await scroller.evaluate((el) => {
    el.scrollTop = 1800;
  });
  const before = await scroller.evaluate((el) => el.scrollTop);
  const hasVisibleRow = async () =>
    scroller.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll("li[data-backup-id]")].some((row) => {
        const rect = row.getBoundingClientRect();
        return rect.bottom > box.top + 8 && rect.top < box.bottom - 8;
      });
    });
  await expect.poll(hasVisibleRow).toBe(true);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(rows.first()).toBeVisible();
  const visibleOnWindow = await page.evaluate(() =>
    [...document.querySelectorAll("li[data-backup-id]")].some((row) => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < window.innerHeight;
    }),
  );
  expect(visibleOnWindow).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(hasVisibleRow).toBe(true);
  const after = await scroller.evaluate((el) => el.scrollTop);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(100);
});

for (const status of [403, 404, 401] as const) {
  test(`Backup detail clears on a ${status} refusal and shows no rows in another filter`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockManageSecurity(page);
    const backup = await mockManageBackups(page);
    backup.runs = Array.from({ length: 60 }, (_, index) =>
      backupRun(index + 1, {
        state: index === 0 ? "failed" : "succeeded",
        failure_code: index === 0 ? "backup_failed" : null,
      }),
    );
    let deny = false;
    await page.route(/\/api\/backups\?/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const url = new URL(route.request().url());
      if (
        deny &&
        (url.searchParams.get("offset") === "50" ||
          url.searchParams.get("state") === "failed")
      ) {
        await route.fulfill({
          status,
          json: { detail: `Denied ${status}` },
        });
        return;
      }
      await route.fallback();
    });
    await page.goto("/manage?view=backup");
    const bar = page.getByRole("region", {
      name: "Search backups controls",
      exact: true,
    });
    const list = page.getByRole("list", {
      name: "Backup history",
      exact: true,
    });
    await expect(list.getByRole("listitem")).toHaveCount(50);
    await expect(page.getByText("60 backups", { exact: true })).toBeVisible();
    // Load a second filter first so its page 1 is in memory.
    await bar.getByRole("button", { name: "Status: all", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Status filter", exact: true })
      .getByRole("radio", { name: "Failed", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(page.getByText("1 backup", { exact: true })).toBeVisible();
    await bar
      .getByRole("button", { name: "Status: Failed", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Status filter", exact: true })
      .getByRole("radio", { name: "All", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(list.getByRole("listitem")).toHaveCount(50);
    await expect(page.getByText("60 backups", { exact: true })).toBeVisible();
    await page
      .getByRole("button", { name: "Inspect Backup 1", exact: true })
      .click();
    const detail = page.getByRole("region", {
      name: "Selected backup",
      exact: true,
    });
    await expect(
      detail.getByRole("heading", { name: "Backup 1", exact: true }),
    ).toBeVisible();
    deny = true;
    const scroller = page.locator("[data-history-scroll]");
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(detail).toHaveCount(0);
    await expect(list).toHaveCount(0);
    const expectedMessage =
      status === 403
        ? "Only the installation owner can review backups."
        : "Backup history could not be loaded.";
    if (status === 403) {
      await expect(
        page.getByText(expectedMessage, { exact: true }),
      ).toBeVisible();
    }
    // Switching back to the prior filter shows 0 rows and the refusal.
    if (status !== 401) {
      await bar
        .getByRole("button", { name: "Status: all", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "Status filter", exact: true })
        .getByRole("radio", { name: "Failed", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(page.getByText("Backup 1", { exact: true })).toHaveCount(0);
      await expect(
        page.getByText(expectedMessage, { exact: true }),
      ).toBeVisible();
    } else {
      await expect(page.getByText("Backup 1", { exact: true })).toHaveCount(0);
    }
  });
}

test("Backup detail stays visible on a 503 unavailable history error", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 10 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  await page
    .getByRole("button", { name: "Inspect Backup 2", exact: true })
    .click();
  const detail = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await expect(
    detail.getByRole("heading", { name: "Backup 2", exact: true }),
  ).toBeVisible();
  backup.historyReadStatus = 503;
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_runs" });
  await expect(
    page.getByText("Backup history could not be loaded.", { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByRole("heading", { name: "Backup 2", exact: true }),
  ).toBeVisible();
});

test("Backup history shows no rows in another filter after a continuation 403", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 60 }, (_, index) =>
    backupRun(index + 1, {
      state: index === 0 ? "failed" : "succeeded",
      failure_code: index === 0 ? "backup_failed" : null,
    }),
  );
  let denyAll = false;
  await page.route(/\/api\/backups\?/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    if (
      denyAll &&
      (url.searchParams.get("offset") === "50" ||
        url.searchParams.get("state") === "failed")
    ) {
      await route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      return;
    }
    await route.fallback();
  });
  await page.goto("/manage?view=backup");
  const bar = page.getByRole("region", {
    name: "Search backups controls",
    exact: true,
  });
  await expect(page.getByText("60 backups", { exact: true })).toBeVisible();
  // Load a second filter first so its page 1 is in memory.
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 backup", { exact: true })).toBeVisible();
  await bar
    .getByRole("button", { name: "Status: Failed", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "All", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByText("60 backups", { exact: true })).toBeVisible();
  denyAll = true;
  await page.locator("[data-history-scroll]").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByText("Only the installation owner can review backups.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("list", { name: "Backup history" })).toHaveCount(
    0,
  );
  // Switching back to the prior filter shows 0 rows and the refusal.
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Backup 1", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Backup history" })).toHaveCount(
    0,
  );
  await expect(
    page.getByText("Only the installation owner can review backups.", {
      exact: true,
    }),
  ).toBeVisible();
});

test("Backup history loads older backups on scroll, focuses the first new row, and ends at End of list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 60 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(50);
  await expect(page.getByText("60 backups", { exact: true })).toBeVisible();
  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => backup.historyReads.at(-1)?.get("offset")).toBe("50");
  expect(backup.historyReads.at(-1)?.get("limit")).toBe("50");
  await expect(rows).toHaveCount(60);
  await expect(
    page.getByRole("button", { name: "Inspect Backup 51", exact: true }),
  ).toBeFocused();
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await expect(loadMore).toHaveCount(0);
  const scroller = page.locator("[data-history-scroll]");
  await scroller.evaluate((el) => {
    el.scrollTop = 900;
  });
  const backToTop = page.getByRole("button", {
    name: "Back to top",
    exact: true,
  });
  await expect(backToTop).toBeVisible();
  await backToTop.click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(
    page.getByRole("searchbox", { name: "Search backups" }),
  ).toBeFocused();
});

test("a failed Backup history continuation keeps the rows and Try again appends the next page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 60 }, (_, index) => backupRun(index + 1));
  let fail = true;
  await page.route(/\/api\/backups\?/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    if (url.searchParams.get("offset") === "50" && fail) {
      fail = false;
      await route.fulfill({
        status: 503,
        headers: { "X-Request-ID": "019a4a3c-7d2e-7b10-8c4f-5e6d7f8a9b0c" },
        json: { detail: "Unavailable" },
      });
      return;
    }
    await route.fallback();
  });
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(50);
  const scroller = page.locator("[data-history-scroll]");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const alert = scroller.getByRole("alert").filter({
    hasText: "More backups could not be loaded.",
  });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("7f8a9b0c");
  await expect(rows).toHaveCount(50);
  const retry = alert.getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(alert).toHaveCount(0);
  await expect(rows).toHaveCount(60);
  await expect(
    page.getByRole("button", { name: "Inspect Backup 51", exact: true }),
  ).toBeFocused();
});

test("losing access (403) on a Backup history continuation clears every row until Try again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 60 }, (_, index) => backupRun(index + 1));
  let denied = true;
  await page.route(/\/api\/backups\?/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    if (url.searchParams.get("offset") === "50" && denied) {
      await route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      return;
    }
    await route.fallback();
  });
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(50);
  const scroller = page.locator("[data-history-scroll]");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByText("Only the installation owner can review backups.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(rows).toHaveCount(0);
  denied = false;
  await page
    .getByRole("button", {
      name: "Try again",
      description: /backup history|review backups/i,
      exact: true,
    })
    .click();
  await expect(rows).toHaveCount(50);
});

test("a live backup update while scrolled holds the rows and Refresh reloads from the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = Array.from({ length: 60 }, (_, index) => backupRun(index + 1));
  await page.goto("/manage?view=backup");
  const rows = page
    .getByRole("list", { name: "Backup history", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(50);
  const scroller = page.locator("[data-history-scroll]");
  await scroller.evaluate((el) => {
    el.scrollTop = 900;
  });
  const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
  backup.runs = [
    backupRun(99, {
      name: "Fresh backup",
      requested_at: "2026-10-09T02:00:00Z",
    }),
    ...backup.runs.slice(0, 59),
  ];
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_runs" });
  const notice = page
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(notice).toBeVisible();
  await expect(rows).toHaveCount(50);
  await expect(
    page
      .getByRole("list", { name: "Backup history" })
      .getByText("Fresh backup", { exact: true }),
  ).toHaveCount(0);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(scrollBefore);
  const readsBeforeRefresh = backup.historyReads.length;
  await notice.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect
    .poll(() => backup.historyReads.length)
    .toBeGreaterThan(readsBeforeRefresh);
  await expect(notice).toHaveCount(0);
  await expect(rows).toHaveCount(50);
  await expect(
    page
      .getByRole("list", { name: "Backup history" })
      .getByText("Fresh backup", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
});

test("Backup failure and denial never expose sample policy or cached history as accepted reads", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.statusReadStatus = 503;
  backup.historyReadStatus = 503;
  await page.goto("/manage?view=backup");
  await expect(
    page.getByText("Backup status could not be loaded.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Backup history could not be loaded.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Back up now", exact: true }),
  ).toBeDisabled();
  backup.statusReadStatus = 200;
  backup.historyReadStatus = 200;
  await page
    .getByRole("button", {
      name: "Try again",
      description: /backup status/i,
      exact: true,
    })
    .click();
  await page
    .getByRole("button", {
      name: "Try again",
      description: /backup history|review backups/i,
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Inspect Backup 1", exact: true }),
  ).toBeVisible();
  backup.historyReadStatus = 403;
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_runs" });
  await expect(
    page.getByText("Only the installation owner can review backups.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Inspect Backup 1", exact: true }),
  ).toHaveCount(0);
  backup.historyReadStatus = 200;
  await page
    .getByRole("button", {
      name: "Try again",
      description: /backup history|review backups/i,
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Inspect Backup 1", exact: true }),
  ).toBeVisible();
  backup.malformedStatus = true;
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_policies" });
  await expect(
    page.getByText("Backup status could not be loaded.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Back up now", exact: true }),
  ).toBeDisabled();
  expect(backup.patches).toEqual([]);
  expect(backup.queueRequests).toEqual([]);
});

test("Backup conflict retains a draft and queue retry reuses the accepted request after an uncertain outcome", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  await page.goto("/manage?view=backup");
  await page
    .getByRole("button", { name: "Edit schedule", exact: true })
    .click();
  const policy = page.getByRole("dialog", {
    name: "Backup schedule",
    exact: true,
  });
  await policy
    .getByLabel("Backup schedule", { exact: true })
    .selectOption("daily");
  backup.policy.revision = 2;
  backup.policy.schedule = "weekly";
  backup.policy.retention_days = 90;
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_policies" });
  await expect(policy).toContainText(
    "The backup schedule changed. Your draft is still here",
  );
  const passiveChange = policy.getByRole("status").filter({
    hasText: "The backup schedule changed. Your draft is still here",
  });
  await expect(passiveChange).toHaveAttribute("data-variant", "warning");
  await expect(
    policy.getByLabel("Backup schedule", { exact: true }),
  ).toHaveValue("daily");
  await expect(
    policy.getByLabel("Keep backups for", { exact: true }),
  ).toHaveValue("30");
  await expect(
    policy.getByRole("button", { name: "Save schedule", exact: true }),
  ).toBeDisabled();
  expect(backup.patches).toEqual([]);
  await policy
    .getByRole("button", { name: "Review latest schedule", exact: true })
    .click();
  await expect(
    policy.getByLabel("Keep backups for", { exact: true }),
  ).toHaveValue("90");
  await expect(
    policy.getByLabel("Backup schedule", { exact: true }),
  ).toHaveValue("daily");
  await policy
    .getByRole("button", { name: "Save schedule", exact: true })
    .click();
  await expect(
    policy.getByRole("button", { name: "Discard changes", exact: true }),
  ).toHaveCount(0);
  await policy
    .getByLabel("Keep backups for", { exact: true })
    .selectOption("7");
  backup.policy.revision = 4;
  await policy
    .getByRole("button", { name: "Save schedule", exact: true })
    .click();
  await expect(policy).toContainText(
    "The backup schedule changed. Your draft is still here",
  );
  const failedSave = policy.getByRole("alert").filter({
    hasText: "The backup schedule changed. Your draft is still here",
  });
  await expect(failedSave).toHaveAttribute("data-variant", "destructive");
  await expect(
    policy.getByLabel("Keep backups for", { exact: true }),
  ).toHaveValue("7");
  await expect(
    policy.getByRole("button", { name: "Save schedule", exact: true }),
  ).toBeDisabled();
  await policy
    .getByRole("button", { name: "Review latest schedule", exact: true })
    .click();
  await policy
    .getByRole("button", { name: "Save schedule", exact: true })
    .click();
  await expect(
    policy.getByRole("button", { name: "Discard changes", exact: true }),
  ).toHaveCount(0);
  expect(backup.patches).toEqual([
    { revision: 2, schedule: "daily" },
    { revision: 3, retention_days: 7 },
    { revision: 4, retention_days: 7 },
  ]);
  await policy.getByRole("button", { name: "Close", exact: true }).click();
  backup.queueFailureAfterCommit = true;
  await page.getByRole("button", { name: "Back up now", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "Back up now", exact: true });
  await queue
    .getByLabel("Backup name", { exact: true })
    .fill("One recovery point");
  await queue.getByRole("button", { name: "Back up now", exact: true }).click();
  await expect(queue).toContainText("could not be confirmed");
  await expect(queue.getByLabel("Backup name", { exact: true })).toHaveValue(
    "One recovery point",
  );
  await queue.getByRole("button", { name: "Back up now", exact: true }).click();
  await expect(queue).toBeHidden();
  expect(backup.queueRequests).toHaveLength(2);
  expect(backup.queueRequests[0]?.key).toBe(backup.queueRequests[1]?.key);
  expect(
    backup.runs.filter((run) => run.name === "One recovery point"),
  ).toHaveLength(1);
});

test("Backup pending submission blocks duplicate and route leave, then events refresh truthful recovery state", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  const held = heldResponse();
  backup.holdWrite = held.released;
  await page.goto("/manage?view=backup");
  await page.getByRole("button", { name: "Back up now", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Back up now", exact: true });
  await dialog.getByLabel("Backup name", { exact: true }).fill("Held request");
  const submit = dialog.getByRole("button", {
    name: "Back up now",
    exact: true,
  });
  await submit.click();
  await expect(
    dialog.getByRole("button", { name: "Queueing…", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  // The modal makes navigation inert; invoke the existing link to prove its
  // pending guard also rejects a navigation request behind that modal.
  await page.evaluate(() => {
    document
      .querySelector<HTMLAnchorElement>('a[href="/manage?view=organization"]')
      ?.click();
  });
  await expect(page).toHaveURL(/view=backup/);
  expect(await exitGuarded(page)).toBe(true);
  expect(backup.queueRequests).toHaveLength(1);
  held.release();
  await expect(dialog).toBeHidden();
  await expect.poll(() => exitGuarded(page)).toBe(false);
  backup.runs[0] = {
    ...backup.runs[0]!,
    state: "failed",
    started_at: "2026-10-08T12:01:00Z",
    finished_at: "2026-10-08T12:04:00Z",
    failure_code: "restart_failed",
    snapshot_id: "b".repeat(64),
    manifest_sha256: "b".repeat(64),
    verified_at: "2026-10-08T12:03:00Z",
  };
  backup.runner.state = "recovery_required";
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_runs" });
  await expect(
    page.getByText("Needs recovery on the server", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Inspect Held request", exact: true })
    .click();
  const inspector = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await expect(inspector).toContainText("Verified");
  await expect(
    inspector.getByText("Needs recovery on the server", { exact: true }),
  ).toBeVisible();
  await expect(inspector).toContainText("The server did not restart");
  await expect(inspector.getByText("Completed", { exact: true })).toHaveCount(
    0,
  );
});

// One run of each state the list shows: queued, running, completed and
// verified, completed without verification, and failed.
function mixedHistory(backup: Awaited<ReturnType<typeof mockManageBackups>>) {
  const notStarted = {
    started_at: null,
    finished_at: null,
    reconciled_at: null,
    snapshot_id: null,
    manifest_sha256: null,
    verified_at: null,
  };
  backup.runs = [
    backupRun(1, { name: "Queued request", state: "queued", ...notStarted }),
    backupRun(2, {
      name: "Running nightly",
      provenance: "scheduled",
      state: "running",
      finished_at: null,
      reconciled_at: null,
      snapshot_id: null,
      manifest_sha256: null,
      verified_at: null,
    }),
    backupRun(3, {
      name: "Verified nightly",
      provenance: "scheduled",
      snapshot_id: "a1b2c3d4" + "0".repeat(48) + "e5f6a7b8",
    }),
    backupRun(4, { name: "Unchecked copy", verified_at: null }),
    backupRun(5, {
      name: "Failed nightly",
      state: "failed",
      failure_code: "backup_failed",
      snapshot_id: null,
      manifest_sha256: null,
      verified_at: null,
    }),
  ];
}

test("Backup opens on one status panel of facts, with Back up now as the one primary action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  mixedHistory(backup);
  backup.policy.schedule = "daily";
  backup.runner.state = "available";
  backup.runner.last_seen_at = "2026-10-08T03:00:00Z";
  await page.goto("/manage?view=backup");
  const panel = page.getByRole("region", {
    name: "Backup status",
    exact: true,
  });
  await expect(panel.locator("dt")).toHaveText([
    "Schedule",
    "Last good backup",
    "Service",
    "Queue",
  ]);
  await expect(panel.locator("dd")).toHaveText([
    "On · Daily at 02:00 · Kept 30 days",
    "Oct 5, 2026, 10:05 AM · Verified",
    "Available · Checked in Oct 8, 2026, 11:00 AM",
    "1 queued · 1 running",
  ]);
  // The last good backup is one bounded read of the newest completed run.
  expect(backup.lastGoodReads.at(-1)?.get("installation")).toBe("current");
  expect(backup.lastGoodReads.at(-1)?.get("sort_order")).toBe("desc");
  await expect(panel.getByTestId("backup-service-warning")).toHaveCount(0);
  // Back up now is the section's one primary action; Edit schedule is quiet.
  // A primary that can say why it waits sits in a tooltip trigger, whose
  // data-slot it takes; the variant still marks it.
  const primary = page
    .getByRole("main")
    .locator('button[data-variant="default"]');
  // innerText leaves out the hidden busy label ("Queueing…").
  await expect(primary).toHaveText(["Back up now"], { useInnerText: true });
  await expect(
    panel.getByRole("button", { name: "Edit schedule", exact: true }),
  ).toHaveAttribute("data-variant", "ghost");

  // A service that stops checking in says so in one warning line.
  backup.runner.state = "stale";
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_policies" });
  await expect(panel.getByTestId("backup-service-warning")).toHaveText(
    "The backup service has not checked in recently.",
  );
  backup.runner.state = "recovery_required";
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_policies" });
  await expect(panel.getByTestId("backup-service-warning")).toHaveText(
    "The person who runs your server must run backup recovery. New requests wait in the queue.",
  );
});

test("Backup history lists 40px rows with a status word, status quick filters, and Filters chips", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  mixedHistory(backup);
  await page.goto("/manage?view=backup");
  const list = page.getByRole("list", { name: "Backup history", exact: true });
  const rows = list.getByRole("button");
  await expect(rows).toHaveCount(5);
  const described = [
    ["Inspect Queued request", "Queued · Oct 7, 2026, 10:00 AM"],
    ["Inspect Running nightly", "Running · Oct 6, 2026, 10:00 AM"],
    ["Inspect Verified nightly", "Verified · Oct 5, 2026, 10:00 AM"],
    ["Inspect Unchecked copy", "Completed · Oct 4, 2026, 10:00 AM"],
  ] as const;
  for (const [index, [name, description]] of described.entries()) {
    await expect(rows.nth(index)).toHaveAccessibleName(name);
    await expect(rows.nth(index)).toHaveAccessibleDescription(description);
  }
  expect((await rows.first().boundingBox())?.height).toBe(40);
  await expect(page.getByRole("button", { name: "More filters" })).toHaveCount(
    0,
  );

  const bar = page.getByRole("region", {
    name: "Search backups controls",
    exact: true,
  });
  await expect(bar.locator('[data-slot="toggle-group"]')).toHaveCount(0);
  await expect(
    bar.getByRole("button", { name: "Filter", exact: true }),
  ).toHaveCount(0);
  await expect(bar.getByRole("button").first()).toHaveAccessibleName(
    "Status: all",
  );
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  const statusDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(statusDialog.getByRole("radio")).toHaveText([
    "All",
    "Queued",
    "Running",
    "Completed",
    "Failed",
    "Interrupted",
  ]);
  await statusDialog
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAccessibleName("Inspect Failed nightly");
  await expect(rows.first()).toHaveAccessibleDescription(
    "Failed · Oct 3, 2026, 10:00 AM",
  );
  expect(backup.historyReads.at(-1)?.get("state")).toBe("failed");
  await bar
    .getByRole("button", { name: "Remove filter: Status", exact: true })
    .click();
  await expect(rows).toHaveCount(5);

  await bar.getByRole("button", { name: "Source: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Source filter", exact: true })
    .getByRole("radio", { name: "Automatic", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", { name: "Source: Automatic", exact: true }),
  ).toHaveClass(/bg-action-tint/);
  await expect(rows).toHaveCount(2);
  expect(backup.historyReads.at(-1)?.get("provenance")).toBe("scheduled");
  await bar
    .getByRole("button", { name: "Remove filter: Source", exact: true })
    .click();
  await expect(
    bar.getByRole("button", { name: "Source: any", exact: true }),
  ).toBeVisible();
  await expect(rows).toHaveCount(5);
});

test("a backup's detail shows label-left facts, a short snapshot id with its full value and copy, and the export reason", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copiedSnapshot = text;
        },
      },
    }),
  );
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  mixedHistory(backup);
  await page.goto("/manage?view=backup");
  await page
    .getByRole("button", { name: "Inspect Verified nightly", exact: true })
    .click();
  const detail = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await expect(detail.locator("dt")).toHaveText([
    "Requested",
    "Source",
    "Schedule then",
    "Started",
    "Finished",
    "Snapshot",
    "Verification",
    "Server restart",
    "Restore",
  ]);
  await expect(
    detail.getByText("Daily at 02:00 · Kept 30 days", { exact: true }),
  ).toBeVisible();
  const snapshot = detail.getByText("a1b2c3d4…e5f6a7b8", { exact: true });
  await expect(snapshot).toHaveAttribute(
    "title",
    "a1b2c3d4" + "0".repeat(48) + "e5f6a7b8",
  );
  await detail
    .getByRole("button", { name: "Copy snapshot ID", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-copied-snapshot",
    "a1b2c3d4" + "0".repeat(48) + "e5f6a7b8",
  );
  await expect(detail.getByRole("status")).toHaveText("Snapshot ID copied");
  // An insecure address (http on the office network) has no clipboard at all.
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    }),
  );
  await detail
    .getByRole("button", { name: "Copy snapshot ID", exact: true })
    .click();
  await expect(detail.getByRole("status")).toHaveText(
    "Copy failed. Select the ID instead.",
  );
  await expect(
    detail.getByRole("button", { name: "Prepare encrypted backup" }),
  ).toBeEnabled();

  await page
    .getByRole("button", { name: "Inspect Unchecked copy", exact: true })
    .click();
  const prepare = detail.getByRole("button", {
    name: "Prepare encrypted backup",
  });
  await expect(prepare).toBeDisabled();
  await expect(prepare).toHaveAccessibleDescription(
    "This backup is not verified yet.",
  );
  // The reason is also one visible line under the button.
  await expect(
    detail.getByText("This backup is not verified yet.", { exact: true }),
  ).toBeVisible();
});

test("the schedule dialog shows only Close at rest, and its Save bar after an edit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  await page.goto("/manage?view=backup");
  await page
    .getByRole("button", { name: "Edit schedule", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Backup schedule",
    exact: true,
  });
  await expect(
    dialog.getByRole("button", { name: "Close backup schedule", exact: true }),
  ).toBeVisible();
  const footer = dialog.getByTestId("backup-schedule-footer");
  await expect(footer.getByRole("button")).toHaveText(["Close"]);
  // Label-left rows: each label sits beside its field.
  const label = dialog.getByText("Keep backups for", { exact: true });
  const field = dialog.getByLabel("Keep backups for", { exact: true });
  const labelBox = await label.boundingBox();
  const fieldBox = await field.boundingBox();
  expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(fieldBox!.x);
  expect(Math.abs(labelBox!.y - fieldBox!.y)).toBeLessThan(fieldBox!.height);

  await dialog
    .getByLabel("Backup schedule", { exact: true })
    .selectOption("weekly");
  // innerText leaves out the hidden busy label ("Saving…").
  await expect(footer.getByRole("button")).toHaveText(
    ["Discard changes", "Save schedule"],
    { useInnerText: true },
  );
  await expect(
    footer.getByText("Unsaved changes", { exact: true }),
  ).toBeVisible();
  // After an edit, the named close and Escape ask before the edit is lost.
  const ask = page.getByRole("alertdialog", {
    name: "Discard unsaved changes?",
  });
  for (const close of ["Close backup schedule", "Escape", "outside"]) {
    if (close === "Escape") await page.keyboard.press("Escape");
    else if (close === "outside") await page.mouse.click(8, 8);
    else await dialog.getByRole("button", { name: close, exact: true }).click();
    await expect(ask, close).toBeVisible();
    await ask
      .getByRole("button", { name: "Keep editing", exact: true })
      .click();
    await expect(ask).toBeHidden();
    await expect(dialog).toBeVisible();
    // Focus returns to the field that was edited.
    await expect(
      dialog.getByLabel("Backup schedule", { exact: true }),
      close,
    ).toBeFocused();
    await expect(
      dialog.getByLabel("Backup schedule", { exact: true }),
    ).toHaveValue("weekly");
  }
  await dialog
    .getByRole("button", { name: "Close backup schedule", exact: true })
    .click();
  await ask
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Edit schedule", exact: true }),
  ).toBeFocused();
  // The edit is gone, so the Status panel shows no unsaved draft.
  await expect(
    page
      .getByRole("region", { name: "Backup status", exact: true })
      .getByText("Unsaved changes", { exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Edit schedule", exact: true })
    .click();
  await expect(
    dialog.getByLabel("Backup schedule", { exact: true }),
  ).toHaveValue("disabled");
  await dialog
    .getByLabel("Backup schedule", { exact: true })
    .selectOption("weekly");
  await dialog
    .getByLabel("Backup schedule", { exact: true })
    .selectOption("disabled");
  await expect(footer.getByRole("button")).toHaveText(["Close"]);
  expect(backup.patches).toEqual([]);

  // Close, the named close and Escape each return focus to Edit schedule.
  const edit = page.getByRole("button", { name: "Edit schedule", exact: true });
  for (const close of ["Close", "Close backup schedule", "Escape"]) {
    if (close === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: close, exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(edit, close).toBeFocused();
    if (close !== "Escape") await edit.click();
  }
});

test("a schedule that needs confirmation after a restore says so on Edit schedule, and Back up now still queues", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.policy.adopted = false;
  backup.runner.state = "adoption_required";
  await page.goto("/manage?view=backup");
  const edit = page.getByRole("button", { name: "Edit schedule", exact: true });
  await expect(edit).toBeDisabled();
  await expect(edit).toHaveAccessibleDescription(
    "Needs confirmation after a restore.",
  );
  await expect(
    page.getByRole("button", { name: "Back up now", exact: true }),
  ).toBeEnabled();
});

test("after a refusal, Back up now and Edit schedule stay disabled and say why", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.statusReadStatus = 503;
  await page.goto("/manage?view=backup");
  const backUp = page.getByRole("button", { name: "Back up now", exact: true });
  const edit = page.getByRole("button", { name: "Edit schedule", exact: true });
  for (const action of [backUp, edit]) {
    await expect(action).toBeDisabled();
    await expect(action).toHaveAccessibleDescription(
      "Load the backup status again first.",
    );
  }
  backup.statusReadStatus = 200;
  await page
    .getByRole("button", {
      name: "Try again",
      description: /backup status/i,
      exact: true,
    })
    .click();
  await expect(backUp).toBeEnabled();

  // A command refused for the installation owner disables both actions.
  await page.route(/\/api\/backups$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 403,
      json: {
        detail: {
          code: "operator_required",
          message: "Only the installation owner can change this setting",
        },
      },
    });
  });
  await backUp.click();
  const dialog = page.getByRole("dialog", { name: "Back up now", exact: true });
  await dialog
    .getByRole("button", { name: "Back up now", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Only the installation owner can do this.",
  );
  await dialog
    .getByRole("button", { name: "Close without backing up", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  // Focus returns to Back up now, which now says why it cannot act.
  await expect(backUp).toBeFocused();
  for (const action of [backUp, edit]) {
    await expect(action).toBeDisabled();
    await expect(action).toHaveAccessibleDescription(
      "Only the installation owner can do this.",
    );
  }

  // A fresh status read after Retry ends the owner refusal.
  backup.statusReadStatus = 503;
  await sendOpenViewEvent(page, "invalidate", { entity: "backup_policies" });
  const retry = page.getByRole("button", {
    name: "Try again",
    description: /backup status/i,
    exact: true,
  });
  await expect(retry).toBeVisible();
  backup.statusReadStatus = 200;
  await retry.click();
  await expect(backUp).toBeEnabled();
  await expect(edit).toBeEnabled();
});

test("an empty Backup history shows its empty words and zero backups, and a filter has no match", async ({
  page,
}) => {
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  backup.runs = [];
  await page.goto("/manage?view=backup");
  await expect(page.getByText("No backups yet", { exact: true })).toBeVisible();
  await expect(page.getByText("0 backups", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
  const bar = page.getByRole("region", {
    name: "Search backups controls",
    exact: true,
  });
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("No backups match these filters", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("0 backups", { exact: true })).toBeVisible();
});

test("on a phone, Backup shows the list first, then one backup's detail with Back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockManageSecurity(page);
  const backup = await mockManageBackups(page);
  mixedHistory(backup);
  await page.goto("/manage?view=backup");
  const list = page.getByRole("list", { name: "Backup history", exact: true });
  const detail = page.getByRole("region", {
    name: "Selected backup",
    exact: true,
  });
  await expect(list).toBeVisible();
  await expect(detail).toBeHidden();
  const verified = page.getByRole("button", {
    name: "Inspect Verified nightly",
    exact: true,
  });
  expect((await verified.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await verified.click();
  await expect(detail).toBeVisible();
  await expect(list).toBeHidden();
  await expect(
    detail.getByRole("heading", { name: "Verified nightly", exact: true }),
  ).toBeFocused();
  await detail
    .getByRole("button", { name: "Back to History", exact: true })
    .click();
  await expect(list).toBeVisible();
  await expect(verified).toBeFocused();
});
