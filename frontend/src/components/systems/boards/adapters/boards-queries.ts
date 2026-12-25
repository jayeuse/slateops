import { queryOptions } from "@tanstack/react-query";
import { boardsNavigationKey } from "@/components/boards-navigation-model";
import { FULL_PAGE_SIZE } from "@/lib/infinite-list-state";
import { listBoards } from "./board-management-api";
import type { BoardAttachmentTarget } from "./board-files-api";
import type { BoardRecordLinkTarget } from "./board-record-links-api";

/** The most boards one page holds; the sidebar lists the first page. */
export const BOARDS_NAVIGATION_LIMIT = 100;

export const boardsKeys = {
  directoryAll: ["boards", "directory"] as const,
  directory: (status: "active" | "archived", search: string) =>
    ["boards", "directory", status, search] as const,
  activityAll: ["boards", "activity"] as const,
  activity: (boardId: string) => ["boards", "activity", boardId] as const,
  postsAll: ["boards", "posts"] as const,
  posts: (boardId: string) => ["boards", "posts", boardId] as const,
  postList: (boardId: string, state: string, search: string) =>
    ["boards", "posts", boardId, state, search] as const,
  attachmentsAll: ["boards", "attachments"] as const,
  attachments: (target: BoardAttachmentTarget) =>
    [
      "boards",
      "attachments",
      target.kind,
      target.boardId,
      target.contentId,
      target.kind === "post" ? target.view : "",
    ] as const,
  recordLinksAll: ["boards", "record-links"] as const,
  recordLinks: (target: BoardRecordLinkTarget) =>
    [
      "boards",
      "record-links",
      target.kind,
      target.boardId,
      target.contentId,
      target.kind === "post" ? target.view : "",
    ] as const,
  recordLinkSources: ["boards", "record-link-sources"] as const,
  recordLinkRecordsAll: ["boards", "record-link-records"] as const,
  recordLinkRecordsModule: (moduleId: string) =>
    ["boards", "record-link-records", moduleId] as const,
  recordLinkRecords: (moduleId: string, search: string) =>
    ["boards", "record-link-records", moduleId, search] as const,
  previewUsersAll: ["boards", "preview-users"] as const,
  previewUsersBoard: (boardId: string) =>
    ["boards", "preview-users", boardId] as const,
  previewUsers: (boardId: string, search: string) =>
    ["boards", "preview-users", boardId, search] as const,
  groupChoicesAll: ["boards", "group-choices"] as const,
  groupChoices: (search: string) =>
    ["boards", "group-choices", search] as const,
  archivedEventsAll: ["boards", "archived-events"] as const,
  archivedEvents: (boardId: string) =>
    ["boards", "archived-events", boardId] as const,
  unlinkedFilesAll: ["boards", "unlinked-files"] as const,
  unlinkedFiles: (boardId: string, status: "exclude" | "only") =>
    ["boards", "unlinked-files", boardId, status] as const,
};

/**
 * The active boards by name: the Boards page picks the board it opens from
 * them, and the sidebar lists the project boards (BR2). One read serves both.
 */
export const boardsNavigationOptions = () =>
  queryOptions({
    queryKey: boardsNavigationKey(),
    queryFn: ({ signal }) =>
      listBoards({ status: "active", limit: BOARDS_NAVIGATION_LIMIT, signal }),
  });

/** All boards (BR3): first page of the boards a person reads, by status and search. */
export const boardDirectoryOptions = (
  status: "active" | "archived",
  search: string,
) =>
  queryOptions({
    queryKey: boardsKeys.directory(status, search),
    queryFn: ({ signal }) =>
      listBoards({
        status,
        limit: FULL_PAGE_SIZE,
        offset: 0,
        signal,
        ...(search ? { search } : {}),
      }),
  });
