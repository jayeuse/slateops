// Install milestone map: every engine STEPS key (packaging/engine/progress.py)
// and every Windows phase key (StepText 'bg'/'pc'/'win'/'data' namespaces in
// Wizard.iss/Maintenance.iss) lands on exactly one of the six milestones from
// the owner's brief, in order: Preparing this PC; Setting up the local
// environment; Loading Slate Operations; Securing the HTTPS connection;
// Creating the first backup; Finishing up.
//
// Suggested grouping adopted as-is, with two placed additions: win/trust and
// win/https join milestone 3 (they are the HTTPS trust steps; the brief's
// "https check" is win/https), while win/firewall, win/hosts, win/power and
// win/lid stay in milestone 0 with the other PC-preparation steps. Non-install
// jobs mirror the install split by meaning (loading-like keys -> 2, secure
// connection -> 3, backup/restore data -> 4, finishing -> 5, stopping -> 0).

export const MILESTONE_TITLES = [
  "Preparing this PC",
  "Setting up the local environment",
  "Loading Slate Operations",
  "Securing the HTTPS connection",
  "Creating the first backup",
  "Finishing up",
] as const;

export type MilestoneId = 0 | 1 | 2 | 3 | 4 | 5;

/** "job:key" -> milestone. Every engine STEPS key and Windows phase key once. */
export const MILESTONE_BY_JOB_KEY: Record<string, MilestoneId> = {
  // Engine: receive / prepare / prefetch -> 1 (local environment).
  "receive:space": 1,
  "receive:stage": 1,
  "receive:signature": 1,
  "receive:check": 1,
  "receive:load": 1,
  "receive:keep": 1,
  "prepare:systemd": 1,
  "prepare:docker": 1,
  "prepare:container": 1,
  "prepare:networking": 1,
  "prepare:time": 1,
  "prepare:listeners": 1,
  "prepare:interop": 1,
  "prepare:mounts": 1,
  "prepare:shells": 1,
  "prepare:bundle": 1,
  "prefetch:start_pull": 1,
  // Engine: install split across 2/3/4/5.
  "install:release": 2,
  "install:folders": 2,
  "install:images": 2,
  "install:secrets": 3,
  "install:env": 3,
  "install:tls": 3,
  "install:providers": 2,
  "install:provision": 2,
  "install:api": 2,
  "install:caddy": 3,
  "install:admin": 4,
  "install:backup": 4,
  "install:finish": 5,
  // Engine: update mirrors the install split.
  "update:lock": 1,
  "update:release": 2,
  "update:space": 2,
  "update:images": 2,
  "update:backup": 4,
  "update:env": 3,
  "update:providers": 2,
  "update:health": 2,
  "update:provision": 2,
  "update:api": 2,
  "update:caddy": 3,
  "update:switch": 5,
  // Engine: recover / rollback / restore.
  "recover:recover": 2,
  "rollback:down": 0,
  "rollback:restore": 4,
  "rollback:rebind": 2,
  "rollback:finalize": 2,
  "rollback:start": 2,
  "rollback:adopt": 5,
  "restore:snapshot": 4,
  "restore:down": 0,
  "restore:restore": 4,
  "restore:rebind": 2,
  "restore:finalize": 2,
  "restore:start": 2,
  "restore:adopt": 5,
  // Engine: stop / start.
  "stop:lock": 0,
  "stop:stop": 0,
  "start:docker": 2,
  "start:services": 2,
  // Engine: mail, backup target, recovery key, log bundle, uninstall prep.
  "smtp-test:send": 5,
  "smtp-test:stage": 5,
  "set-email:write": 5,
  "set-email:auth": 5,
  "set-backup-target:unmount": 4,
  "set-backup-target:mount": 4,
  "set-backup-target:repository": 4,
  "new-recovery-key:mount": 4,
  "new-recovery-key:key": 4,
  "log-bundle:facts": 5,
  "log-bundle:snapshot": 5,
  "log-bundle:bundle": 5,
  "prepare-uninstall:stop_timer": 0,
  "prepare-uninstall:stop_docker": 0,
  // Engine: certificate renewal is HTTPS work; admin password is admin work.
  "renew-certificate:renew": 3,
  "renew-certificate:check": 3,
  "renew-certificate:trust": 3,
  "renew-certificate:reload": 3,
  "admin-password:reset": 4,
  // Windows phases: background preparation -> 0.
  "bg:service": 0,
  "bg:wslconfig": 0,
  "bg:import": 0,
  "bg:restore_kept": 0,
  "bg:import_kept": 0,
  "bg:start": 0,
  "bg:kept_status": 0,
  // Windows phases: PC preparation -> 0.
  "pc:unpack": 0,
  "pc:vmp": 0,
  "pc:wsl": 0,
  "pc:busy": 0,
  "pc:check": 0,
  // Windows phases: data folder -> 0.
  "data:unpack": 0,
  "data:folder": 0,
  // Windows phases: PC setup -> 0, HTTPS trust steps -> 3.
  "win:firewall": 0,
  "win:hosts": 0,
  "win:power": 0,
  "win:lid": 0,
  "win:trust": 3,
  "win:https": 3,
};

export function milestoneFor(job: string, key: string): MilestoneId | null {
  const found: MilestoneId | undefined = MILESTONE_BY_JOB_KEY[`${job}:${key}`];
  return found === undefined ? null : found;
}

/** Copy key for a sub-step line: step_<job>_<key> with dashes underscored. */
export function stepCopyKey(job: string, key: string): string {
  return `step_${job}_${key}`.replace(/-/g, "_");
}

/** Fresh-install background step order (Wizard.iss BgStepName, non-kept). */
export const FRESH_BG_ORDER = [
  "service",
  "wslconfig",
  "import-distro",
  "start-boot",
  "receive",
  "prepare",
  "prefetch",
];

/** Kept-reinstall background step order (Wizard.iss KeptStepName). */
export const KEPT_BG_ORDER = [
  "service",
  "wslconfig",
  "restore-kept",
  "import-kept",
  "start-boot",
  "kept-status",
  "receive",
  "prepare",
];

/**
 * Per-slot milestone for the install bar (data folder + background steps +
 * the eight s12 stages), fresh or kept layout. The union covers every slot
 * exactly once, so the milestone weight sums still cover the full bar range.
 */
export function installStageMilestones(kept: boolean): MilestoneId[] {
  const bg: MilestoneId[] = (kept ? KEPT_BG_ORDER : FRESH_BG_ORDER).map((name) => {
    if (name === "receive" || name === "prepare" || name === "prefetch") return 1;
    return 0;
  });
  // s12_stage1..8: load(2), settings+passwords(3), secure(3), database(2),
  // start(2), admin(4), backup(4), finish(5).
  return [0, ...bg, 2, 3, 3, 2, 2, 4, 4, 5];
}
