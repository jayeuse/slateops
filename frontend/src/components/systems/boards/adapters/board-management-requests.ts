import { z } from "zod";
import { ApiError, apiFetch, type ApiRequestInit } from "@/lib/api";
import { referenceViewerIsCloud } from "@/lib/reference-viewer";
import {
  BOARD_CHANGED_WORDS,
  safeBoardError,
  type BoardError,
} from "./board-errors";

const MANAGEMENT_ERRORS: readonly BoardError[] = [
  ["board_archived", 409, "Restore the board before continuing"],
  ["board_not_archived", 409, "The board is not archived"],
  ["stale_revision", 409, BOARD_CHANGED_WORDS],
  ["board_invalid", 409, "Unable to save the board"],
  [
    "board_scope_fixed",
    409,
    "Company and department boards follow the organization and their department",
  ],
  [
    "board_name_fixed",
    409,
    "A department board has the name of its department",
  ],
  ["group_unavailable", 409, "A selected group is unavailable"],
  ["board_groups_conflict", 409, "Board groups changed; reload"],
  ["board_purge_conflict", 409, "Board dependencies changed; get a new review"],
  [
    "purge_disabled",
    403,
    "Delete forever is turned off for this installation.",
  ],
  ["purge_requires_closed", 409, "Archive the board before deleting it"],
  ["confirmation_name_mismatch", 422, "The board name did not match"],
  ["challenge_expired", 409, "The review expired; get a new review"],
  ["challenge_not_found", 404, "The review is unavailable; get a new review"],
  [
    "challenge_binding_mismatch",
    403,
    "The review is unavailable; get a new review",
  ],
  ["challenge_exhausted", 409, "The review is unavailable; get a new review"],
];

export async function safeBoardJson<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  init: ApiRequestInit = {},
): Promise<z.output<Schema>> {
  try {
    return await apiFetch(path, schema, { cache: "no-store", ...init });
  } catch (error) {
    if (error instanceof ApiError) {
      const errors = referenceViewerIsCloud()
        ? MANAGEMENT_ERRORS.map((entry): BoardError =>
            entry[0] === "purge_disabled"
              ? [entry[0], entry[1], "Delete forever is turned off."]
              : entry,
          )
        : MANAGEMENT_ERRORS;
      throw safeBoardError(error, errors, [
        [404, "Board not found"],
        [403, "Board not found"],
        [404, "Forbidden"],
        [403, "Forbidden"],
      ]);
    }
    throw error;
  }
}

export { queryString } from "@/lib/query-string";
