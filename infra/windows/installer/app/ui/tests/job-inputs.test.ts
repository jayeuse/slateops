import { describe, expect, it } from "vitest";
import {
  buildAdminPasswordInput,
  buildInstallInput,
  buildSetEmailInput,
  buildSmtpTestInput,
} from "../src/ipc/job-inputs";

// Engine key sets, copied from packaging/engine (no secret values here):
// install.KEYS = {run_id, version, answers, admin_password}, answers.KEYS =
// (business_name, slug, admin_email, admin_username, public_host,
// backup_target, data_vhd_max_gb, time_zone); smtp.KEYS = {run_id, mode,
// host, port, user, password, sender_email, sender_name, admin_email};
// maintenance.KEYS = admin_password.KEYS = {run_id}.
const INSTALL_KEYS = ["admin_password", "answers", "run_id", "version"].sort();
const ANSWER_KEYS = [
  "admin_email",
  "admin_username",
  "backup_target",
  "business_name",
  "data_vhd_max_gb",
  "public_host",
  "slug",
  "time_zone",
].sort();
const SMTP_KEYS = ["admin_email", "host", "mode", "password", "port", "run_id", "sender_email", "sender_name", "user"].sort();

describe("job inputs (wizard parity, no secrets in the input object)", () => {
  it("builds the install request the old wizard builds", () => {
    const input = buildInstallInput({
      runId: "install-20261118T090000Z-abc123",
      version: "1.2.3",
      businessName: "Riverside Learning",
      slug: "riverside-learning",
      adminEmail: "maria@example.com",
      adminUsername: "maria",
      publicHost: "riverside-learning.local",
      backupTarget: "F:\\SlateOps-backups",
      dataVhdMaxGb: 100,
      timeZone: "America/New_York",
    });
    expect(Object.keys(input).sort()).toEqual(["answers", "run_id", "version"]);
    expect(Object.keys(input.answers).sort()).toEqual(ANSWER_KEYS);
    expect({ ...input, answers: undefined }).not.toHaveProperty("admin_password");
    expect(JSON.stringify(input)).not.toContain("fake");
    // The final pipe JSON is input plus the mapped secret, with engine keys.
    const pipe = { ...input, admin_password: "x" };
    expect(Object.keys(pipe).sort()).toEqual(INSTALL_KEYS);
  });

  it("builds the smtp-test request with the engine keys", () => {
    const input = buildSmtpTestInput({
      runId: "maintenance-20261118T090000Z-se11ab",
      host: "mail.example.com",
      port: 465,
      user: "office",
      senderEmail: "office@example.com",
      senderName: "Office",
      adminEmail: "maria@example.com",
    });
    expect(Object.keys(input).sort()).toEqual(SMTP_KEYS.filter((k) => k !== "password"));
    expect(input).toMatchObject({ mode: "test", port: 465 });
    expect(JSON.stringify(input)).not.toContain("password");
  });

  it("builds set-email and admin-password as run_id only", () => {
    expect(buildSetEmailInput({ runId: "maintenance-20261118T090000Z-se11ab" })).toEqual({
      run_id: "maintenance-20261118T090000Z-se11ab",
    });
    expect(buildAdminPasswordInput({ runId: "maintenance-20261118T090000Z-se11ab" })).toEqual({
      run_id: "maintenance-20261118T090000Z-se11ab",
    });
  });
});
