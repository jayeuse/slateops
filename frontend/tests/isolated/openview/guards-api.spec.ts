import { expect, test } from "@playwright/test";

import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  createModuleGuard,
  deleteModuleGuard,
  formatGuardRefusalMessage,
  getGuardRefusal,
  getModuleGuardRefusal,
  listModuleGuards,
  recordGuardWarnings,
  recordSaveErrorMessage,
  updateModuleGuard,
} from "../../../src/components/systems/openview/adapters/guards-api";
import { installSyncFetch as installFetch } from "../helpers/fake-fetch";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const deptId = "00000000-0000-4000-8000-000000000d01";
const guardId = "00000000-0000-4000-8000-000000000b01";
const guard2Id = "00000000-0000-4000-8000-000000000b02";
const remainingId = "00000000-0000-4000-8000-000000000f01";
const recordId = "00000000-0000-4000-8000-000000000c01";
const timestamp = "2026-12-06T08:00:00Z";

function wireGuard(overrides: Record<string, unknown> = {}) {
  return {
    id: guardId,
    module_id: moduleId,
    name: "Budget check",
    kind: "condition",
    severity: "refuse",
    match: "all",
    conditions: [
      {
        left: `{f:${remainingId}}`,
        operator: "<",
        right: { literal: 0 },
      },
    ],
    required_field_id: null,
    message: "Budget exceeded",
    enabled: true,
    position: 0,
    added_by_department_id: deptId,
    repair: null,
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
    ...overrides,
  };
}

test("listModuleGuards, createModuleGuard, updateModuleGuard, and deleteModuleGuard map wire contracts", async () => {
  const requests: Array<{
    url: string;
    method: string;
    headers: Headers;
    body: string | null;
  }> = [];
  let call = 0;
  const mock = installFetch((input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push({
      url,
      method,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    });
    call += 1;
    if (call === 1) {
      return Response.json({
        items: [wireGuard()],
        pagination: {
          limit: 100,
          offset: 0,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
      });
    }
    if (call === 2) {
      return Response.json(wireGuard(), { status: 201 });
    }
    if (call === 3) {
      return Response.json(
        wireGuard({
          severity: "warn",
          message: "Over budget",
          updated_at: "2026-12-06T09:00:00Z",
        }),
      );
    }
    return new Response(null, { status: 204 });
  });

  try {
    const list = await listModuleGuards(moduleId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: guardId,
      moduleId,
      name: "Budget check",
      kind: "condition",
      severity: "refuse",
      match: "all",
      requiredFieldId: null,
      message: "Budget exceeded",
      enabled: true,
      repair: null,
    });
    expect(requests[0]!.url).toContain(`/api/modules/${moduleId}/guards`);

    const created = await createModuleGuard({
      moduleId,
      name: "Budget check",
      kind: "condition",
      severity: "refuse",
      match: "all",
      conditions: [
        { left: `{f:${remainingId}}`, operator: "<", right: { literal: 0 } },
      ],
      requiredFieldId: null,
      message: "Budget exceeded",
      enabled: true,
    });
    expect(created.id).toBe(guardId);
    expect(requests[1]!.method).toBe("POST");
    expect(requests[1]!.url).toBe(`/api/modules/${moduleId}/guards`);

    const updated = await updateModuleGuard({
      guardId,
      updatedAt: timestamp,
      severity: "warn",
      message: "Over budget",
    });
    expect(updated.severity).toBe("warn");
    expect(requests[2]!.method).toBe("PATCH");
    expect(requests[2]!.url).toBe(`/api/guards/${guardId}`);
    expect(requests[2]!.headers.get("If-Match")).toBe(timestamp);

    await deleteModuleGuard(guardId);
    expect(requests[3]!.method).toBe("DELETE");
    expect(requests[3]!.url).toBe(`/api/guards/${guardId}`);
  } finally {
    mock.restore();
  }
});

test("createModuleGuard refuses mismatched module id or soft-deleted response", async () => {
  const mock = installFetch(() =>
    Response.json(wireGuard({ is_deleted: true }), { status: 201 }),
  );
  try {
    await expect(
      createModuleGuard({
        moduleId,
        name: "Budget check",
        kind: "condition",
        severity: "refuse",
        match: "all",
        conditions: [
          { left: `{f:${remainingId}}`, operator: "<", right: { literal: 0 } },
        ],
        requiredFieldId: null,
        message: "Budget exceeded",
        enabled: true,
      }),
    ).rejects.toBeInstanceOf(ApiContractError);
  } finally {
    mock.restore();
  }
});

test("AC-U12-3 parses 409 guard_refused details including combined refuse errors and warn warnings", () => {
  const err = new ApiError(
    409,
    "Refused by a guard",
    {
      code: "guard_refused",
      message: "Refused by a guard",
      errors: [
        {
          code: "guard_refused",
          guard_id: guardId,
          record_id: recordId,
          message: "Salary too high",
        },
      ],
      warnings: [
        {
          guard_id: guard2Id,
          record_id: recordId,
          message: "High salary",
        },
      ],
      truncated: false,
    },
    "guard_refused",
  );

  const parsed = getGuardRefusal(err);
  expect(parsed).toMatchObject({
    code: "guard_refused",
    errors: [{ guardId, recordId, message: "Salary too high" }],
    warnings: [{ message: "High salary" }],
    truncated: false,
  });
  expect(formatGuardRefusalMessage(err)).toBe(
    "Salary too high; Warning: High salary",
  );
  expect(recordSaveErrorMessage(err, "Fallback")).toBe(
    "Salary too high; Warning: High salary",
  );

  // Non-guard 409 keeps standard apiErrorMessage behavior
  const conflict = new ApiError(409, "Record changed", "Record changed");
  expect(getGuardRefusal(conflict)).toBeNull();
  expect(recordSaveErrorMessage(conflict, "Fallback")).toBe(
    "This item changed. Refresh it and try again.",
  );
});

test("classifies guard management refusals (403 edition_required, 409, 412, 422, 428)", () => {
  expect(
    getModuleGuardRefusal(
      new ApiError(
        403,
        "Guards are available in Office.",
        { code: "edition_required", feature: "automations" },
        "edition_required",
      ),
    ),
  ).toEqual({
    kind: "edition_required",
    message: "Guards are available in Office.",
  });

  expect(
    getModuleGuardRefusal(
      new ApiError(
        409,
        "A guard named Budget check already exists",
        {
          code: "guard_name_conflict",
          message: "A guard named Budget check already exists",
        },
        "guard_name_conflict",
      ),
    ),
  ).toEqual({
    kind: "guard_name_conflict",
    code: "guard_name_conflict",
    message: "A guard named Budget check already exists",
  });

  expect(
    getModuleGuardRefusal(
      new ApiError(
        422,
        "required_field_id must be a writable module field",
        {
          code: "guard_invalid",
          message: "required_field_id must be a writable module field",
        },
        "guard_invalid",
      ),
    ),
  ).toEqual({
    kind: "guard_invalid",
    code: "guard_invalid",
    message: "required_field_id must be a writable module field",
  });

  expect(getModuleGuardRefusal(new ApiError(412, "Guard changed"))).toEqual({
    kind: "stale_guard",
    status: 412,
    message: "Guard changed",
  });

  expect(
    getModuleGuardRefusal(
      new ApiError(
        409,
        "This field already has a status path",
        {
          code: "status_path_exists",
          message: "This field already has a status path",
        },
        "status_path_exists",
      ),
    ),
  ).toEqual({
    kind: "status_path_exists",
    code: "status_path_exists",
    message: "This field already has a status path",
  });

  expect(
    getModuleGuardRefusal(
      new ApiError(
        422,
        "Moves from (empty) cannot restrict by User fields",
        {
          code: "guard_invalid",
          message: "Moves from (empty) cannot restrict by User fields",
          reason: "start_person_field",
        },
        "guard_invalid",
      ),
    ),
  ).toEqual({
    kind: "guard_invalid",
    code: "guard_invalid",
    message: "Moves from (empty) cannot restrict by User fields",
    reason: "start_person_field",
  });
});

test("createModuleGuard and listModuleGuards map status_path wire contracts", async () => {
  const statusFieldId = "00000000-0000-4000-8000-000000000f10";
  const draftId = "00000000-0000-4000-8000-000000000101";
  const submittedId = "00000000-0000-4000-8000-000000000102";
  const approverId = "00000000-0000-4000-8000-000000000f11";
  const leadsId = "00000000-0000-4000-8000-000000000a01";
  const bodies: string[] = [];

  const statusWire = wireGuard({
    name: "Approval path",
    kind: "status_path",
    severity: "refuse",
    conditions: [],
    required_field_id: null,
    status_field_id: statusFieldId,
    moves: [
      {
        from: null,
        to: draftId,
        who: {
          group_ids: [leadsId],
          user_field_ids: [],
          except_user_field_ids: [],
        },
      },
      {
        from: draftId,
        to: submittedId,
        who: {
          group_ids: [],
          user_field_ids: [approverId],
          except_user_field_ids: [],
        },
      },
    ],
    message: "Approval path",
  });

  let call = 0;
  const mock = installFetch((_input, init) => {
    call += 1;
    if (typeof init?.body === "string") bodies.push(init.body);
    if (call === 1) {
      return Response.json(statusWire, { status: 201 });
    }
    return Response.json({
      items: [statusWire],
      pagination: {
        limit: 100,
        offset: 0,
        count: 1,
        total: 1,
        has_more: false,
        total_is_capped: false,
      },
    });
  });

  try {
    const created = await createModuleGuard({
      moduleId,
      name: "Approval path",
      kind: "status_path",
      severity: "refuse",
      match: "all",
      conditions: [],
      requiredFieldId: null,
      statusFieldId,
      moves: [
        {
          from: null,
          to: draftId,
          who: {
            groupIds: [leadsId],
            userFieldIds: [],
            exceptUserFieldIds: [],
          },
        },
        {
          from: draftId,
          to: submittedId,
          who: {
            groupIds: [],
            userFieldIds: [approverId],
            exceptUserFieldIds: [],
          },
        },
      ],
      enabled: true,
    });
    expect(JSON.parse(bodies[0]!)).toEqual({
      name: "Approval path",
      kind: "status_path",
      severity: "refuse",
      match: "all",
      conditions: [],
      required_field_id: null,
      status_field_id: statusFieldId,
      moves: [
        {
          from: null,
          to: draftId,
          who: {
            group_ids: [leadsId],
            user_field_ids: [],
            except_user_field_ids: [],
          },
        },
        {
          from: draftId,
          to: submittedId,
          who: {
            group_ids: [],
            user_field_ids: [approverId],
            except_user_field_ids: [],
          },
        },
      ],
      enabled: true,
    });
    expect(created.statusFieldId).toBe(statusFieldId);
    expect(created.moves).toHaveLength(2);
    expect(created.moves?.[1]?.who.userFieldIds).toEqual([approverId]);

    const listed = await listModuleGuards(moduleId);
    expect(listed[0]?.kind).toBe("status_path");
    expect(listed[0]?.moves?.[0]?.who.groupIds).toEqual([leadsId]);
  } finally {
    mock.restore();
  }
});

test("AC-U12-4 normalizes guardWarnings from both camelCase and wire snake_case shapes", () => {
  expect(
    recordGuardWarnings({
      guardWarnings: [
        { guardId, recordId, message: "Budget exceeded" },
        { guard_id: guardId, record_id: recordId, message: "Over cap" },
        { invalid: true },
      ],
    }),
  ).toEqual([
    { guardId, recordId, message: "Budget exceeded" },
    { guardId, recordId, message: "Over cap" },
  ]);
});
