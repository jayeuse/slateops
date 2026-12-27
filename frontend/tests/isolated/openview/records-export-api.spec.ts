import { expect, test } from "@playwright/test";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  exportOpenViewRecords,
  type RecordsExportOptions,
} from "../../../src/components/systems/openview/adapters/records-export-api";
import { sessionRecheckEvent } from "../../../src/lib/auth-api";
import { exportWorksheet } from "../../../src/components/systems/openview/adapters/worksheets-api";
import { emptyQuery } from "../../helpers/query-definitions";

const moduleId = "00000000-0000-4000-8000-000000000401";
const viewId = "00000000-0000-4000-8000-000000000402";
const requestId = "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c";
const csv = "Equipment name\r\nCompressor\r\n";
const attachmentHeaders = {
  "Content-Disposition":
    'attachment; filename="Equipment-register-2026-09-20.csv"',
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

type Reply = {
  status?: number;
  body?: string | Uint8Array<ArrayBuffer>;
  contentType?: string;
  headers?: Record<string, string>;
};

const options: RecordsExportOptions = {
  moduleId,
  viewId,
  definition: emptyQuery(),
  includeRecordId: true,
  format: "csv",
};

const exports = {
  records: (signal: AbortSignal) => exportOpenViewRecords(options, signal),
  sheet: (signal: AbortSignal) => exportWorksheet(viewId, "csv", signal),
};

function exportWith(
  reply: Reply,
  source: keyof typeof exports = "records",
  signal = new AbortController().signal,
) {
  const original = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(reply.body ?? csv, {
        status: reply.status ?? 200,
        headers: {
          "Content-Type": reply.contentType ?? "text/csv; charset=utf-8",
          ...(reply.headers ?? attachmentHeaders),
        },
      }),
    )) as typeof fetch;
  return exports[source](signal).finally(() => {
    globalThis.fetch = original;
  });
}

test("a complete CSV export reply is returned as an attachment", async () => {
  const file = await exportWith({});
  expect(file.filename).toBe("Equipment-register-2026-09-20.csv");
  expect(await file.blob.text()).toBe(csv);
});

// The http journey keeps "wrong MIME" for the dialog's Retry; every reply
// below is refused by the adapter before any file reaches the browser.
for (const invalid of [
  { name: "wrong status", reply: { status: 201 } },
  { name: "wrong MIME", reply: { contentType: "text/html" } },
  {
    name: "missing attachment",
    reply: {
      headers: { ...attachmentHeaders, "Content-Disposition": "inline" },
    },
  },
  {
    name: "unsafe filename",
    reply: {
      headers: {
        ...attachmentHeaders,
        "Content-Disposition": 'attachment; filename="../private.csv"',
      },
    },
  },
  {
    name: "wrong extension",
    reply: {
      headers: {
        ...attachmentHeaders,
        "Content-Disposition": 'attachment; filename="records.xlsx"',
      },
    },
  },
  {
    name: "cacheable response",
    reply: { headers: { ...attachmentHeaders, "Cache-Control": "public" } },
  },
  {
    name: "sniffable response",
    reply: {
      headers: { ...attachmentHeaders, "X-Content-Type-Options": "sniff" },
    },
  },
  {
    name: "oversized bytes",
    reply: { body: new Uint8Array(8 * 1024 * 1024 + 1).fill(65) },
  },
] satisfies { name: string; reply: Reply }[]) {
  test(`an export reply with ${invalid.name} is refused as a contract error`, async () => {
    await expect(exportWith(invalid.reply)).rejects.toBeInstanceOf(
      ApiContractError,
    );
    await expect(exportWith(invalid.reply, "sheet")).rejects.toBeInstanceOf(
      ApiContractError,
    );
  });
}

for (const source of ["records", "sheet"] as const)
  test(`a refused ${source} export keeps its status, code and reference, never the server's words`, async () => {
    const error = await exportWith(
      {
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          detail: { code: "export_limit_exceeded", message: "Private words" },
        }),
        headers: { "X-Request-ID": requestId },
      },
      source,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      code: "export_limit_exceeded",
      requestId,
      message: "Export could not be downloaded.",
    });
  });

for (const row of [
  { code: "mfa_required", cancelled: false, rechecks: 1 },
  { code: "mfa_required", cancelled: true, rechecks: 0 },
  { code: "export_limit_exceeded", cancelled: false, rechecks: 0 },
])
  for (const source of ["records", "sheet"] as const)
    test(`a ${source} export refused with ${row.code}${row.cancelled ? " after a cancel" : ""} rechecks the session ${row.rechecks} times`, async () => {
      const target = new EventTarget();
      let rechecks = 0;
      target.addEventListener(sessionRecheckEvent, () => (rechecks += 1));
      const original = Object.getOwnPropertyDescriptor(globalThis, "window");
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: target,
      });
      const controller = new AbortController();
      try {
        const refused = exportWith(
          {
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({ detail: { code: row.code } }),
          },
          source,
          controller.signal,
        );
        if (row.cancelled) controller.abort();
        await expect(refused).rejects.toMatchObject({ status: 403 });
        await Promise.resolve();
        expect(rechecks).toBe(row.rechecks);
      } finally {
        if (original) Object.defineProperty(globalThis, "window", original);
        else Reflect.deleteProperty(globalThis, "window");
      }
    });
