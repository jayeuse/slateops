// Job input builders with the exact engine request shapes (no secrets).
// The old wizard builds these in Wizard.iss (install: 5581-5586,
// smtp-test: 5154-5156, set-email/admin-password: Maintenance.iss 761/566).
// Secrets travel only in exec.start.secrets; the host merges them under the
// engine keys (ExecJobs.EngineSecretKey) and fills run_id when absent.

export interface InstallAnswers {
  runId: string;
  version: string;
  businessName: string;
  slug: string;
  adminEmail: string;
  adminUsername: string;
  publicHost: string;
  backupTarget: string;
  dataVhdMaxGb: number;
  timeZone: string;
}

export type InstallInput = {
  run_id: string;
  version: string;
  answers: {
    business_name: string;
    slug: string;
    admin_email: string;
    admin_username: string;
    public_host: string;
    backup_target: string;
    data_vhd_max_gb: number;
    time_zone: string;
  };
};

export function buildInstallInput(a: InstallAnswers): InstallInput {
  return {
    run_id: a.runId,
    version: a.version,
    answers: {
      business_name: a.businessName,
      slug: a.slug,
      admin_email: a.adminEmail,
      admin_username: a.adminUsername,
      public_host: a.publicHost,
      backup_target: a.backupTarget,
      data_vhd_max_gb: a.dataVhdMaxGb,
      time_zone: a.timeZone,
    },
  };
}

export interface SmtpTestFields {
  runId: string;
  host: string;
  port: number;
  user: string;
  senderEmail: string;
  senderName: string;
  adminEmail?: string;
}

export function buildSmtpTestInput(f: SmtpTestFields): Record<string, unknown> {
  const input: Record<string, unknown> = {
    run_id: f.runId,
    mode: "test",
    host: f.host,
    port: f.port,
    user: f.user,
    sender_email: f.senderEmail,
    sender_name: f.senderName,
  };
  if (f.adminEmail !== undefined && f.adminEmail !== "") input["admin_email"] = f.adminEmail;
  return input;
}

export function buildSetEmailInput(f: { runId: string }): Record<string, unknown> {
  return { run_id: f.runId };
}

export function buildAdminPasswordInput(f: { runId: string }): Record<string, unknown> {
  return { run_id: f.runId };
}
