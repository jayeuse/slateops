// Typed client for infra/windows/installer/app/PROTOCOL.md.
// UI owns navigation, copy and validation; the host owns everything that
// touches the OS. Secrets travel only in secret.set and are never logged.

export type Mode = "setup" | "update" | "maintenance" | "uninstall";

export type ThemeName = "light" | "dark";

export interface AppInit {
  mode: Mode;
  resume: boolean;
  version: string;
  runId: string;
  installedVersion?: string;
  theme: ThemeName;
  highContrast: boolean;
  dpiScale: number;
  osBuild: string;
  locale: "en";
  entry?: {
    screen: string;
    next?: string;
    welcomeBack?: boolean;
    unsafeCode?: string;
  };
  devBuild: boolean;
}

export type HelperAction =
  | "state-check"
  | "check"
  | "recheck"
  | "time-zone"
  | "fix-network-private"
  | "remove-kit"
  | "save-progress"
  | "clear-resume"
  | "restart"
  | "prepare-pc"
  | "prepare-data"
  | "data-check"
  | "name-check"
  | "service"
  | "job"
  | "job-result"
  | "start-boot"
  | "windows-steps"
  | "account-sid"
  | "r7"
  | "provider-detect"
  | "drives"
  | "drive-check"
  | "prepare-backup"
  | "printers"
  | "https-check"
  | "job-stop"
  | "report-collect"
  | "report-zip"
  | "fix-mdns"
  | "uninstall-info"
  | "uninstall-stop"
  | "uninstall-data"
  | "remove-windows"
  | "kept-read"
  | "restore-kept"
  | "kept-status"
  | "kept-return"
  | "kept-done"
  | "setup-remove-data"
  | "remove-features"
  | "engine-status"
  | "repair"
  | "security-code"
  | "update-prepare"
  | "update-wsl"
  | "update-done"
  | "start-with-windows-on"
  | "start-with-windows-off";

export type ExecJob =
  | "receive"
  | "prepare"
  | "prefetch"
  | "smtp-test"
  | "install"
  | "status"
  | "update"
  | "set-email"
  | "set-backup-target"
  | "new-recovery-key"
  | "export-trust"
  | "log-bundle"
  | "prepare-uninstall"
  | "restore"
  | "admin-password"
  | "stop"
  | "start"
  | "wslconfig"
  | "import-distro"
  | "wsl-facts"
  | "pipe-test"
  | "terminate-distro"
  | "unregister-distro"
  | "import-kept";

export type SecretName = "adminPassword" | "smtpPassword";

export interface ExecProgressEvent {
  jobId: string;
  job: string;
  key: string;
  n: number;
  total: number;
  state: "start" | "done";
  at: number;
}

export interface ExecSlowEvent {
  jobId: string;
  afterMs: number;
}

export interface ExecDoneEvent {
  jobId: string;
  ok: boolean;
  code: string;
  detail?: string;
  result?: Record<string, unknown>;
}

export interface RecoveryKeyEvent {
  key: string;
  groups: string;
}

export interface ThemeChangedEvent {
  theme: ThemeName;
  highContrast: boolean;
}

export type HostEvent =
  | { name: "exec.progress"; data: ExecProgressEvent }
  | { name: "exec.slow"; data: ExecSlowEvent }
  | { name: "exec.done"; data: ExecDoneEvent }
  | { name: "recovery.key"; data: RecoveryKeyEvent }
  | { name: "theme.changed"; data: ThemeChangedEvent }
  | { name: "app.closeRequested"; data: Record<string, never> };

export type HostErrorCode =
  | "method_unknown"
  | "params_invalid"
  | "password_invalid"
  | "refused"
  | "timeout";

/** Rejection reason for host calls: an Error carrying the protocol code. */
export class HostCallError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HostCallError";
    this.code = code;
  }
}

interface CallMessage {
  v: 1;
  id: string;
  type: "call";
  method: string;
  params: Record<string, unknown>;
}

export interface Transport {
  postMessage(message: CallMessage): void;
  onMessage(handler: (message: unknown) => void): () => void;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: HostCallError) => void;
  timer: ReturnType<typeof setTimeout>;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id-${String(Math.floor(Math.random() * 1e12))}-${String(Date.now())}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Promise-based call() with ids plus an event bus (PROTOCOL.md section 3). */
export class HostClient {
  private readonly transport: Transport;
  private readonly pending = new Map<string, PendingCall>();
  private readonly handlers = new Map<string, Set<(data: never) => void>>();
  private readonly detach: () => void;
  private readonly callTimeoutMs: number;

  constructor(transport: Transport, callTimeoutMs = 60000) {
    this.transport = transport;
    this.callTimeoutMs = callTimeoutMs;
    this.detach = transport.onMessage((message: unknown) => {
      this.receive(message);
    });
  }

  dispose(): void {
    this.detach();
    for (const [, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new HostCallError("timeout", "The host is not answering."));
    }
    this.pending.clear();
  }

  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = newId();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HostCallError("timeout", "The host is not answering."));
      }, this.callTimeoutMs);
      this.pending.set(id, {
        resolve: (value: unknown) => {
          resolve(value as T);
        },
        reject,
        timer,
      });
      this.transport.postMessage({ v: 1, id, type: "call", method, params });
    });
  }

  on(name: "exec.progress", handler: (data: ExecProgressEvent) => void): () => void;
  on(name: "exec.slow", handler: (data: ExecSlowEvent) => void): () => void;
  on(name: "exec.done", handler: (data: ExecDoneEvent) => void): () => void;
  on(name: "recovery.key", handler: (data: RecoveryKeyEvent) => void): () => void;
  on(name: "theme.changed", handler: (data: ThemeChangedEvent) => void): () => void;
  on(name: "app.closeRequested", handler: (data: Record<string, never>) => void): () => void;
  on(name: string, handler: (data: never) => void): () => void {
    const wrapped = handler;
    const set = this.handlers.get(name) ?? new Set<(data: never) => void>();
    this.handlers.set(name, set);
    set.add(wrapped);
    return () => {
      set.delete(wrapped);
    };
  }

  private receive(message: unknown): void {
    if (!isRecord(message) || message["v"] !== 1) return;
    if (message["type"] === "result" && typeof message["id"] === "string") {
      const call = this.pending.get(message["id"]);
      if (call === undefined) return;
      this.pending.delete(message["id"]);
      clearTimeout(call.timer);
      if (message["ok"] === true) {
        call.resolve(isRecord(message["value"]) ? message["value"] : {});
      } else {
        const error = isRecord(message["error"]) ? message["error"] : {};
        const code = typeof error["code"] === "string" ? error["code"] : "refused";
        const text = typeof error["message"] === "string" ? error["message"] : "The host refused the call.";
        call.reject(new HostCallError(code, text));
      }
      return;
    }
    if (message["type"] === "event" && typeof message["event"] === "string") {
      const set = this.handlers.get(message["event"]);
      if (set === undefined) return;
      const data = (isRecord(message["data"]) ? message["data"] : {}) as never;
      for (const handler of set) handler(data);
    }
  }

  // Typed wrappers (PROTOCOL.md section 5).

  init(): Promise<AppInit> {
    return this.call<AppInit>("app.init");
  }

  openExternal(url: string): Promise<Record<string, never>> {
    return this.call("app.openExternal", { url });
  }

  close(exitCode: number): Promise<Record<string, never>> {
    return this.call("app.close", { exitCode });
  }

  setBusy(busy: boolean): Promise<Record<string, never>> {
    return this.call("app.setBusy", { busy });
  }

  helperRun<T = Record<string, unknown>>(
    action: HelperAction,
    args: Record<string, unknown> = {},
    limitMs?: number,
  ): Promise<T> {
    const params: Record<string, unknown> = { action, args };
    if (limitMs !== undefined) params["limitMs"] = limitMs;
    return this.call<T>("helper.run", params);
  }

  helperRunLong(action: HelperAction, args: Record<string, unknown> = {}, limitMs?: number): Promise<{ jobId: string }> {
    const params: Record<string, unknown> = { action, args };
    if (limitMs !== undefined) params["limitMs"] = limitMs;
    return this.call("helper.runLong", params);
  }

  execStart(
    job: ExecJob,
    input: Record<string, unknown> = {},
    secrets: SecretName[] = [],
    limitMinutes?: number,
  ): Promise<{ jobId: string; requestId: string }> {
    const params: Record<string, unknown> = { job, input, secrets };
    if (limitMinutes !== undefined) params["limitMinutes"] = limitMinutes;
    return this.call("exec.start", params);
  }

  execCancel(jobId: string): Promise<Record<string, never>> {
    return this.call("exec.cancel", { jobId });
  }

  secretSet(name: SecretName, value: string): Promise<Record<string, never>> {
    return this.call("secret.set", { name, value });
  }

  secretClear(name?: SecretName): Promise<Record<string, never>> {
    return this.call("secret.clear", name === undefined ? {} : { name });
  }

  secretHas(name: SecretName): Promise<{ set: boolean }> {
    return this.call("secret.has", { name });
  }

  recoverySave(drive: string): Promise<{ path: string }> {
    return this.call("recovery.save", { drive });
  }

  recoveryPrint(): Promise<Record<string, never>> {
    return this.call("recovery.print");
  }

  recoveryDiscard(): Promise<Record<string, never>> {
    return this.call("recovery.discard");
  }

  recoveryListUsb(): Promise<{ drives: { letter: string; label: string }[] }> {
    return this.call("recovery.listUsb");
  }

  pickFolder(purpose: "program" | "data" | "backup", initial?: string): Promise<{ path: string | null }> {
    return this.call("dialog.pickFolder", initial === undefined ? { purpose } : { purpose, initial });
  }

  saveFile(purpose: "report" | "recoveryKey", suggestedName: string): Promise<{ path: string | null }> {
    return this.call("dialog.saveFile", { purpose, suggestedName });
  }

  registrationApply(phase: "install" | "update" | "uninstall"): Promise<Record<string, never>> {
    return this.call("registration.apply", { phase });
  }

  resumeRegister(): Promise<Record<string, never>> {
    return this.call("resume.register");
  }

  resumeClear(): Promise<Record<string, never>> {
    return this.call("resume.clear");
  }

  logAppend(level: string, message: string): Promise<Record<string, never>> {
    return this.call("log.append", { level, message: message.slice(0, 4096) });
  }
}
