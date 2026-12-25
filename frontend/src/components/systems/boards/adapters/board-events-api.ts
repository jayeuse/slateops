import { z } from "zod";
import {
  ApiError,
  apiFetch,
  type ApiRequestInit,
  keepRequestId,
  apiContractError,
} from "@/lib/api";
import { queryString } from "@/lib/query-string";

import {
  assertLifecyclePurgePreviewFor,
  assertLifecyclePurgeResultFor,
  lifecyclePurgeInputSchema,
  lifecyclePurgePreviewSchema,
  lifecyclePurgeResultSchema,
  type LifecyclePurgeInput,
  type LifecyclePurgePreview,
  type LifecyclePurgeResult,
} from "@/lib/lifecycle";

import {
  uuid,
  revision,
  eventWire,
  mutationWire,
  eventListWire,
  occurrenceListWire,
  listOptions,
  occurrenceOptions,
  createInput,
  patchInput,
} from "./board-events-schemas";
import type {
  BoardEvent,
  BoardEventMutation,
  BoardEventPage,
  BoardEventOccurrencePage,
  BoardEventListOptions,
  BoardEventOccurrenceOptions,
  BoardEventCreateInput,
  BoardEventPatchInput,
  BoardEventReminderTiming,
} from "./board-events-schemas";
export type {
  BoardEvent,
  BoardEventMutation,
  BoardEventPage,
  BoardEventOccurrencePage,
  BoardEventListOptions,
  BoardEventOccurrenceOptions,
  BoardEventCreateInput,
  BoardEventPatchInput,
  BoardEventReminderTiming,
};

const safeCodes = new Map<string, { status: number; message: string }>([
  [
    "stale_board_revision",
    { status: 409, message: "Board changed; reload before saving" },
  ],
  [
    "stale_event_revision",
    { status: 409, message: "Event changed; reload before saving" },
  ],
  [
    "board_archived",
    { status: 409, message: "Restore the board before changing events" },
  ],
  [
    "event_archived",
    { status: 409, message: "Restore the event before editing it" },
  ],
  ["event_not_archived", { status: 409, message: "Archive the event first" }],
  [
    "event_limit_reached",
    { status: 409, message: "The board has too many active events" },
  ],
  [
    "event_candidate_limit",
    { status: 409, message: "Too many visible event series" },
  ],
  [
    "event_occurrence_limit",
    { status: 409, message: "Narrow the event window" },
  ],
  ["event_conflict", { status: 409, message: "Unable to save the event" }],
  ["event_invalid", { status: 409, message: "The saved event is not valid" }],
  [
    "event_edit_forbidden",
    {
      status: 403,
      message:
        "Only the event author or a board manager can edit event details and dates.",
    },
  ],
  [
    "last_tab",
    {
      status: 409,
      message: "This item stays in at least one tab. Archive it instead.",
    },
  ],
  [
    "no_active_stage",
    {
      status: 409,
      message: "No stages on Kanban yet. Add a stage on Kanban first.",
    },
  ],
  [
    "stage_unavailable",
    { status: 409, message: "That stage was archived. Reload the board." },
  ],
  [
    "stage_without_kanban",
    { status: 422, message: "Only a card in Kanban takes a stage." },
  ],
  [
    "card_not_synced",
    { status: 409, message: "This event is not in Kanban or Gantt." },
  ],
  [
    "event_unavailable",
    { status: 409, message: "This event is no longer available." },
  ],
]);

/** The two plain refusals for a repeating event that someone syncs. */
const RECURRING_EVENT_REFUSALS = new Set([
  "Repeating events stay in Calendar. Turn off Repeat to sync to Kanban or Gantt.",
  "Remove this event from Kanban and Gantt before making it repeat.",
]);

function throwSafeEventError(
  status: number,
  detail: unknown,
  source: unknown,
): never {
  if (
    status === 404 &&
    (detail === "Board not found" || detail === "Board event not found")
  )
    throw keepRequestId(new ApiError(status, detail), source);
  const parsed = z
    .object({ code: z.string(), message: z.string().optional() })
    .passthrough()
    .safeParse(detail);
  if (parsed.success) {
    if (
      status === 409 &&
      parsed.data.code === "recurring_event_sync_unsupported" &&
      parsed.data.message !== undefined &&
      RECURRING_EVENT_REFUSALS.has(parsed.data.message)
    )
      throw keepRequestId(
        new ApiError(
          status,
          parsed.data.message,
          { code: parsed.data.code, message: parsed.data.message },
          parsed.data.code,
        ),
        source,
      );
    const safe = safeCodes.get(parsed.data.code);
    if (safe?.status === status)
      throw keepRequestId(
        new ApiError(
          status,
          safe.message,
          { code: parsed.data.code, message: safe.message },
          parsed.data.code,
        ),
        source,
      );
    if (status === 422 && parsed.data.code === "event_invalid")
      throw keepRequestId(
        new ApiError(
          status,
          "Event fields are invalid",
          { code: "event_invalid", message: "Event fields are invalid" },
          "event_invalid",
        ),
        source,
      );
  }
  throw keepRequestId(
    new ApiError(status, "Request could not be completed"),
    source,
  );
}

async function eventJson<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  init: ApiRequestInit = {},
): Promise<z.output<Schema>> {
  try {
    return await apiFetch(path, schema, { cache: "no-store", ...init });
  } catch (error) {
    if (error instanceof ApiError)
      return throwSafeEventError(error.status, error.details, error);
    throw error;
  }
}

export async function listBoardEvents(
  rawBoardId: string,
  raw: BoardEventListOptions & { signal?: AbortSignal } = {},
): Promise<BoardEventPage> {
  const boardId = uuid.parse(rawBoardId);
  const { signal, ...optionInput } = raw;
  const options = listOptions.parse(optionInput);
  const values: Record<string, string | number> = {
    limit: options.limit,
    offset: options.offset,
    sort_by: options.sortBy,
    sort_order: options.sortOrder,
    archived: options.archived,
  };
  if (options.search !== undefined) values.search = options.search;
  const page = await eventJson(
    `/boards/${boardId}/events?${queryString(values)}`,
    eventListWire,
    { signal },
  );
  if (page.items.some((item) => item.boardId !== boardId))
    throw apiContractError(page);
  return page;
}

/**
 * Whether a failed event read is a refusal, which Retry cannot change: the
 * address names no event id (no read is sent), or the server refuses or
 * does not know the event. Any other failure offers Retry.
 */
export function eventReadRefused(error: unknown): boolean {
  return (
    error instanceof z.ZodError ||
    (error instanceof ApiError && [401, 403, 404].includes(error.status))
  );
}

export async function readBoardEvent(
  rawBoardId: string,
  rawEventId: string,
): Promise<BoardEvent> {
  const boardId = uuid.parse(rawBoardId);
  const eventId = uuid.parse(rawEventId);
  const event = await eventJson(
    `/boards/${boardId}/events/${eventId}`,
    eventWire,
  );
  if (event.id !== eventId || event.boardId !== boardId)
    throw apiContractError(event);
  return event;
}

export async function createBoardEvent(
  rawBoardId: string,
  raw: BoardEventCreateInput,
): Promise<BoardEventMutation> {
  const boardId = uuid.parse(rawBoardId);
  const input = createInput.parse(raw);
  const body = {
    board_revision: input.boardRevision,
    title: input.title,
    ...(input.details !== undefined && { details: input.details }),
    ...(input.location !== undefined && { location: input.location }),
    ...(input.links !== undefined && { links: input.links }),
    all_day: input.allDay,
    ...(input.allDay
      ? { start_date: input.startDate, end_date: input.endDate }
      : { start_at: input.startAt, end_at: input.endAt }),
    timezone_name: input.timezoneName,
    recurrence: input.recurrence,
    ...(input.repeatUntil !== undefined && { repeat_until: input.repeatUntil }),
    ...(input.reminders !== undefined && { reminders: input.reminders }),
    ...(input.inKanban !== undefined && { in_kanban: input.inKanban }),
    ...(input.inGantt !== undefined && { in_gantt: input.inGantt }),
    ...(input.stageId !== undefined && { stage_id: input.stageId }),
  };
  return eventJson(`/boards/${boardId}/events`, mutationWire, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const patchWireNames = {
  title: "title",
  details: "details",
  location: "location",
  links: "links",
  allDay: "all_day",
  startDate: "start_date",
  endDate: "end_date",
  startAt: "start_at",
  endAt: "end_at",
  timezoneName: "timezone_name",
  recurrence: "recurrence",
  repeatUntil: "repeat_until",
  inCalendar: "in_calendar",
  inKanban: "in_kanban",
  inGantt: "in_gantt",
  stageId: "stage_id",
} as const;

export async function updateBoardEvent(
  rawBoardId: string,
  rawEventId: string,
  raw: BoardEventPatchInput,
): Promise<BoardEventMutation> {
  const boardId = uuid.parse(rawBoardId);
  const eventId = uuid.parse(rawEventId);
  const input = patchInput.parse(raw);
  const body: Record<string, unknown> = {
    board_revision: input.boardRevision,
    event_revision: input.eventRevision,
  };
  for (const [key, wireName] of Object.entries(patchWireNames)) {
    const value = input[key as keyof typeof patchWireNames];
    if (value !== undefined) body[wireName] = value;
  }
  if (input.reminders !== undefined) body.reminders = input.reminders;
  const result = await eventJson(
    `/boards/${boardId}/events/${eventId}`,
    mutationWire,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
  if (result.id !== eventId) throw apiContractError(result);
  return result;
}

async function lifecyclePost(
  rawBoardId: string,
  rawEventId: string,
  rawBoardRevision: number,
  rawEventRevision: number,
  action: "archive" | "restore",
  rawStageId?: string | null,
): Promise<BoardEventMutation> {
  const boardId = uuid.parse(rawBoardId);
  const eventId = uuid.parse(rawEventId);
  const boardRevision = revision.parse(rawBoardRevision);
  const eventRevision = revision.parse(rawEventRevision);
  const stageId = rawStageId == null ? null : uuid.parse(rawStageId);
  const result = await eventJson(
    `/boards/${boardId}/events/${eventId}/${action}`,
    mutationWire,
    {
      method: "POST",
      body: JSON.stringify({
        board_revision: boardRevision,
        event_revision: eventRevision,
        ...(stageId === null ? {} : { stage_id: stageId }),
      }),
    },
  );
  if (result.id !== eventId) throw apiContractError(result);
  return result;
}

export function archiveBoardEvent(
  boardId: string,
  eventId: string,
  boardRevision: number,
  eventRevision: number,
): Promise<BoardEventMutation> {
  return lifecyclePost(
    boardId,
    eventId,
    boardRevision,
    eventRevision,
    "archive",
  );
}

export function restoreBoardEvent(
  boardId: string,
  eventId: string,
  boardRevision: number,
  eventRevision: number,
  stageId?: string | null,
): Promise<BoardEventMutation> {
  return lifecyclePost(
    boardId,
    eventId,
    boardRevision,
    eventRevision,
    "restore",
    stageId,
  );
}

export async function previewBoardEventPurge(
  rawBoardId: string,
  rawEventId: string,
): Promise<LifecyclePurgePreview> {
  const boardId = uuid.parse(rawBoardId);
  const eventId = uuid.parse(rawEventId);
  const preview = await apiFetch(
    `/boards/${boardId}/events/${eventId}/purge/preview`,
    lifecyclePurgePreviewSchema,
    { method: "POST", cache: "no-store" },
  );
  assertLifecyclePurgePreviewFor(preview, "board_event", eventId);
  return preview;
}

export async function purgeBoardEvent(
  rawBoardId: string,
  rawEventId: string,
  rawInput: LifecyclePurgeInput,
): Promise<LifecyclePurgeResult> {
  const boardId = uuid.parse(rawBoardId);
  const eventId = uuid.parse(rawEventId);
  const input = lifecyclePurgeInputSchema.parse(rawInput);
  const result = await apiFetch(
    `/boards/${boardId}/events/${eventId}/purge`,
    lifecyclePurgeResultSchema,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        token: input.token,
        confirmation_name: input.confirmationName,
        password: input.password,
      }),
    },
  );
  assertLifecyclePurgeResultFor(result, "board_event", eventId);
  return result;
}

export async function listBoardEventOccurrences(
  rawBoardId: string,
  raw: BoardEventOccurrenceOptions & { signal?: AbortSignal },
): Promise<BoardEventOccurrencePage> {
  const boardId = uuid.parse(rawBoardId);
  const { signal, ...optionInput } = raw;
  const options = occurrenceOptions.parse(optionInput);
  const values: Record<string, string | number> = {
    window_start: options.windowStart,
    window_end: options.windowEnd,
    limit: options.limit,
    offset: options.offset,
  };
  if (options.search !== undefined) values.search = options.search;
  const page = await eventJson(
    `/boards/${boardId}/events/occurrences?${queryString(values)}`,
    occurrenceListWire,
    { signal },
  );
  if (page.items.some((item) => item.event.boardId !== boardId))
    throw apiContractError(page);
  return page;
}
