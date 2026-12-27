import type { BoardPurgePreview } from "../../src/components/systems/boards/adapters/board-management-api";
import { pageOf } from "./pagination";

// Board replies that the isolated and the browser specs both read.

const boardId = "00000000-0000-4000-8000-000000000001";
const publishedAt = "2026-09-23T00:00:00Z";

export const wirePost = {
  id: "00000000-0000-4000-8000-000000000003",
  board_id: boardId,
  author_id: "00000000-0000-4000-8000-000000000004",
  title: "Published safety update",
  body: "Use the new entrance.",
  links: [],
  status: "published",
  publish_at: publishedAt,
  expires_at: null,
  pinned: true,
  important: false,
  has_file: false,
  has_image: false,
  post_revision: null,
  board_revision: 4,
  publication_number: 1,
  published_at: publishedAt,
  edited: false,
  created_at: publishedAt,
  updated_at: publishedAt,
};

/** A page of posts: a list page with the board's revision. */
export function wirePostPage(items: unknown[]) {
  return { ...pageOf(items, { limit: 25 }), board_revision: 4 };
}

export const purgePreview: BoardPurgePreview = {
  impact: {
    target_type: "board",
    target_id: boardId,
    operation: "purge",
    actor_id: "00000000-0000-4000-8000-000000000002",
    rows: [],
    external_impacts: [],
    key_strips: [],
    derived_changes: [],
    blockers: [],
    impact_digest: "a".repeat(64),
  },
  token: "server-issued-challenge",
  expires_at: "2026-09-25T00:00:00Z",
  confirmation_name: "Dispatch",
  last_successful_backup_at: "2026-09-23T18:30:00Z",
};
