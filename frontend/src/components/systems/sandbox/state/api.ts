import { z } from "zod";
import {
  ApiError,
  apiFetch,
  apiRequest,
  keepRequestId,
  apiContractError,
} from "@/lib/api";
import {
  trackSandboxHistoryList,
  trackSandboxHistoryVersion,
} from "./sandbox-history-access";
import {
  parseSandboxDocumentForApi,
  SANDBOX_DOCUMENT_SCHEMA_VERSION,
  type SandboxDocument,
} from "../domain/document";
import { parseSandboxExportDocument } from "../domain/document-parser";

export type SandboxValidationIssue = {
  code: string;
  message: string;
  targetId: string | null;
};

export type SandboxDocumentResponse = {
  document: SandboxDocument;
  revision: number;
  contentHash: string;
  byteCount: number;
  issues: SandboxValidationIssue[];
  latestPublishedVersion: SandboxPublishedVersion | null;
  publishedHash: string | null;
  hasUnpublishedChanges?: boolean;
};

export type SandboxPublishedVersion = {
  id: string;
  sequence: number;
  label: string;
  createdAt: string;
};

export type SandboxVersionKind = "checkpoint" | "published" | "imported";

export type SandboxVersion = {
  id: string;
  sequence: number;
  kind: SandboxVersionKind;
  label: string;
  note: string | null;
  sourceDocumentRevision: number;
  sourceVersionId: string | null;
  contentHash: string;
  byteCount: number;
  metadataRevision: number;
  createdAt: string;
  performedBy: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
};

export type SandboxVersionDetail = SandboxVersion & {
  document: SandboxDocument;
};

export type SandboxVersionPage = {
  items: SandboxVersion[];
  limit: number;
  offset: number;
  count: number;
  total: number;
  hasMore: boolean;
  mutableCount: number;
  versionCap: number;
};

export type SandboxExport = {
  document: SandboxDocument;
  filename: string;
};

type RequestOptions = { signal?: AbortSignal };
type RevisionRequest = RequestOptions & { expectedRevision: number };
type VersionMetadataUpdate =
  | { label: string; note?: string | null }
  | { label?: undefined; note: string | null };

const defaultExportFilename = "slateops-sandbox.json";
export const SANDBOX_REQUEST_BODY_LIMIT_BYTES = 5 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const sandboxDocumentSchema = z.unknown().transform((value, context) => {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== SANDBOX_DOCUMENT_SCHEMA_VERSION
  ) {
    context.addIssue({
      code: "custom",
      message: `Sandbox document must use schema version ${SANDBOX_DOCUMENT_SCHEMA_VERSION}`,
    });
    return z.NEVER;
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    context.addIssue({
      code: "custom",
      message: "Sandbox document is invalid",
    });
    return z.NEVER;
  }
  const parsed = parseSandboxDocumentForApi(serialized);
  if (!parsed.ok) {
    context.addIssue({
      code: "custom",
      message: "Sandbox document is invalid",
    });
    return z.NEVER;
  }
  return parsed.document;
});

const issueSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string().min(1),
  targetId: z.string().min(1).nullable(),
});

const publishedVersionSchema = z
  .object({
    id: z.string().uuid(),
    label: z.string().min(1).max(80),
    sequence: z.number().int().positive(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .passthrough();

const documentResponseSchema = z.strictObject({
  document: sandboxDocumentSchema,
  revision: z.number().int().positive(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  byteCount: z.number().int().nonnegative(),
  issues: z.array(issueSchema),
  latestPublishedVersion: publishedVersionSchema.nullable(),
  publishedHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .nullable(),
  hasUnpublishedChanges: z.boolean().optional(),
});

export type SandboxPublicationChange = {
  /**
   * `group` to `channel` are a department's setup items (BE-SD2). Their
   * `sandboxId` is `<department sandboxId>#<role>`, `#board` for the Board.
   */
  kind:
    | "department"
    | "group"
    | "dashboard"
    | "board"
    | "category"
    | "channel"
    | "module"
    | "field"
    | "relationship"
    | "calculated_field"
    | "guard"
    | "automation";
  action: "create" | "update" | "close" | "reopen" | "needs_repair";
  sandboxId: string;
  label: string;
};
export type SandboxPublicationBlocker = {
  code: string;
  message: string;
  targetId?: string;
};

export type SandboxPublicationPreview = {
  previewToken: string;
  impactDigest: string;
  documentRevision: number;
  documentHash: string;
  expiresAt: string;
  changes: SandboxPublicationChange[];
  counts: {
    departments: number;
    groups: number;
    dashboards: number;
    boards: number;
    categories: number;
    channels: number;
    modules: number;
    fields: number;
    relationships: number;
  };
  warnings: string[];
  blockers: SandboxPublicationBlocker[];
};

export type SandboxPublicationRequest = {
  expectedRevision: number;
  previewToken: string;
  impactDigest: string;
  password: string;
  note?: string;
};

export type SandboxPublication = {
  id: string;
  version: { id: string; sequence: number; kind: "published"; label: string };
  documentRevision: number;
  documentHash: string;
  impactDigest: string;
  publishedAt: string;
};

const publicationChangeSchema: z.ZodType<SandboxPublicationChange> =
  z.strictObject({
    kind: z.enum([
      "department",
      "group",
      "dashboard",
      "board",
      "category",
      "channel",
      "module",
      "field",
      "relationship",
      "calculated_field",
      "guard",
      "automation",
    ]),
    action: z.enum(["create", "update", "close", "reopen", "needs_repair"]),
    sandboxId: z.string().min(1),
    // "<150-character department name> managers · manage" (BE-SD2).
    label: z.string().min(1).max(200),
  });
const publicationBlockerSchema: z.ZodType<SandboxPublicationBlocker> =
  z.strictObject({
    code: z.string().min(1),
    message: z.string().min(1),
    targetId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .transform((value) => value ?? undefined),
  });
const publicationPreviewSchema: z.ZodType<SandboxPublicationPreview> =
  z.strictObject({
    previewToken: z.string().min(1),
    impactDigest: z.string().min(1),
    documentRevision: z.number().int().positive(),
    documentHash: z.string().regex(/^[a-f0-9]{64}$/i),
    expiresAt: z.string().datetime({ offset: true }),
    changes: z.array(publicationChangeSchema),
    counts: z.strictObject({
      departments: z.number().int().nonnegative(),
      groups: z.number().int().nonnegative(),
      dashboards: z.number().int().nonnegative(),
      boards: z.number().int().nonnegative(),
      categories: z.number().int().nonnegative(),
      channels: z.number().int().nonnegative(),
      modules: z.number().int().nonnegative(),
      fields: z.number().int().nonnegative(),
      relationships: z.number().int().nonnegative(),
    }),
    warnings: z.array(z.string().min(1)),
    blockers: z.array(publicationBlockerSchema),
  });
const publicationSchema: z.ZodType<SandboxPublication> = z
  .object({
    id: z.string().uuid(),
    version: z.strictObject({
      id: z.string().uuid(),
      sequence: z.number().int().positive(),
      kind: z.literal("published"),
      label: z.string().min(1).max(80),
    }),
    documentRevision: z.number().int().positive(),
    documentHash: z.string().regex(/^[a-f0-9]{64}$/i),
    impactDigest: z.string().regex(/^[a-f0-9]{64}$/i),
    publishedAt: z.string().datetime({ offset: true }),
  })
  .passthrough();

const versionSchema = z.strictObject({
  id: z.string().uuid(),
  sequence: z.number().int().positive(),
  kind: z.enum(["checkpoint", "published", "imported"]),
  label: z.string().min(1).max(80),
  note: z.string().max(1_000).nullable(),
  sourceDocumentRevision: z.number().int().positive(),
  sourceVersionId: z.string().uuid().nullable(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  byteCount: z.number().int().nonnegative(),
  metadataRevision: z.number().int().positive(),
  createdAt: z.string().datetime({ offset: true }),
  performedBy: z.string().uuid().nullable(),
  isDeleted: z.boolean(),
  deletedAt: z.string().datetime({ offset: true }).nullable(),
});

const versionDetailSchema = versionSchema.extend({
  document: sandboxDocumentSchema,
});

const versionPageSchema = z.strictObject({
  items: z.array(versionSchema),
  limit: z.number().int().positive().max(100),
  offset: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  mutableCount: z.number().int().nonnegative(),
  versionCap: z.literal(50),
});

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

export function encodeSandboxRequestBody(value: unknown): string {
  const body = jsonBody(value);
  if (
    new TextEncoder().encode(body).byteLength > SANDBOX_REQUEST_BODY_LIMIT_BYTES
  )
    throw new RangeError(
      "Sandbox document request exceeds the 5 MiB limit. Reduce the document or its version history before saving or importing.",
    );
  return body;
}

function versionPath(versionId: string): string {
  return `/sandbox/versions/${encodeURIComponent(versionId)}`;
}

function documentRequest(
  path: string,
  init: RequestInit & RequestOptions = {},
): Promise<SandboxDocumentResponse> {
  return apiFetch(path, documentResponseSchema, init);
}

function versionRequest(
  path: string,
  init: RequestInit & RequestOptions = {},
): Promise<SandboxVersionDetail> {
  return apiFetch(path, versionDetailSchema, init);
}

export function loadSandboxDocument(
  options: RequestOptions = {},
): Promise<SandboxDocumentResponse> {
  return documentRequest("/sandbox/document", {
    cache: "no-store",
    signal: options.signal,
  });
}

export function replaceSandboxDocument(
  request: RevisionRequest & { document: SandboxDocument },
): Promise<SandboxDocumentResponse> {
  return documentRequest("/sandbox/document", {
    method: "PUT",
    body: encodeSandboxRequestBody({
      expectedRevision: request.expectedRevision,
      document: request.document,
    }),
    signal: request.signal,
  });
}

export function createSandboxPublicationPreview(
  request: RevisionRequest,
): Promise<SandboxPublicationPreview> {
  return apiFetch("/sandbox/publication-previews", publicationPreviewSchema, {
    method: "POST",
    body: jsonBody({ expectedRevision: request.expectedRevision }),
    signal: request.signal,
  });
}

export function publishSandbox(
  request: SandboxPublicationRequest &
    RequestOptions & { idempotencyKey: string },
): Promise<SandboxPublication> {
  if (!request.idempotencyKey.trim())
    throw new RangeError("An idempotency key is required to publish");
  return apiFetch("/sandbox/publications", publicationSchema, {
    method: "POST",
    headers: { "Idempotency-Key": request.idempotencyKey },
    body: jsonBody({
      expectedRevision: request.expectedRevision,
      previewToken: request.previewToken,
      impactDigest: request.impactDigest,
      password: request.password,
      ...(request.note?.trim() ? { note: request.note.trim() } : {}),
    }),
    signal: request.signal,
  });
}

/**
 * The blockers of a publish refused as `publication_blocked` (409), such as a
 * group name taken after the review (SD-C7); null for any other refusal or a
 * body that does not match the contract.
 */
export function publicationRefusalBlockers(
  error: unknown,
): SandboxPublicationBlocker[] | null {
  if (
    !(error instanceof ApiError) ||
    error.status !== 409 ||
    error.code !== "publication_blocked" ||
    typeof error.details !== "object" ||
    error.details === null ||
    !("blockers" in error.details)
  )
    return null;
  const parsed = z
    .array(publicationBlockerSchema)
    .min(1)
    .safeParse(error.details.blockers);
  return parsed.success ? parsed.data : null;
}

export type SandboxVersionListOptions = RequestOptions & {
  limit?: number;
  offset?: number;
  search?: string;
  kind?: SandboxVersionKind;
};

export async function listSandboxVersions(
  options: SandboxVersionListOptions = {},
): Promise<SandboxVersionPage> {
  const request = z
    .object({
      limit: z.number().int().min(1).max(100).default(20),
      offset: z.number().int().min(0).default(0),
      search: z.string().trim().max(100).optional(),
      kind: z.enum(["checkpoint", "published", "imported"]).optional(),
    })
    .parse(options);
  const query = new URLSearchParams({
    limit: String(request.limit),
    offset: String(request.offset),
  });
  if (request.search) query.set("search", request.search);
  if (request.kind) query.set("kind", request.kind);
  return trackSandboxHistoryList(async () => {
    const page = await apiFetch(
      `/sandbox/versions?${query}`,
      versionPageSchema,
      {
        cache: "no-store",
        signal: options.signal,
      },
    );
    if (
      page.limit !== request.limit ||
      page.offset !== request.offset ||
      page.count !== page.items.length ||
      page.count > page.limit ||
      (page.count > 0 && page.offset + page.count > page.total) ||
      page.hasMore !== page.offset + page.count < page.total ||
      (page.hasMore && page.count === 0) ||
      new Set(page.items.map((item) => item.id)).size !== page.count
    )
      throw apiContractError(page);
    return page;
  });
}

export function getSandboxVersion(
  versionId: string,
  options: RequestOptions = {},
): Promise<SandboxVersionDetail> {
  return trackSandboxHistoryVersion(versionId, () =>
    versionRequest(versionPath(versionId), {
      cache: "no-store",
      signal: options.signal,
    }),
  );
}

/** Cached History selections need metadata; full comparison documents stay local. */
export async function getSandboxVersionMetadata(
  versionId: string,
  options: RequestOptions = {},
): Promise<SandboxVersion> {
  const detail = await getSandboxVersion(versionId, options);
  return versionSchema.parse(
    Object.fromEntries(
      Object.entries(detail).filter(([name]) => name !== "document"),
    ),
  );
}

export function createSandboxVersion(
  request: RevisionRequest & {
    kind: Extract<SandboxVersionKind, "checkpoint">;
    label: string;
    note?: string | null;
  },
): Promise<SandboxVersionDetail> {
  return versionRequest("/sandbox/versions", {
    method: "POST",
    body: jsonBody({
      expectedRevision: request.expectedRevision,
      kind: request.kind,
      label: request.label,
      ...(request.note === undefined ? {} : { note: request.note }),
    }),
    signal: request.signal,
  });
}

export function pruneSandboxVersions(
  request: RevisionRequest,
): Promise<{ deletedCount: number }> {
  return apiFetch(
    "/sandbox/versions/prune",
    z.strictObject({ deletedCount: z.number().int().nonnegative() }),
    {
      method: "POST",
      cache: "no-store",
      body: jsonBody({ expectedRevision: request.expectedRevision }),
      signal: request.signal,
    },
  );
}

export function updateSandboxVersion(
  request: RevisionRequest & { versionId: string } & VersionMetadataUpdate,
): Promise<SandboxVersionDetail> {
  const payload = {
    expectedRevision: request.expectedRevision,
    ...(request.label === undefined ? {} : { label: request.label }),
    ...(request.note === undefined ? {} : { note: request.note }),
  };
  return versionRequest(versionPath(request.versionId), {
    method: "PATCH",
    body: jsonBody(payload),
    signal: request.signal,
  });
}

export async function deleteSandboxVersion(
  request: RevisionRequest & { versionId: string },
): Promise<void> {
  await apiFetch(versionPath(request.versionId), z.null(), {
    method: "DELETE",
    body: jsonBody({ expectedRevision: request.expectedRevision }),
    signal: request.signal,
  });
}

export function restoreSandboxVersion(
  request: RevisionRequest & { versionId: string },
): Promise<SandboxDocumentResponse> {
  return documentRequest(`${versionPath(request.versionId)}/restorations`, {
    method: "POST",
    body: jsonBody({ expectedRevision: request.expectedRevision }),
    signal: request.signal,
  });
}

export function importSandboxBundle(
  request: RevisionRequest & { bundle: SandboxDocument },
): Promise<SandboxDocumentResponse> {
  return documentRequest("/sandbox/imports", {
    method: "POST",
    body: encodeSandboxRequestBody({
      expectedRevision: request.expectedRevision,
      bundle: request.bundle,
    }),
    signal: request.signal,
  });
}

function exportFilename(response: Response): string {
  const header = response.headers.get("Content-Disposition");
  const match = header?.match(/filename="([^"\\/\r\n]+)"/i);
  return match?.[1] || defaultExportFilename;
}

async function throwExportError(response: Response): Promise<never> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // An API error may be an empty response. Preserve a safe generic message.
  }
  const detail =
    isRecord(body) && "detail" in body
      ? body.detail
      : "Request could not be completed";
  const detailObject = isRecord(detail) ? detail : null;
  const message =
    typeof detail === "string"
      ? detail
      : typeof detailObject?.message === "string"
        ? detailObject.message
        : "Request could not be completed";
  const code =
    typeof detailObject?.code === "string" ? detailObject.code : undefined;
  throw keepRequestId(
    new ApiError(response.status, message, detail, code),
    response,
  );
}

export async function exportSandboxBundle(
  options: RequestOptions & { includeVersions?: boolean } = {},
): Promise<SandboxExport> {
  const includeVersions = options.includeVersions ?? false;
  const response = await apiRequest(
    `/sandbox/export?includeVersions=${String(includeVersions)}`,
    { cache: "no-store", signal: options.signal },
  );
  if (!response.ok) await throwExportError(response);
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw apiContractError(response);
  }
  const parsed = parseSandboxExportDocument(text);
  if (!parsed.ok) throw apiContractError(response);
  return { document: parsed.document, filename: exportFilename(response) };
}
