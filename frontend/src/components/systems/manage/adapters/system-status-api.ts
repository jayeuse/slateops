import { z } from "zod";

import { apiFetch } from "@/lib/api";

// Types only: the shell reaches this module through `manage-queries`, so a
// value import of the page's rules would put them in every cold route.
import type {
  InstallationStatus,
  OrganizationStatus,
  PartStatus,
} from "../domain/health-rules";

// S5: `slow` for any part (Email is never slow by the contract, but a per-key
// word list would refuse the whole response) and Email `working` from real
// sends (API contract S5).
const KNOWN_STATUSES: readonly string[] = [
  "working",
  "not_working",
  "not_set_up",
  "set_up",
  "slow",
] satisfies PartStatus[];

function knownStatus(value: string): PartStatus {
  return KNOWN_STATUSES.includes(value) ? (value as PartStatus) : "unknown";
}

const instant = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();

// The admin-only organization part (API contract S3): backup freshness with
// no sizes, paths, run lists or failure codes, and three 7-day counts.
const organizationStatusSchema = z
  .object({
    since: instant,
    backups: z
      .object({
        state: z.enum([
          "on_time",
          "late",
          "no_schedule",
          "never_backed_up",
          "unknown",
        ]),
        last_success_at: instant.nullable(),
        last_result: z.enum(["verified", "failed", "interrupted"]).nullable(),
      })
      .strict(),
    failed_jobs: count.nullable(),
    failed_sign_ins: count,
    lockouts: count,
    // S5-C7: bytes of the organization's files; null when the server cannot
    // read them.
    storage_used_bytes: count.nullable(),
  })
  .strict() satisfies z.ZodType<OrganizationStatus>;

// The installation owner's block 4 (S5-C6): the database size from the newest
// sample, and each worker's state as the server judges it.
const installationStatusSchema = z
  .object({
    database_bytes: count.nullable(),
    database_measured_at: instant.nullable(),
    workers: z.array(
      z
        .object({
          key: z.enum([
            "automations",
            "report_scheduling",
            "comms_jobs",
            "provider_signout",
            "backup_runner",
          ]),
          state: z.enum(["running", "not_seen", "never_seen"]),
          last_seen_at: instant.nullable(),
        })
        .strict(),
    ),
  })
  .strict() satisfies z.ZodType<InstallationStatus>;

// GET /api/system/status (docs/specs/system-health.md, API contract S2): the
// four parts in R1 order with their status words, the version and the time of
// the readiness check the server used. A word this page does not know is kept
// as `unknown`, so the row shows "—" instead of the page failing (D2.3).
export const systemStatusSchema = z
  .object({
    parts: z.array(
      z
        .object({
          key: z.enum(["data", "signing_in", "files", "email"]),
          status: z.string().transform(knownStatus),
        })
        .strict(),
    ),
    version: z.string().min(1),
    checked_at: instant,
    // Always present: null for everyone but an admin of the bound
    // organization (S3-C1).
    organization: organizationStatusSchema.nullable(),
    // Always present: null for everyone but the installation owner (S5-C6).
    installation: installationStatusSchema.nullable(),
  })
  .strict();

export type SystemStatus = z.output<typeof systemStatusSchema>;

// GET /api/system/usage: the installation owner's live figures (LU-C1), one
// sample plus the 15-minute history that produced it. The percentages are
// 0 to 100 as the server samples them, so the charts can pin their scales.
export const systemUsageSchema = z
  .object({
    sampled_at: instant,
    collecting_since: instant,
    process_count: count,
    machine: z
      .object({
        cpu_percent: z.number().min(0).max(100),
        cpu_count: count,
        memory_used_bytes: count,
        memory_total_bytes: count,
      })
      .strict(),
    history: z.array(
      z
        .object({
          at: instant,
          cpu_percent: z.number().min(0).max(100),
          memory_percent: z.number().min(0).max(100),
        })
        .strict(),
    ),
    processes: z.array(
      z
        .object({
          label: z.string().min(1),
          // Per-process CPU in psutil can exceed 100% across multiple cores.
          cpu_percent: z.number().min(0),
          memory_bytes: count,
          started_at: instant,
        })
        .strict(),
    ),
    database_connections: z
      .array(
        z
          .object({
            part: z.enum(["data", "signing_in", "files", "other"]),
            label: z.string().min(1),
            open: count,
            busy: count.nullable(),
          })
          .strict(),
      )
      .nullable(),
    jobs: z
      .object({
        workers: z.array(
          z
            .object({
              key: z.enum([
                "automations",
                "report_scheduling",
                "comms_jobs",
                "provider_signout",
                "backup_runner",
              ]),
              state: z.enum(["running", "not_seen", "never_seen"]),
              last_seen_at: instant.nullable(),
            })
            .strict(),
        ),
        active: z
          .array(
            z
              .object({
                kind: z.string().min(1),
                state: z.string().min(1),
                count: count,
              })
              .strict(),
          )
          .nullable(),
      })
      .strict(),
    storage: z
      .object({
        database_bytes: count.nullable(),
        files_bytes: count.nullable(),
        disk_used_bytes: count,
        disk_total_bytes: count,
        pool_open: count.nullable(),
        pool_max: count,
      })
      .strict(),
    database_history: z.array(
      z
        .object({
          at: instant,
          database_bytes: count.nullable(),
          data_ms: count.nullable(),
        })
        .strict(),
    ),
    request_summary: z
      .object({
        total: count,
        ok: count,
        client_error: count,
        failed: count,
      })
      .strict(),
    request_timeline: z.array(
      z
        .object({
          at: instant,
          ok: count,
          client_error: count,
          failed: count,
        })
        .strict(),
    ),
    routes: z.array(
      z
        .object({
          method: z.string().min(1),
          route: z.string().min(1),
          count: count,
          p50_ms: z.number().min(0),
          p95_ms: z.number().min(0),
          max_ms: z.number().min(0),
          failed: count,
        })
        .strict(),
    ),
    requests: z.array(
      z
        .object({
          at: instant,
          method: z.string().min(1),
          route: z.string().min(1),
          status: z.number().int().min(100).max(599),
          duration_ms: z.number().min(0),
          reference: z.string().min(1),
        })
        .strict(),
    ),
  })
  .strict();

export type SystemUsage = z.output<typeof systemUsageSchema>;

/**
 * The Live usage tab's 5-second sample. Every read is a background poll, not
 * the person's activity, so it never refreshes or extends an idle session
 * (`refreshOnUnauthorized: false`); the signed-out gate handles a refused
 * session instead of this request.
 */
export function getSystemUsage(signal?: AbortSignal): Promise<SystemUsage> {
  return apiFetch("/system/usage", systemUsageSchema, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

/**
 * `person` is a press on "Check again", the person's activity: a refused
 * session refreshes as for any action. `background` is the 60-second and focus
 * refresh, which is not activity, so it never renews or extends an idle
 * session (as the workspace event stream does).
 */
export function getSystemStatus(
  origin: "person" | "background",
  signal?: AbortSignal,
): Promise<SystemStatus> {
  return apiFetch("/system/status", systemStatusSchema, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: origin === "person",
  });
}
