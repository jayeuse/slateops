import { expect, test } from "@playwright/test";

import {
  SERVER_EMAIL_COMMAND,
  SERVER_EMAIL_SCOPE_NOTE,
  SERVER_EMAIL_SSH_NOTE,
  serverEmailSummary,
} from "../../../src/components/systems/server/server-email-rules";
import {
  admitServerBackupExportDownload,
  getServerBackupExport,
  getServerBackupStatus,
  getServerEmailStatus,
  getServerRules,
  getServerVersion,
  listServerAuditLogs,
  listServerBackups,
  listServerSecurityEvents,
  queueServerBackup,
  queueServerBackupExport,
  retryServerBackup,
  serverBackupExportContentUrl,
  updateServerBackupPolicy,
  updateServerRules,
} from "../../../src/components/systems/server/adapters/server-maintenance-api";
import { installFetch } from "../helpers/fake-fetch";
import { serverBackupEnvironment } from "../../../src/components/systems/server/server-backups-environment";
import {
  serverAuditFieldLabel,
  serverAuditKindLabel,
  serverRulesChangedSummary,
  serverRulesErrors,
  serverRulesFormFields,
  serverRulesPatch,
  serverSecurityReasonLabel,
  type ServerRulesWire,
} from "../../../src/components/systems/server/server-security-helpers";

const baseRules: ServerRulesWire = {
  revision: 3,
  session_timeout_minutes: 60,
  session_retention_days: 365,
  security_event_retention_days: 365,
  password_min_length: 12,
  password_require_mixed_case: true,
  password_require_number: false,
  session_absolute_lifetime_minutes: null,
  session_concurrent_limit: null,
  login_failed_attempt_threshold: 5,
  login_window_minutes: 15,
  login_cooldown_minutes: 15,
};

test("server rules map nullable limits and send only revision plus changed fields", () => {
  const fields = serverRulesFormFields(baseRules);
  expect(fields.timeout).toBe("60 minutes");
  expect(fields.absoluteLifetime).toBe("Off");
  expect(fields.concurrentLimit).toBe("Off");
  expect(serverRulesPatch(baseRules, {})).toBeNull();
  expect(serverRulesPatch(baseRules, { minimumLength: "12" })).toBeNull();
  expect(
    serverRulesPatch(baseRules, {
      minimumLength: "16",
      timeout: "30 minutes",
      absoluteLifetime: "120",
      concurrentLimit: "3",
    }),
  ).toEqual({
    revision: 3,
    password_min_length: 16,
    session_timeout_minutes: 30,
    session_absolute_lifetime_minutes: 120,
    session_concurrent_limit: 3,
  });
});

test("server rules reject out-of-range inputs and summarize stale changes", () => {
  const errors = serverRulesErrors({
    ...serverRulesFormFields(baseRules),
    minimumLength: "8",
    absoluteLifetime: "0",
    concurrentLimit: "101",
    loginCooldown: "2000",
  });
  expect(Object.keys(errors).sort()).toEqual([
    "absoluteLifetime",
    "concurrentLimit",
    "loginCooldown",
    "minimumLength",
  ]);

  const updated: ServerRulesWire = {
    ...baseRules,
    revision: 4,
    password_min_length: 18,
    session_timeout_minutes: 15,
  };
  expect(serverRulesChangedSummary(baseRules, updated)).toEqual([
    { label: "Minimum password length", value: "18" },
    { label: "Session timeout", value: "15 minutes" },
  ]);
});

test("server audit labels avoid on-premise owner and license wording", () => {
  expect(serverAuditKindLabel("platform_operators")).toBe("Server admin");
  expect(serverAuditKindLabel("platform_settings")).toBe("Server rules");
  expect(serverAuditKindLabel("installation_licenses")).toBe("Edition");
  expect(serverAuditFieldLabel("password_min_length")).toBe(
    "Minimum password length",
  );
  expect(serverSecurityReasonLabel("credentials_rejected")).toBe(
    "Sign-in was not accepted",
  );
  expect(serverSecurityReasonLabel("unknown_internal_code")).toBeNull();
});

test("server email and backup environment copy stay cloud-scoped", () => {
  expect(SERVER_EMAIL_COMMAND).toBe("sudo slateops-cloud email");
  expect(SERVER_EMAIL_SSH_NOTE).toBe("Run it on the server, over SSH.");
  expect(SERVER_EMAIL_SCOPE_NOTE).toContain("all organizations");
  expect(serverEmailSummary("working").label).toBe("Working");
  expect(serverEmailSummary("set_up").label).toBe("Set up, no email sent yet");
  expect(serverEmailSummary("not_set_up").label).toBe("Not set up");
  expect(serverEmailSummary("not_working").label).toBe("Not working");
  expect(serverBackupEnvironment.liveUpdates).toBe(false);
  expect(serverBackupEnvironment.actorLabel).toBe("server admin");
  expect(serverBackupEnvironment.restoreText).toBe(
    "Restore runs on the server, over SSH.",
  );
  expect(serverBackupEnvironment.updatesNote).toBe(
    "Updates run on the server, over SSH.",
  );
  expect(
    serverBackupEnvironment.api.exportContentUrl(
      "00000000-0000-4000-8000-000000000001",
    ),
  ).toBe(
    "/api/server/backups/exports/00000000-0000-4000-8000-000000000001/content",
  );
});

test("every maintenance request goes to /api/server, with its own body and key", async () => {
  const runId = "00000000-0000-4000-8000-000000000501";
  const key = "00000000-0000-4000-8000-000000000502";
  const calls: { path: string; method: string; body: unknown; key: string }[] =
    [];
  // The answers do not matter here: a refusal ends each request after it left.
  const mock = installFetch((input, init) => {
    calls.push({
      path: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
      key: new Headers(init?.headers).get("Idempotency-Key") ?? "",
    });
    return new Response(JSON.stringify({ detail: "Not Found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  });
  try {
    const requests: [
      () => Promise<unknown>,
      Partial<(typeof calls)[number]>,
    ][] = [
      [() => getServerBackupStatus(), { path: "/api/server/backups/status" }],
      [
        () => updateServerBackupPolicy({ revision: 1, schedule: "daily" }),
        {
          path: "/api/server/backups/status",
          method: "PATCH",
          body: { revision: 1, schedule: "daily" },
        },
      ],
      [
        () => queueServerBackup("Before update", key),
        {
          path: "/api/server/backups",
          method: "POST",
          body: { name: "Before update" },
          key,
        },
      ],
      [
        () => retryServerBackup(runId, key),
        { path: `/api/server/backups/${runId}/retry`, method: "POST", key },
      ],
      [
        () =>
          queueServerBackupExport(
            { backup_run_id: runId, passphrase: "correct horse battery" },
            key,
          ),
        { path: "/api/server/backups/exports", method: "POST", key },
      ],
      [
        () => getServerBackupExport(runId),
        { path: `/api/server/backups/exports/${runId}` },
      ],
      [
        () => admitServerBackupExportDownload(runId, "acting password"),
        {
          path: `/api/server/backups/exports/${runId}/download-admission`,
          method: "POST",
          body: { password: "acting password" },
        },
      ],
      [() => getServerVersion(), { path: "/api/server/version" }],
      [() => getServerRules(), { path: "/api/server/rules" }],
      [
        () => updateServerRules({ revision: 2, password_min_length: 14 }),
        {
          path: "/api/server/rules",
          method: "PATCH",
          body: { revision: 2, password_min_length: 14 },
        },
      ],
      [() => getServerEmailStatus(), { path: "/api/server/email" }],
    ];
    for (const [send, expected] of requests) {
      await expect(send()).rejects.toMatchObject({ status: 404 });
      expect(calls.at(-1)).toMatchObject({ method: "GET", ...expected });
    }
    expect(calls).toHaveLength(requests.length);

    await expect(
      listServerBackups({
        limit: 25,
        offset: 25,
        sort_by: "requested_at",
        sort_order: "desc",
        search: "",
        state: "all",
        provenance: "all",
        installation: "all",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls.at(-1)?.path).toMatch(/^\/api\/server\/backups\?.*offset=25/);
    await expect(
      listServerSecurityEvents({
        limit: 25,
        offset: 0,
        sort_by: "occurred_at",
        sort_order: "desc",
        event_type: "",
        outcome: "failure",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls.at(-1)?.path).toBe(
      "/api/server/security-events?limit=25&offset=0&sort_by=occurred_at&sort_order=desc&outcome=failure",
    );
    // A cursor replaces the offset: the server accepts one of the two.
    await expect(
      listServerAuditLogs({
        limit: 25,
        offset: 0,
        sort_by: "created_at",
        sort_order: "desc",
        cursor: "page-2",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls.at(-1)?.path).toBe(
      "/api/server/audit-logs?limit=25&sort_by=created_at&sort_order=desc&cursor=page-2",
    );
  } finally {
    mock.restore();
  }
  expect(serverBackupExportContentUrl(runId)).toBe(
    `/api/server/backups/exports/${runId}/content`,
  );
  expect(() => serverBackupExportContentUrl("../rules")).toThrow();
});
