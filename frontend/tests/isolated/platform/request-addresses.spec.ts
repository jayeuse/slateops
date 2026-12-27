import { expect, test } from "@playwright/test";
import { listAccessSecurityEvents } from "../../../src/components/systems/access/adapters/security-events-api";
import { defaultSecurityEventsRequest } from "../../../src/components/systems/access/adapters/security-events-api";
import {
  defaultAccessSessionsRequest,
  listAccessSessions,
} from "../../../src/components/systems/access/adapters/security-api";
import { listBoardAttachments } from "../../../src/components/systems/boards/adapters/board-files-api";
import {
  getManageAuditOptions,
  manageAuditListPath,
} from "../../../src/components/systems/manage/adapters/audit-api";
import { installFetch } from "../helpers/fake-fetch";

const boardId = "00000000-0000-4000-8000-000000000001";
const contentId = "00000000-0000-4000-8000-000000000002";

/** The address that one read sends. The reply is refused on purpose. */
async function address(read: () => Promise<unknown>): Promise<string> {
  const mock = installFetch(() =>
    Response.json({ detail: "refused" }, { status: 400 }),
  );
  try {
    await read().catch(() => undefined);
    return mock.paths[0]!;
  } finally {
    mock.restore();
  }
}

test("a sessions read names every value, also an empty search", async () => {
  expect(
    await address(() => listAccessSessions(defaultAccessSessionsRequest)),
  ).toBe(
    "/api/auth/admin-sessions?limit=50&offset=0&search=&sort_by=refreshed_at&sort_order=desc&status=all&device=all",
  );
  expect(
    await address(() =>
      listAccessSessions({
        ...defaultAccessSessionsRequest,
        offset: 25,
        search: "a b&c",
        status: "remote",
      }),
    ),
  ).toBe(
    "/api/auth/admin-sessions?limit=50&offset=25&search=a+b%26c&sort_by=refreshed_at&sort_order=desc&status=remote&device=all",
  );
});

test("a security events read leaves out empty filters, but keeps an empty search", async () => {
  expect(
    await address(() => listAccessSecurityEvents(defaultSecurityEventsRequest)),
  ).toBe(
    "/api/security-events?limit=50&offset=0&search=&sort_by=occurred_at&sort_order=desc",
  );
  expect(
    await address(() =>
      listAccessSecurityEvents({
        ...defaultSecurityEventsRequest,
        search: "ana",
        outcome: "denied",
        occurred_after: "2026-10-01T00:00:00+08:00",
      }),
    ),
  ).toBe(
    "/api/security-events?limit=50&offset=0&search=ana&sort_by=occurred_at&sort_order=desc&outcome=denied&occurred_after=2026-10-01T00%3A00%3A00%2B08%3A00",
  );
});

test("a board files read names the view for a post only", async () => {
  expect(
    await address(() =>
      listBoardAttachments({ kind: "post", boardId, contentId, view: "draft" }),
    ),
  ).toBe(
    "/api/boards/00000000-0000-4000-8000-000000000001/posts/00000000-0000-4000-8000-000000000002/attachments?view=draft&limit=25&offset=0",
  );
  expect(
    await address(() =>
      listBoardAttachments(
        { kind: "event", boardId, contentId },
        { limit: 10, offset: 20 },
      ),
    ),
  ).toBe(
    "/api/boards/00000000-0000-4000-8000-000000000001/events/00000000-0000-4000-8000-000000000002/attachments?limit=10&offset=20",
  );
});

test("an audit read leaves out empty filters, and a cursor replaces the offset", async () => {
  expect(
    manageAuditListPath({ sortOrder: "desc", limit: 25, offset: 50 }),
  ).toBe("/audit-logs?sort_by=created_at&sort_order=desc&limit=25&offset=50");
  expect(
    manageAuditListPath({
      sortOrder: "asc",
      limit: 25,
      offset: 50,
      cursor: "next+page",
      search: "  tax form ",
      action: "update",
      entityType: "",
      departmentId: boardId,
      performedBy: contentId,
      createdAfter: "2026-10-01T00:00:00+08:00",
      createdBefore: "2026-10-02T00:00:00+08:00",
      reference: "7b8c9d00",
    }),
  ).toBe(
    "/audit-logs?action=update&department_id=00000000-0000-4000-8000-000000000001&performed_by=00000000-0000-4000-8000-000000000002&created_after=2026-10-01T00%3A00%3A00%2B08%3A00&created_before=2026-10-02T00%3A00%3A00%2B08%3A00&reference=7b8c9d00&search=tax+form&sort_by=created_at&sort_order=asc&limit=25&cursor=next%2Bpage",
  );
  expect(await address(() => getManageAuditOptions())).toBe(
    "/api/audit-logs/options",
  );
  expect(
    await address(() => getManageAuditOptions(undefined, " ana ", boardId)),
  ).toBe(
    "/api/audit-logs/options?department_id=00000000-0000-4000-8000-000000000001&search=ana",
  );
});
