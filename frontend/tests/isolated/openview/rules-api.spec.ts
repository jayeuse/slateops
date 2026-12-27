import { expect, test } from "@playwright/test";

import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  createModuleAutomation,
  deleteModuleAutomation,
  getModuleAutomation,
  getModuleAutomationRefusal,
  isAutomationTrialUnavailableError,
  listAutomationRuns,
  listAutomationTargets,
  listDepartmentAutomations,
  listModuleAutomations,
  tryModuleAutomation,
  updateModuleAutomation,
} from "../../../src/components/systems/openview/adapters/rules-api";
import { installSyncFetch as installFetch } from "../helpers/fake-fetch";
import { wirePagination } from "../../helpers/pagination";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const deptId = "00000000-0000-4000-8000-000000000d01";
const targetModuleId = "00000000-0000-4000-8000-000000000a02";
const automationId = "00000000-0000-4000-8000-000000000b01";
const runId = "00000000-0000-4000-8000-000000000c01";
const recordId = "00000000-0000-4000-8000-000000000c02";
const fieldId = "00000000-0000-4000-8000-000000000f01";
const linkFieldId = "00000000-0000-4000-8000-000000000f02";
const targetFieldId = "00000000-0000-4000-8000-000000000f03";
const channelId = "00000000-0000-4000-8000-000000000e01";
const boardId = "00000000-0000-4000-8000-000000000e02";
const stageId = "00000000-0000-4000-8000-000000000e03";
const groupId = "00000000-0000-4000-8000-000000000e04";
const userId = "00000000-0000-4000-8000-000000000e05";
const timestamp = "2026-12-06T08:00:00Z";

function wireAutomation(overrides: Record<string, unknown> = {}) {
  return {
    id: automationId,
    module_id: moduleId,
    module_name: "Paylist",
    name: "Create disbursement",
    enabled: false,
    enabled_by: null,
    when_kind: "threshold-crossed",
    when_field_id: fieldId,
    when_condition: {
      left: `{f:${fieldId}}`,
      operator: "=",
      right: { literal: "opt-approved" },
    },
    match: "all",
    conditions: [],
    actions: [
      {
        kind: "create_record",
        module_id: targetModuleId,
        link_field_id: linkFieldId,
        values: [{ field_id: targetFieldId, value: { copy: fieldId } }],
      },
    ],
    repair: null,
    position: 0,
    last_run: { state: "succeeded", created_at: timestamp },
    created_at: timestamp,
    updated_at: timestamp,
    performed_by: userId,
    ...overrides,
  };
}

test("list, get, create, update (If-Match), and delete module automations map OpenAPI wire contracts", async () => {
  const requests: Array<{
    url: string;
    method: string;
    headers: Headers;
    body: string | null;
  }> = [];
  let step = 0;
  const mock = installFetch((input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push({
      url,
      method,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    });
    step += 1;
    if (step === 1) {
      return Response.json({
        items: [wireAutomation()],
        pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      });
    }
    if (step === 2) {
      return Response.json(wireAutomation());
    }
    if (step === 3) {
      return Response.json(wireAutomation(), { status: 201 });
    }
    if (step === 4) {
      return Response.json(
        wireAutomation({
          enabled: true,
          enabled_by: userId,
          updated_at: "2026-12-06T09:00:00Z",
        }),
      );
    }
    return new Response(null, { status: 204 });
  });

  try {
    const page = await listModuleAutomations(moduleId, {
      limit: 25,
      offset: 0,
      sortBy: "position",
      sortOrder: "asc",
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: automationId,
      moduleId,
      moduleName: "Paylist",
      name: "Create disbursement",
      enabled: false,
      whenKind: "threshold-crossed",
      whenFieldId: fieldId,
      lastRun: { state: "succeeded", createdAt: timestamp },
    });
    expect(requests[0]!.url).toContain(`/api/modules/${moduleId}/automations?`);
    expect(requests[0]!.url).toContain("sort_by=position");
    expect(requests[0]!.url).toContain("sort_order=asc");

    const single = await getModuleAutomation(automationId);
    expect(single.id).toBe(automationId);
    expect(requests[1]!.url).toBe(`/api/automations/${automationId}`);

    const created = await createModuleAutomation({
      moduleId,
      name: "Create disbursement",
      whenKind: "threshold-crossed",
      whenFieldId: fieldId,
      whenCondition: {
        left: `{f:${fieldId}}`,
        operator: "=",
        right: { literal: "opt-approved" },
      },
      match: "all",
      conditions: [],
      actions: [
        {
          kind: "create_record",
          moduleId: targetModuleId,
          linkFieldId,
          values: [{ fieldId: targetFieldId, value: { copy: fieldId } }],
        },
      ],
    });
    expect(created.enabled).toBe(false);
    expect(requests[2]!.method).toBe("POST");
    expect(requests[2]!.url).toBe(`/api/modules/${moduleId}/automations`);
    expect(JSON.parse(requests[2]!.body!)).not.toHaveProperty("enabled");

    const updated = await updateModuleAutomation({
      automationId,
      updatedAt: timestamp,
      enabled: true,
    });
    expect(updated.enabled).toBe(true);
    expect(requests[3]!.method).toBe("PATCH");
    expect(requests[3]!.url).toBe(`/api/automations/${automationId}`);
    expect(requests[3]!.headers.get("If-Match")).toBe(timestamp);

    await deleteModuleAutomation(automationId);
    expect(requests[4]!.method).toBe("DELETE");
    expect(requests[4]!.url).toBe(`/api/automations/${automationId}`);
  } finally {
    mock.restore();
  }
});

test("lists automation runs, department automations, and module targets", async () => {
  const requests: string[] = [];
  let step = 0;
  const mock = installFetch((input) => {
    requests.push(typeof input === "string" ? input : input.toString());
    step += 1;
    if (step === 1) {
      return Response.json({
        items: [
          {
            id: runId,
            created_at: timestamp,
            record_id: recordId,
            record_title: "March payroll",
            state: "stopped_loop",
            message: "Stopped: loop (10 steps)",
            summary: [{ index: 0, kind: "set_field", outcome: "skipped" }],
            posts: [{ state: "failed", failure: "poster_cannot_post" }],
          },
        ],
        pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      });
    }
    if (step === 2) {
      return Response.json({
        items: [wireAutomation()],
        pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      });
    }
    return Response.json({
      modules: [
        {
          id: targetModuleId,
          name: "Disbursement",
          fields: [
            {
              id: targetFieldId,
              name: "Amount",
              type: "decimal",
              required: true,
              options: null,
            },
          ],
          links_to_this: [
            {
              id: linkFieldId,
              name: "Paylist",
              multiple_targets: false,
              multiple_sources: true,
            },
          ],
        },
      ],
      channels: [{ id: channelId, name: "payroll" }],
      board: { id: boardId, stages: [{ id: stageId, name: "To do" }] },
      groups: [{ id: groupId, name: "Payroll" }],
      people: [{ id: userId, name: "Mara" }],
    });
  });

  try {
    const runs = await listAutomationRuns(automationId, {
      state: "stopped_loop",
    });
    expect(runs.items[0]).toEqual({
      id: runId,
      createdAt: timestamp,
      recordId,
      recordTitle: "March payroll",
      state: "stopped_loop",
      message: "Stopped: loop (10 steps)",
      summary: [{ index: 0, kind: "set_field", outcome: "skipped" }],
      posts: [{ state: "failed", failure: "poster_cannot_post" }],
    });
    expect(requests[0]).toContain(`/api/automations/${automationId}/runs?`);
    expect(requests[0]).toContain("state=stopped_loop");

    const deptRules = await listDepartmentAutomations(deptId, {
      sortBy: "module",
    });
    expect(deptRules.items).toHaveLength(1);
    expect(requests[1]).toContain(`/api/departments/${deptId}/automations?`);
    expect(requests[1]).toContain("sort_by=module");

    const targets = await listAutomationTargets(moduleId);
    expect(targets).toEqual({
      modules: [
        {
          id: targetModuleId,
          name: "Disbursement",
          fields: [
            {
              id: targetFieldId,
              name: "Amount",
              type: "decimal",
              required: true,
              options: null,
            },
          ],
          linksToThis: [
            {
              id: linkFieldId,
              name: "Paylist",
              multipleTargets: false,
              multipleSources: true,
            },
          ],
        },
      ],
      channels: [{ id: channelId, name: "payroll" }],
      board: { id: boardId, stages: [{ id: stageId, name: "To do" }] },
      groups: [{ id: groupId, name: "Payroll" }],
      people: [{ id: userId, name: "Mara" }],
    });
    expect(requests[2]).toBe(`/api/modules/${moduleId}/automation-targets`);
  } finally {
    mock.restore();
  }
});

test("rejects create responses that return enabled true or mismatched module id", async () => {
  const mock = installFetch(() =>
    Response.json(wireAutomation({ enabled: true }), { status: 201 }),
  );
  try {
    await expect(
      createModuleAutomation({
        moduleId,
        name: "Notify",
        whenKind: "record-created",
        whenFieldId: null,
        whenCondition: null,
        match: "all",
        conditions: [],
        actions: [
          {
            kind: "notify",
            userIds: [userId],
            groupIds: [],
            userFieldIds: [],
            message: "Created",
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ApiContractError);
  } finally {
    mock.restore();
  }
});

test("classifies 403 edition_required, 409 conflicts, 412, 422 automation_invalid, and 428 refusals", () => {
  expect(
    getModuleAutomationRefusal(
      new ApiError(
        403,
        "Automations are available in Office.",
        { code: "edition_required", feature: "automations" },
        "edition_required",
      ),
    ),
  ).toEqual({
    kind: "edition_required",
    message: "Automations are available in Office.",
  });

  for (const code of [
    "name_conflict",
    "limit_reached",
    "automation_needs_repair",
    "poster_cannot_post",
  ] as const) {
    expect(
      getModuleAutomationRefusal(
        new ApiError(409, "Conflict", { code, message: "Conflict" }, code),
      ),
    ).toEqual({ kind: code, code, message: "Conflict" });
  }

  expect(
    getModuleAutomationRefusal(
      new ApiError(
        422,
        "Target field is not writable",
        {
          code: "automation_invalid",
          message: "Target field is not writable",
          path: "actions[0].field_id",
          reason: "target_not_writable",
        },
        "automation_invalid",
      ),
    ),
  ).toEqual({
    kind: "automation_invalid",
    code: "automation_invalid",
    message: "Target field is not writable",
    path: "actions[0].field_id",
    reason: "target_not_writable",
  });

  expect(
    getModuleAutomationRefusal(new ApiError(412, "Automation changed")),
  ).toEqual({
    kind: "stale_automation",
    status: 412,
    message: "Automation changed",
  });

  expect(
    getModuleAutomationRefusal(new ApiError(428, "If-Match required")),
  ).toEqual({
    kind: "missing_precondition",
    status: 428,
    message: "If-Match required",
  });
});

test("AC-12 tryModuleAutomation posts draft and recordId and parses planned effects and refusals", async () => {
  const requests: Array<{ url: string; method: string; body: string | null }> =
    [];
  const mock = installFetch((input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    requests.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
    });
    return Response.json({
      when: "not_evaluated",
      conditions_met: true,
      conditions: [{ index: 0, met: true, left_value: "Approved" }],
      actions: [
        {
          index: 0,
          kind: "set_field",
          field_id: fieldId,
          from: "1200",
          to: "180",
        },
        {
          index: 1,
          kind: "create_record",
          module_id: targetModuleId,
          values: { [targetFieldId]: "1020" },
          link_field_id: linkFieldId,
        },
        {
          index: 2,
          kind: "notify",
          recipient_count: 1,
          recipients: [{ id: userId, name: "Mara" }],
          message: "Paylist approved",
        },
        {
          index: 3,
          kind: "post",
          channel_name: "payroll",
          message: "Automation: Notify — Paylist approved",
        },
        {
          index: 4,
          kind: "board_card",
          stage_name: "To do",
          title: "Release payroll",
        },
      ],
      refusals: [
        {
          index: 3,
          code: "outside_department",
          message: "Channel is outside the department",
        },
      ],
      guards_note: "Guards run when the rule runs.",
    });
  });

  try {
    const result = await tryModuleAutomation({
      moduleId,
      recordId,
      automation: {
        name: "Paylist trial",
        whenKind: "record-created",
        whenFieldId: null,
        whenCondition: null,
        match: "all",
        conditions: [
          {
            left: `{f:${fieldId}}`,
            operator: "=",
            right: { literal: "Approved" },
          },
        ],
        actions: [{ kind: "set_field", fieldId, value: { literal: "180" } }],
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url).toBe(`/api/modules/${moduleId}/automation-trials`);
    expect(JSON.parse(requests[0]!.body!)).toMatchObject({
      record_id: recordId,
      automation: {
        name: "Paylist trial",
        when_kind: "record-created",
      },
    });
    expect(result).toEqual({
      when: "not_evaluated",
      conditionsMet: true,
      conditions: [{ index: 0, met: true, leftValue: "Approved" }],
      actions: [
        {
          index: 0,
          kind: "set_field",
          fieldId,
          from: "1200",
          to: "180",
        },
        {
          index: 1,
          kind: "create_record",
          moduleId: targetModuleId,
          values: { [targetFieldId]: "1020" },
          linkFieldId,
        },
        {
          index: 2,
          kind: "notify",
          recipientCount: 1,
          recipients: [{ id: userId, name: "Mara" }],
          message: "Paylist approved",
        },
        {
          index: 3,
          kind: "post",
          channelName: "payroll",
          message: "Automation: Notify — Paylist approved",
        },
        {
          index: 4,
          kind: "board_card",
          stageName: "To do",
          title: "Release payroll",
          description: null,
        },
      ],
      refusals: [
        {
          index: 3,
          code: "outside_department",
          message: "Channel is outside the department",
        },
      ],
      guardsNote: "Guards run when the rule runs.",
    });

    expect(
      isAutomationTrialUnavailableError(new ApiError(404, "Not Found")),
    ).toBe(true);
    expect(
      isAutomationTrialUnavailableError(new ApiError(422, "Invalid")),
    ).toBe(false);
  } finally {
    mock.restore();
  }
});

test("maps CO-3 who conditions, trial who_as, and trial no_person reason across wire contracts", async () => {
  const requests: Array<{ url: string; body: string | null }> = [];
  let step = 0;
  const mock = installFetch((input, init) => {
    step += 1;
    requests.push({
      url: typeof input === "string" ? input : input.toString(),
      body: typeof init?.body === "string" ? init.body : null,
    });
    if (step === 1) {
      return Response.json(
        wireAutomation({
          conditions: [
            { who: "in_group", group_id: groupId },
            { who: "is_field", field_id: fieldId },
          ],
        }),
        { status: 201 },
      );
    }
    return Response.json({
      when: "not_evaluated",
      conditions_met: true,
      conditions: [
        { index: 0, met: true, left_value: "Mara" },
        { index: 1, met: false, left_value: null, reason: "no_person" },
      ],
      actions: [],
      refusals: [],
      who_as: "Mara",
      guards_note: "Guards run when the rule runs.",
    });
  });

  try {
    const created = await createModuleAutomation({
      moduleId,
      name: "Who check",
      whenKind: "field-changed",
      whenFieldId: fieldId,
      whenCondition: null,
      match: "all",
      conditions: [
        { who: "in_group", groupId },
        { who: "is_field", fieldId },
      ],
      actions: [
        {
          kind: "notify",
          userIds: [userId],
          groupIds: [],
          userFieldIds: [],
          message: "Changed",
        },
      ],
    });
    expect(JSON.parse(requests[0]!.body!).conditions).toEqual([
      { who: "in_group", group_id: groupId },
      { who: "is_field", field_id: fieldId },
    ]);
    expect(created.conditions).toEqual([
      { who: "in_group", groupId },
      { who: "is_field", fieldId },
    ]);

    const trial = await tryModuleAutomation({
      moduleId,
      recordId,
      automation: {
        name: "Who check",
        whenKind: "field-changed",
        whenFieldId: fieldId,
        whenCondition: null,
        match: "all",
        conditions: [{ who: "is_not_field", fieldId }],
        actions: [
          {
            kind: "notify",
            userIds: [userId],
            groupIds: [],
            userFieldIds: [],
            message: "Changed",
          },
        ],
      },
    });
    expect(JSON.parse(requests[1]!.body!).automation.conditions).toEqual([
      { who: "is_not_field", field_id: fieldId },
    ]);
    expect(trial.whoAs).toBe("Mara");
    expect(trial.conditions).toEqual([
      { index: 0, met: true, leftValue: "Mara" },
      { index: 1, met: false, leftValue: null, reason: "no_person" },
    ]);
  } finally {
    mock.restore();
  }
});

test("maps date-reached and schedule rules, nullable run record_id, targets time_zone, and time trial responses", async () => {
  const requests: Array<{ url: string; method: string; body: string | null }> =
    [];
  let step = 0;
  const mock = installFetch((input, init) => {
    step += 1;
    requests.push({
      url: typeof input === "string" ? input : input.toString(),
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
    });
    if (step === 1) {
      return Response.json(
        wireAutomation({
          when_kind: "date-reached",
          when_field_id: fieldId,
          when_condition: null,
          when_offset_days: -30,
          schedule: null,
        }),
        { status: 201 },
      );
    }
    if (step === 2) {
      return Response.json(
        wireAutomation({
          when_kind: "schedule",
          when_field_id: null,
          when_condition: null,
          when_offset_days: null,
          schedule: {
            cadence: "monthly",
            time: "08:00",
            weekday: null,
            month_days: [15, "last"],
          },
          actions: [
            {
              kind: "create_record",
              module_id: targetModuleId,
              link_field_id: null,
              values: [],
            },
          ],
        }),
      );
    }
    if (step === 3) {
      return Response.json({
        items: [
          {
            id: runId,
            created_at: timestamp,
            record_id: null,
            record_title: null,
            state: "succeeded",
            message: null,
            summary: [],
            posts: [],
          },
        ],
        pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      });
    }
    if (step === 4) {
      return Response.json({
        modules: [],
        channels: [],
        board: null,
        groups: [],
        people: [],
        time_zone: "Asia/Manila",
      });
    }
    if (step === 5) {
      return Response.json({
        when: "not_evaluated",
        conditions_met: true,
        conditions: [],
        actions: [],
        refusals: [],
        date: {
          field_id: fieldId,
          value: "2026-03-31",
          target: "2026-03-01",
          status: "waiting",
        },
        next_runs: null,
        guards_note: "Guards run when the rule runs.",
      });
    }
    return Response.json({
      when: "not_evaluated",
      conditions_met: true,
      conditions: [],
      actions: [],
      refusals: [],
      date: null,
      next_runs: [
        "2027-02-15T00:00:00Z",
        "2027-02-28T00:00:00Z",
        "2027-03-15T00:00:00Z",
      ],
      guards_note: "Guards run when the rule runs.",
    });
  });

  try {
    const dateCreated = await createModuleAutomation({
      moduleId,
      name: "Near expiry",
      whenKind: "date-reached",
      whenFieldId: fieldId,
      whenCondition: null,
      whenOffsetDays: -30,
      schedule: null,
      match: "all",
      conditions: [],
      actions: [{ kind: "set_field", fieldId, value: { literal: "Near" } }],
    });
    expect(JSON.parse(requests[0]!.body!)).toMatchObject({
      when_kind: "date-reached",
      when_offset_days: -30,
      schedule: null,
    });
    expect(dateCreated.whenKind).toBe("date-reached");
    expect(dateCreated.whenOffsetDays).toBe(-30);
    expect(dateCreated.schedule).toBeNull();

    const schedUpdated = await updateModuleAutomation({
      automationId,
      updatedAt: timestamp,
      whenKind: "schedule",
      whenFieldId: null,
      whenCondition: null,
      whenOffsetDays: null,
      schedule: {
        cadence: "monthly",
        time: "08:00",
        weekday: null,
        monthDays: [15, "last"],
      },
      conditions: [],
      actions: [
        {
          kind: "create_record",
          moduleId: targetModuleId,
          linkFieldId: null,
          values: [],
        },
      ],
    });
    expect(JSON.parse(requests[1]!.body!)).toMatchObject({
      when_kind: "schedule",
      schedule: { cadence: "monthly", time: "08:00", month_days: [15, "last"] },
    });
    expect(schedUpdated.schedule).toEqual({
      cadence: "monthly",
      time: "08:00",
      weekday: null,
      monthDays: [15, "last"],
    });
    expect(schedUpdated.actions[0]).toEqual({
      kind: "create_record",
      moduleId: targetModuleId,
      linkFieldId: null,
      values: [],
    });

    const runs = await listAutomationRuns(automationId);
    expect(runs.items[0]?.recordId).toBeNull();

    const targets = await listAutomationTargets(moduleId);
    expect(targets.timeZone).toBe("Asia/Manila");

    const dateTrial = await tryModuleAutomation({
      moduleId,
      recordId,
      automation: {
        name: "Near expiry",
        whenKind: "date-reached",
        whenFieldId: fieldId,
        whenCondition: null,
        whenOffsetDays: -30,
        schedule: null,
        match: "all",
        conditions: [],
        actions: [{ kind: "set_field", fieldId, value: { literal: "Near" } }],
      },
    });
    expect(dateTrial.date).toEqual({
      fieldId,
      value: "2026-03-31",
      target: "2026-03-01",
      status: "waiting",
    });
    expect(dateTrial.nextRuns).toBeNull();

    const schedTrial = await tryModuleAutomation({
      moduleId,
      recordId: null,
      automation: {
        name: "Monthly release",
        whenKind: "schedule",
        whenFieldId: null,
        whenCondition: null,
        whenOffsetDays: null,
        schedule: {
          cadence: "monthly",
          time: "08:00",
          monthDays: [15, "last"],
        },
        match: "all",
        conditions: [],
        actions: [
          {
            kind: "post",
            conversationId: channelId,
            message: "Release payroll",
          },
        ],
      },
    });
    expect(JSON.parse(requests[5]!.body!).record_id).toBeNull();
    expect(schedTrial.date).toBeNull();
    expect(schedTrial.nextRuns).toEqual([
      "2027-02-15T00:00:00Z",
      "2027-02-28T00:00:00Z",
      "2027-03-15T00:00:00Z",
    ]);
  } finally {
    mock.restore();
  }
});
