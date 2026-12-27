import { expect, test } from "./helpers/test";
import { seedTimeline, timelineId } from "./helpers/comms-timeline-fixture";

test("ordinary conversations keep the collapsed-shell and phone view usable", async ({
  page,
}) => {
  const data = await seedTimeline(page, 12);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/comms?conversation=${data.conversationId}`);
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeEnabled();
  }
});

test("members are opt-in while deliberate opening and deep links remain usable", async ({
  page,
}) => {
  const data = await seedTimeline(page, 12);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("region", { name: "Members with access", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Members", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Members with access", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Members with access", exact: true }),
  ).toBeVisible();
});

for (const count of [0, 12])
  test(`welcome introduction is empty-history only with ${count} messages`, async ({
    page,
  }) => {
    const data = await seedTimeline(page, count);
    await page.goto(`/comms?conversation=${data.conversationId}`);
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByRole("heading", {
        name: "Welcome to #operations",
        exact: true,
      }),
    ).toHaveCount(count === 0 ? 1 : 0);
  });

test("Jump to first unread appears only while its target is outside the actual viewport", async ({
  page,
}) => {
  await seedTimeline(page, 80, 30);
  await page.goto("/comms");
  const jump = page.getByRole("button", {
    name: "Jump to first unread",
    exact: true,
  });
  await jump.click();
  const unread = page.locator(`[id="${timelineId(31)}"]`);
  await expect(unread).toBeInViewport();
  await expect(jump).toHaveCount(0);
  const viewport = page.getByRole("region", { name: "Messages", exact: true });
  await viewport.hover();
  await page.mouse.wheel(0, 1500);
  await expect(unread).not.toBeInViewport();
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(
    page.getByRole("separator", { name: "New messages", exact: true }),
  ).toBeInViewport();
  await expect(jump).toHaveCount(0);
});

test("a file shows its size in the same words as in Files, in the composer and in the message", async ({
  page,
}) => {
  const data = await seedTimeline(page, 0);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeEnabled();
  const pdf = (name: string, size: number) => ({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n".padEnd(size, "a")),
  });
  await page
    .getByLabel("Upload files", { exact: true })
    .setInputFiles([pdf("short.pdf", 42), pdf("long.pdf", 1024)]);
  await expect(page.getByText("42 bytes", { exact: true })).toBeVisible();
  await expect(page.getByText("1 KB", { exact: true })).toBeVisible();
  await message.fill("Two files");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const sent = page.getByRole("article").filter({ hasText: "Two files" });
  await expect(sent.getByText("42 bytes", { exact: true })).toBeVisible();
  await expect(sent.getByText("1 KB", { exact: true })).toBeVisible();
});
