import { expect, test } from "@playwright/test";

import { listBoards } from "../../../src/components/systems/boards/adapters/board-management-api";
import { listBoardEvents } from "../../../src/components/systems/boards/adapters/board-events-api";
import { listUnlinkedBoardFiles } from "../../../src/components/systems/boards/adapters/board-files-api";
import { listBoardPeople } from "../../../src/components/systems/boards/adapters/board-people-api";
import { listBoardPostAuthors } from "../../../src/components/systems/boards/adapters/board-post-author-api";
import { listBoardPosts } from "../../../src/components/systems/boards/adapters/board-posts-api";
import {
  listBoardActivity,
  listBoardPreviewUsers,
} from "../../../src/components/systems/boards/adapters/board-tools-api";
import { listCategories } from "../../../src/components/systems/comms/adapters/structure-api";
import { listRecordFiles } from "../../../src/components/systems/openview/adapters/record-files-api";
import { listLibraryFiles } from "../../../src/components/systems/platform/adapters/library-files-api";
import { readPlatformSearch } from "../../../src/components/systems/platform/adapters/platform-search-api";
import { listSandboxVersions } from "../../../src/components/systems/sandbox/state/api";
import { listNotifications } from "../../../src/components/systems/shared/adapters/notifications-api";
import type { Pagination } from "../../../src/lib/api";
import { wirePagination } from "../../helpers/pagination";
import { checkContract, type ContractCase } from "./openapi-contract";

// A list whose counts do not agree with its rows ends early, or asks for a
// next page for ever. Each list refuses the wrong pages
// that it names, and some lists check less than others.

const boardId = "00000000-0000-4000-8000-000000000001";
const eventId = "00000000-0000-4000-8000-000000000002";
const recordId = "00000000-0000-4000-8000-000000000005";
const departmentId = "00000000-0000-4000-8000-000000000006";
const orgId = "00000000-0000-4000-8000-000000000007";
const creatorId = "01890000-0000-7000-8000-000000000001";
const startAt = "2026-01-02T03:00:00Z";
const link = { label: "Manual", url: "https://example.com/" };
const file = {
  record_id: null,
  department_id: null,
  board_id: null,
  creator_id: creatorId,
  is_deleted: false,
};

/**
 * The route answers in two shapes, and the sample is always the Library one.
 * For a record it sends the same page without these two fields
 * (files/router.py, `list_files`).
 */
async function withoutLibraryFields(run: () => Promise<unknown>) {
  const sample = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await sample(input, init);
    const { items, pagination } = await response.json();
    return Response.json({ items, pagination });
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = sample;
  }
}

type Json = NonNullable<ContractCase["responses"]>[string];
const everyPage = [
  "a wrong count",
  "another offset",
  "another limit",
  "past the total",
  "more after the last row",
  "no more before the last row",
  "more after no rows",
];
const lists: {
  name: string;
  run: () => Promise<unknown>;
  route: string;
  limit: number;
  row?: Json;
  /** The answer's own fields beside the rows, where it has no page block. */
  answer?: (page: Pagination) => Record<string, Json>;
  refuses: string[];
}[] = [
  {
    name: "listBoards",
    run: () => listBoards({ limit: 25 }),
    route: "GET /api/boards",
    limit: 25,
    row: { scope: "department", department_id: departmentId },
    refuses: ["a wrong count"],
  },
  {
    name: "listBoardPreviewUsers",
    run: () => listBoardPreviewUsers(boardId, { limit: 25 }),
    route: "GET /api/boards/{board_id}/preview-users",
    limit: 25,
    refuses: ["a wrong count"],
  },
  {
    name: "listBoardActivity",
    run: () => listBoardActivity(boardId, { limit: 25 }),
    route: "GET /api/boards/{board_id}/activity",
    limit: 25,
    refuses: ["a wrong count"],
  },
  {
    name: "listBoardEvents",
    run: () => listBoardEvents(boardId, { limit: 25 }),
    route: "GET /api/boards/{board_id}/events",
    limit: 25,
    row: {
      id: eventId,
      board_id: boardId,
      links: [link],
      all_day: false,
      start_date: null,
      end_date: null,
      start_at: startAt,
      end_at: "2026-01-02T04:00:00Z",
      recurrence: "none",
      repeat_until: null,
      in_calendar: true,
      in_kanban: false,
      in_gantt: false,
      card_id: null,
    },
    refuses: [
      "a wrong count",
      "past the total",
      "more after the last row",
      "no more before the last row",
    ],
  },
  {
    name: "listBoardPosts",
    run: () => listBoardPosts(boardId, { view: "draft", limit: 25 }),
    route: "GET /api/boards/{board_id}/posts",
    limit: 25,
    row: {
      board_id: boardId,
      links: [link],
      status: "draft",
      publish_at: null,
      post_revision: 1,
      publication_number: null,
      published_at: null,
    },
    refuses: [
      "a wrong count",
      "past the total",
      "more after the last row",
      "no more before the last row",
    ],
  },
  {
    name: "listUnlinkedBoardFiles",
    run: () =>
      listUnlinkedBoardFiles(boardId, { deleted: "exclude", offset: 0 }),
    route: "GET /api/boards/{board_id}/files",
    limit: 25,
    row: { ...file, purpose: "board_attachment", board_id: boardId },
    refuses: [
      "a wrong count",
      "another offset",
      "another limit",
      "past the total",
      "more after the last row",
      "no more before the last row",
    ],
  },
  {
    name: "listBoardPeople",
    run: () => listBoardPeople(boardId),
    route: "GET /api/boards/{board_id}/people",
    limit: 100,
    refuses: [
      "a wrong count",
      "another offset",
      "another limit",
      "past the total",
      "more after the last row",
      "no more before the last row",
    ],
  },
  {
    name: "listBoardPostAuthors",
    run: () => listBoardPostAuthors(boardId),
    route: "GET /api/boards/{board_id}/post-authors",
    limit: 25,
    refuses: everyPage,
  },
  {
    name: "listCategories",
    run: () =>
      listCategories({ org_id: orgId, user_id: creatorId }, { limit: 25 }),
    route: "GET /api/comms/categories",
    limit: 25,
    row: { org_id: orgId },
    refuses: [
      "a wrong count",
      "another offset",
      "another limit",
      "past the total",
      "more after the last row",
      "no more before the last row",
    ],
  },
  {
    name: "listLibraryFiles",
    run: () => listLibraryFiles(departmentId),
    route: "GET /api/files",
    limit: 25,
    row: { ...file, purpose: "library_document", department_id: departmentId },
    refuses: everyPage,
  },
  {
    name: "listRecordFiles",
    run: () =>
      withoutLibraryFields(() => listRecordFiles(recordId, { limit: 25 })),
    route: "GET /api/files",
    limit: 25,
    row: { ...file, purpose: "record_attachment", record_id: recordId },
    refuses: [
      "a wrong count",
      "another offset",
      "another limit",
      "past the total",
      "more after no rows",
    ],
  },
  {
    name: "listNotifications",
    run: () => listNotifications({ limit: 25 }),
    route: "GET /api/notifications",
    limit: 25,
    row: { subject_id: eventId, run_id: eventId },
    refuses: everyPage,
  },
  {
    name: "readPlatformSearch",
    run: () => readPlatformSearch("pump", "record", 0),
    route: "GET /api/search",
    limit: 10,
    row: {
      kind: "record",
      module_id: recordId,
      board_id: null,
      department_id: null,
    },
    refuses: [
      "a wrong count",
      "another offset",
      "another limit",
      "past the total",
    ],
  },
  {
    name: "listSandboxVersions",
    run: () => listSandboxVersions({ limit: 25 }),
    route: "GET /api/sandbox/versions",
    limit: 25,
    row: {
      kind: "checkpoint",
      contentHash: "a".repeat(64),
      isDeleted: false,
      deletedAt: null,
      sourceVersionId: null,
    },
    answer: ({ has_more, limit, offset, count, total }) => ({
      ...{ limit, offset, count, total },
      hasMore: has_more,
      versionCap: 50,
    }),
    refuses: everyPage,
  },
];

// The old checks differ, and each list keeps what it refuses today.
const pages: { name: string; rows: number; page: Partial<Pagination> }[] = [
  { name: "a wrong count", rows: 1, page: { count: 2, total: 2 } },
  { name: "another offset", rows: 1, page: { offset: 1, total: 2 } },
  { name: "another limit", rows: 1, page: { limit: 99 } },
  { name: "past the total", rows: 1, page: { total: 0 } },
  { name: "more after the last row", rows: 1, page: { has_more: true } },
  { name: "no more before the last row", rows: 1, page: { total: 5 } },
  {
    name: "more after no rows",
    rows: 0,
    page: { count: 0, total: 5, has_more: true },
  },
];

for (const { name, run, route, limit, row, answer, refuses } of lists)
  test(`${name} refuses a page whose counts are wrong`, async () => {
    const read = async (rows: number, changes: Partial<Pagination>) => {
      const page: Pagination = {
        ...wirePagination({ limit, count: 1, total: 1 }),
        ...changes,
      };
      const problems = await checkContract(
        {
          name,
          run,
          responses: {
            [route]: {
              items: Array.from({ length: rows }, () => row ?? {}),
              ...(answer?.(page) ?? { pagination: page }),
            },
          },
        },
        "values",
      );
      return problems;
    };
    expect(await read(1, {})).toEqual([]);
    const refused: string[] = [];
    for (const { name: wrong, rows, page } of pages)
      if ((await read(rows, page)).length) refused.push(wrong);
    expect(refused).toEqual(refuses);
  });
