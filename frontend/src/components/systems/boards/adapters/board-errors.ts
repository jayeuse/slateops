import { z } from "zod";
import { ApiError, keepRequestId } from "@/lib/api";
import { CARD_SYNC_NO_STAGES_REASON } from "../domain/card-menu";
import { EVENT_EDIT_REFUSAL } from "../domain/card-sheet";
import {
  EVENT_RECURRING_SYNC_REFUSAL,
  EVENT_SYNCED_REPEAT_REFUSAL,
} from "../domain/event-menu";

/** A refusal's code, the status it comes with, and the words people read. */
export type BoardError = readonly [
  code: string,
  status: number,
  message: string,
];

export const BOARD_CHANGED_WORDS = "Board changed; reload before saving";

/** The refusals that an event and its card share. */
export const EVENT_CARD_ERRORS: readonly BoardError[] = [
  ["event_edit_forbidden", 403, EVENT_EDIT_REFUSAL],
  ["last_tab", 409, "This item stays in at least one tab. Archive it instead."],
  ["no_active_stage", 409, CARD_SYNC_NO_STAGES_REASON],
  ["stage_unavailable", 409, "That stage was archived. Reload the board."],
  ["stage_without_kanban", 422, "Only a card in Kanban takes a stage."],
  ["card_not_synced", 409, "This event is not in Kanban or Gantt."],
  ["event_unavailable", 409, "This event is no longer available."],
];

export const RECURRING_EVENT_CODE = "recurring_event_sync_unsupported";

const refusalWire = z
  .object({ code: z.string(), message: z.string().optional() })
  .passthrough();

/** The server's own words, only when they are one of the two known refusals. */
export function recurringEventRefusal(details: unknown): string | null {
  const refusal = refusalWire.safeParse(details).data;
  return refusal?.code === RECURRING_EVENT_CODE &&
    (refusal.message === EVENT_RECURRING_SYNC_REFUSAL ||
      refusal.message === EVENT_SYNCED_REPEAT_REFUSAL)
    ? refusal.message
    : null;
}

/**
 * The error a Boards adapter throws: known words for a known code and status,
 * never the server's other words. `plain` lists the bare details that pass.
 */
export function safeBoardError(
  error: ApiError,
  errors: readonly BoardError[],
  plain: readonly (readonly [status: number, detail: string])[] = [],
): ApiError {
  const { status, details } = error;
  const passed = plain.find(
    (item) => item[0] === status && item[1] === details,
  );
  if (passed) return keepRequestId(new ApiError(status, passed[1]), error);
  const code = z.object({ code: z.string() }).passthrough().safeParse(details)
    .data?.code;
  const known = errors.find((item) => item[0] === code && item[1] === status);
  if (known) {
    const [knownCode, , message] = known;
    return keepRequestId(
      new ApiError(status, message, { code: knownCode, message }, knownCode),
      error,
    );
  }
  return keepRequestId(
    new ApiError(status, "Request could not be completed"),
    error,
  );
}
