import { expect, test } from "@playwright/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRef, type ComponentProps } from "react";

import type {
  ManageBackupRun,
  ManageVersion,
} from "../../../src/components/systems/manage/adapters/backup-api";
import { BackupDetail } from "../../../src/components/systems/manage/components/backup-detail";
import { BackupEnvironmentProvider } from "../../../src/components/systems/manage/components/backup-environment";
import { UpdatesPanel } from "../../../src/components/systems/manage/components/updates-panel";
import { serverBackupEnvironment } from "../../../src/components/systems/server/server-backups-environment";
import { VerifiedWorkspaceIdentityProvider } from "../../../src/components/systems/shared/runtime/workspace-identity";
import { UserPreferencesProvider } from "../../../src/components/theme-provider";
import { staticMarkup } from "../sandbox/static-markup";

type Maintenance = ComponentProps<typeof UpdatesPanel>["maintenance"];

function ServerUpdatesHarness({
  version,
  refused = false,
  failed = false,
}: {
  version: ManageVersion | null;
  refused?: boolean;
  failed?: boolean;
}) {
  const client = new QueryClient();
  const maintenance = {
    acceptedVersion: version,
    versionRefused: refused,
    version: {
      isError: failed,
      isPending: false,
      isFetching: false,
    },
    refreshVersion: async () => undefined,
  } as unknown as Maintenance;
  return (
    <QueryClientProvider client={client}>
      <VerifiedWorkspaceIdentityProvider userId="00000000-0000-4000-8000-000000000001">
        <UserPreferencesProvider>
          <BackupEnvironmentProvider value={serverBackupEnvironment}>
            <UpdatesPanel maintenance={maintenance} />
          </BackupEnvironmentProvider>
        </UserPreferencesProvider>
      </VerifiedWorkspaceIdentityProvider>
    </QueryClientProvider>
  );
}

function ServerBackupDetailHarness({ run }: { run: ManageBackupRun }) {
  const client = new QueryClient();
  return (
    <QueryClientProvider client={client}>
      <VerifiedWorkspaceIdentityProvider userId="00000000-0000-4000-8000-000000000001">
        <UserPreferencesProvider>
          <BackupEnvironmentProvider value={serverBackupEnvironment}>
            <BackupDetail
              run={run}
              hidden={false}
              phone={false}
              headingRef={createRef()}
              exportButtonRef={createRef()}
              onPrepareExport={() => undefined}
              exportPending={false}
              onRetry={() => undefined}
              onBack={() => undefined}
            />
          </BackupEnvironmentProvider>
        </UserPreferencesProvider>
      </VerifiedWorkspaceIdentityProvider>
    </QueryClientProvider>
  );
}

function backup(values: Partial<ManageBackupRun>): ManageBackupRun {
  return {
    id: "00000000-0000-4000-8000-000000000701",
    name: "Nightly backup",
    provenance: "manual",
    installation: "current",
    state: "succeeded",
    requested_at: "2026-10-08T02:00:00Z",
    started_at: "2026-10-08T02:01:00Z",
    finished_at: "2026-10-08T02:05:00Z",
    reconciled_at: "2026-10-08T02:05:00Z",
    schedule: "daily",
    retention_days: 30,
    snapshot_id: "a".repeat(64),
    manifest_sha256: "b".repeat(64),
    verified_at: "2026-10-08T02:04:00Z",
    failure_code: null,
    expired_at: null,
    ...values,
  };
}

test("server updates panel shows SSH guidance, omits on-premise update link, and uses server admin errors", () => {
  const available = staticMarkup(ServerUpdatesHarness, {
    version: {
      current_version: "1.0.0",
      status: "available",
      latest_version: "1.2.0",
      observed_at: "2026-10-08T04:00:00Z",
      checked_at: "2026-10-08T04:00:00Z",
      failure_code: null,
      release_url: "https://github.com/jayeuse/slateops/releases/tag/v1.2.0",
    },
  });
  expect(available).toContain("Updates run on the server, over SSH.");
  expect(available).toContain("Version 1.2.0 is available");
  expect(available).toContain("Release notes");
  expect(available).not.toContain("Update procedure for this release");
  expect(available).not.toMatch(/Windows|server PC|license file|installer/i);

  const refused = staticMarkup(ServerUpdatesHarness, {
    version: null,
    refused: true,
  });
  expect(refused).toContain("Only the server admin can review version status.");
  expect(refused).not.toContain("installation owner");

  const failed = staticMarkup(ServerUpdatesHarness, {
    version: null,
    failed: true,
  });
  expect(failed).toContain("Version status could not be loaded.");
  expect(failed).toContain("Try again");
});

test("server backup detail uses SSH restore text and offers retry only for failed current runs", () => {
  const failedCurrent = staticMarkup(ServerBackupDetailHarness, {
    run: backup({
      state: "failed",
      verified_at: null,
      snapshot_id: null,
      manifest_sha256: null,
      failure_code: "backup_failed",
    }),
  });
  expect(failedCurrent).toContain("Restore runs on the server, over SSH.");
  expect(failedCurrent).toContain("Retry backup");
  expect(failedCurrent).not.toMatch(
    /Windows|server PC|license file|installer/i,
  );

  for (const run of [
    backup({ state: "succeeded" }),
    backup({ state: "failed", installation: "previous" }),
    backup({ state: "interrupted", failure_code: "backup_interrupted" }),
  ]) {
    const html = staticMarkup(ServerBackupDetailHarness, { run });
    expect(html).not.toContain("Retry backup");
  }
});
