// Typed client for infra/windows/installer/app/PROTOCOL.md section 10 (v2).
// The host runs every multi-step flow as a C# orchestrator. The UI starts a
// flow with typed parameters, renders flow.* events, and navigates on
// flow.done. Short read-only helper calls go through query.* and return the
// normalized helper result envelope {code, message_key, values}. Secrets
// travel only in secret.set and are never logged.

export type Mode = "setup" | "update" | "maintenance" | "uninstall";

export type ThemeName = "light" | "dark";

export interface AppEntry {
  screen: string;
  next: string | null;
  welcomeBack: boolean;
  cleanup: boolean;
  newRecoveryKey: boolean;
  unsafeCode: string | null;
}

export interface AppInit {
  mode: Mode;
  version: string;
  wslVersion: string;
  installedVersion: string | null;
  runId: string;
  entry: AppEntry;
  address: string | null;
  theme: ThemeName;
  highContrast: boolean;
  dpiScale: number;
  osBuild: number;
  locale: "en";
  devBuild: boolean;
}

/** Normalized helper result envelope (PROTOCOL.md section 10.2). */
export interface QueryResult {
  code: string;
  message_key: string;
  values?: Record<string, unknown>;
}

export function resultValues(result: QueryResult): Record<string, unknown> {
  return result.values ?? {};
}

export type FlowOutcome = "ok" | "failed" | "cancelled" | "stopped";

export interface FlowStepEvent {
  flowId: string;
  flow: string;
  step: string;
  n: number;
  total: number;
  milestone: number;
  state: "start" | "done";
  at: number;
}

export interface FlowLineEvent {
  flowId: string;
  job: string;
  key: string;
  n: number;
  total: number;
}

export interface FlowSlowEvent {
  flowId: string;
  afterMs: number;
}

export interface FlowDoneEvent {
  flowId: string;
  flow: string;
  outcome: FlowOutcome;
  code: string;
  stage?: number;
  values?: Record<string, unknown>;
  detail?: string;
}

export interface FlowRemovalEvent {
  flowId: string;
  phase: string;
  n: number;
  end?: "done" | "limit" | "kept" | "data";
}

export interface RecoveryKey {
  key: string;
  groups: string[];
}

export interface ThemeChangedEvent {
  theme: ThemeName;
  highContrast: boolean;
}

export type SecretName = "adminPassword" | "smtpPassword";

export type OpenSettingsPage = "windowsupdate" | "storagesense" | "dateandtime" | "bitlocker";

export type HostEvent =
  | { name: "flow.step"; data: FlowStepEvent }
  | { name: "flow.line"; data: FlowLineEvent }
  | { name: "flow.slow"; data: FlowSlowEvent }
  | { name: "flow.done"; data: FlowDoneEvent }
  | { name: "flow.removal"; data: FlowRemovalEvent }
  | { name: "recovery.key"; data: RecoveryKey }
  | { name: "theme.changed"; data: ThemeChangedEvent }
  | { name: "app.closeRequested"; data: Record<string, never> };

export type HostErrorCode =
  | "method_unknown"
  | "params_invalid"
  | "password_invalid"
  | "recovery_key_missing"
  | "flow_busy"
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
  // flow.* events by flowId. The host starts a flow and answers flow.start; the
  // screen that shows the flow mounts a moment later and would miss what came
  // in between (a flow that failed at once would leave it waiting forever).
  private readonly flowLog = new Map<string, { name: string; data: never }[]>();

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

  on(name: "flow.step", handler: (data: FlowStepEvent) => void): () => void;
  on(name: "flow.line", handler: (data: FlowLineEvent) => void): () => void;
  on(name: "flow.slow", handler: (data: FlowSlowEvent) => void): () => void;
  on(name: "flow.done", handler: (data: FlowDoneEvent) => void): () => void;
  on(name: "flow.removal", handler: (data: FlowRemovalEvent) => void): () => void;
  on(name: "recovery.key", handler: (data: RecoveryKey) => void): () => void;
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
      const data = (isRecord(message["data"]) ? message["data"] : {}) as never;
      this.recordFlowEvent(message["event"], data);
      const set = this.handlers.get(message["event"]);
      if (set === undefined) return;
      for (const handler of set) handler(data);
    }
  }

  private recordFlowEvent(name: string, data: unknown): void {
    if (!name.startsWith("flow.") || !isRecord(data) || typeof data["flowId"] !== "string") return;
    const flowId = data["flowId"];
    let list = this.flowLog.get(flowId);
    if (list === undefined) {
      list = [];
      this.flowLog.set(flowId, list);
      // Keep the last few flows only.
      const oldest = this.flowLog.keys().next();
      if (this.flowLog.size > 16 && oldest.done !== true) this.flowLog.delete(oldest.value);
    }
    if (list.length < 500) list.push({ name, data: data as never });
  }

  /** The flow.* events already received for one flow, in order. */
  flowEvents(flowId: string): { name: string; data: never }[] {
    return [...(this.flowLog.get(flowId) ?? [])];
  }

  // Typed wrappers (PROTOCOL.md section 10).

  init(): Promise<AppInit> {
    return this.call<AppInit>("app.init");
  }

  openExternal(url: string): Promise<Record<string, never>> {
    return this.call("app.openExternal", { url });
  }

  openSettings(page: OpenSettingsPage): Promise<Record<string, never>> {
    return this.call("app.openSettings", { page });
  }

  notices(): Promise<{ thirdParty: string; sourceOffer: string }> {
    return this.call("app.notices");
  }

  showInFolder(): Promise<Record<string, never>> {
    return this.call("app.showInFolder");
  }

  close(exitCode: number): Promise<Record<string, never>> {
    return this.call("app.close", { exitCode });
  }

  setBusy(busy: boolean): Promise<Record<string, never>> {
    return this.call("app.setBusy", { busy });
  }

  flowStart(flow: string, params: unknown = {}): Promise<{ flowId: string }> {
    const body = isRecord(params) ? params : {};
    return this.call<unknown>("flow.start", { flow, params: body }).then((value) => {
      if (!isRecord(value) || typeof value["flowId"] !== "string") {
        throw new HostCallError("params_invalid", "The host did not return a flow.");
      }
      return { flowId: value["flowId"] };
    });
  }

  flowCancel(flowId: string): Promise<Record<string, never>> {
    return this.call("flow.cancel", { flowId });
  }

  query(name: string, params: Record<string, unknown> = {}): Promise<QueryResult> {
    return this.call<QueryResult>(name, params);
  }

  queryDrives(): Promise<QueryResult> {
    return this.query("query.drives");
  }

  queryKeptRead(dataRoot: string): Promise<QueryResult> {
    return this.query("query.keptRead", { dataRoot });
  }

  queryDataCheck(dataRoot: string, useKept: boolean): Promise<QueryResult> {
    return this.query("query.dataCheck", { dataRoot, useKept });
  }

  queryNameCheck(label: string): Promise<QueryResult> {
    return this.query("query.nameCheck", { label });
  }

  queryDriveCheck(drive: string): Promise<QueryResult> {
    return this.query("query.driveCheck", { drive });
  }

  queryProviderDetect(domain: string): Promise<QueryResult> {
    return this.query("query.providerDetect", { domain });
  }

  queryUninstallInfo(): Promise<QueryResult> {
    return this.query("query.uninstallInfo");
  }

  querySecurityCode(): Promise<QueryResult> {
    return this.query("query.securityCode");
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

  recoveryGet(): Promise<RecoveryKey> {
    return this.call<unknown>("recovery.get").then((value) => {
      if (!isRecord(value) || typeof value["key"] !== "string" || !Array.isArray(value["groups"])) {
        throw new HostCallError("recovery_key_missing", "No recovery key is available.");
      }
      return { key: value["key"], groups: value["groups"].filter((g): g is string => typeof g === "string") };
    });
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
