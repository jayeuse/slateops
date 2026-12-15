// Mock host implementing PROTOCOL.md section 10 from the contract fixtures.
// Dev and test builds only (see vite.config.ts __UI_MOCK__ and src/ipc/host.ts).
// The mock replays fixture `emits` with $id/$at filled in. There is no other
// mock data: every value on a screen comes from a fixture under
// infra/windows/installer/app/contract/.

import type { HostEvent, Transport } from "./client";

interface CallMessage {
  v: 1;
  id: string;
  type: "call";
  method: string;
  params: Record<string, unknown>;
}

function isCall(value: unknown): value is CallMessage {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return m["v"] === 1 && m["type"] === "call" && typeof m["id"] === "string" && typeof m["method"] === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ok(id: string, value: Record<string, unknown>): Record<string, unknown> {
  return { v: 1, id, type: "result", ok: true, value };
}

function fail(id: string, code: string, message: string): Record<string, unknown> {
  return { v: 1, id, type: "result", ok: false, error: { code, message } };
}

// Every contract fixture the mock replays, loaded eagerly in dev/test builds
// only. Production builds alias this module to mock-stub.ts, so no fixture
// ships in the exe. Schema files are not loaded (the C# ContractSchemaTests
// own them).
const modules: Record<string, unknown> = {
  ...import.meta.glob("../../../contract/helper/**/*.json", { eager: true, import: "default" }),
  ...import.meta.glob("../../../contract/flows/**/*.json", { eager: true, import: "default" }),
  ...import.meta.glob("../../../contract/ipc/**/*.json", { eager: true, import: "default" }),
  ...import.meta.glob("../../../contract/events/**/*.json", { eager: true, import: "default" }),
};

function loadFixture(path: string): Record<string, unknown> {
  const found: unknown = modules[`../../../contract/${path}`];
  if (!isRecord(found)) throw new Error(`Missing contract fixture: ${path}`);
  const copy: Record<string, unknown> = { ...found };
  delete copy["$source"];
  return copy;
}

interface FlowEmit {
  v: 1;
  type: "event";
  event: string;
  data: Record<string, unknown>;
}

function flowEmits(path: string): FlowEmit[] {
  const fixture = loadFixture(path);
  const raw = fixture["emits"];
  if (!Array.isArray(raw)) throw new Error(`Flow fixture has no emits: ${path}`);
  const out: FlowEmit[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const data: unknown = item["data"];
    if (!isRecord(data)) continue;
    out.push({ v: 1, type: "event", event: String(item["event"]), data: { ...data } });
  }
  return out;
}

function withIds(emits: FlowEmit[], flowId: string): Record<string, unknown>[] {
  return emits.map((emit) => {
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(emit.data)) {
      if (value === "$id") data[key] = flowId;
      else if (value === "$at") data[key] = Date.now();
      else data[key] = value;
    }
    return { v: 1, type: "event", event: emit.event, data };
  });
}

export interface MockOptions {
  theme: "light" | "dark";
  dpi: number;
  paceMs?: number;
}

export interface MockCase {
  /** ipc/app.init fixture path. */
  init: string;
  /** Flow fixtures auto-replayed once after app.init (for screens that show a flow result). */
  autoFlows?: string[];
  /** Flow name -> flow fixture path (overrides the default per-flow case). */
  flows?: Record<string, string>;
  /** query.* method -> helper fixture path (overrides the default case). */
  queries?: Record<string, string>;
  /** app.notices answer (no contract fixture exists, so the default is empty). */
  notices?: { thirdParty: string; sourceOffer: string };
  /** First recovery.get fails until a key flow runs (tests the setup.newKey pull path). */
  recoveryMissing?: boolean;
  keyFixture?: string;
  paceMs?: number;
  autoDelayMs?: number;
}

const DEFAULT_FLOWS: Record<string, string> = {
  "setup.check": "flows/setup.check/ready.json",
  "setup.preparePc": "flows/setup.preparePc/no-restart.json",
  "setup.removal": "flows/setup.removal/close-ok.json",
  "setup.newKey": "flows/setup.newKey/ok.json",
  "update.run": "flows/update.run/ok.json",
  "maint.status": "flows/maint.status/ok.json",
  "maint.email": "flows/maint.email/ok.json",
  "maint.backup": "flows/maint.backup/ok.json",
  "maint.newKey": "flows/maint.newKey/ok.json",
  "maint.repair": "flows/maint.repair/ok.json",
  "maint.restore": "flows/maint.restore/ok.json",
  "maint.adminPassword": "flows/maint.adminPassword/ok.json",
  "report.save": "flows/report.save/with-linux.json",
};

const DEFAULT_QUERIES: Record<string, string> = {
  "query.drives": "helper/drives/listed.two-fixed.json",
  "query.keptRead": "helper/kept-read/none.json",
  "query.dataCheck": "helper/data-check/ready.json",
  "query.nameCheck": "helper/name-check/free.json",
  "query.driveCheck": "helper/drive-check/ready.json",
  "query.providerDetect": "helper/provider-detect/gmail.json",
  "query.uninstallInfo": "helper/uninstall-info/info.json",
  "query.securityCode": "helper/security-code/found.json",
};

export const MOCKS: Record<string, MockCase> = {
  // ---- Setup ----
  "setup-s01": { init: "ipc/app.init/setup-s01.json" },
  "setup-s01-unsafe": { init: "ipc/app.init/setup-unsafe.json" },
  "setup-s01-cleanup": { init: "ipc/app.init/setup-s01-cleanup.json", flows: { "setup.removal": "flows/setup.removal/start-cleanup.json" } },
  "setup-s01-cleanup-failed": { init: "ipc/app.init/setup-s01-cleanup.json", flows: { "setup.removal": "flows/setup.removal/close-keep-failed.json" } },
  "setup-s02": { init: "ipc/app.init/setup-s01.json", flows: { "setup.check": "flows/setup.check/ready.json" } },
  "setup-s02-welcome": { init: "ipc/app.init/setup-s02-welcome-back.json" },
  "setup-s03": { init: "ipc/app.init/setup-s01.json", autoFlows: ["setup.check"] , flows: { "setup.check": "flows/setup.check/not-suitable.json" } },
  "setup-s04": { init: "ipc/app.init/setup-s01.json" },
  "setup-s05-restart": { init: "ipc/app.init/setup-s01.json", flows: { "setup.preparePc": "flows/setup.preparePc/restart.json" } },
  "setup-s05-no-restart": { init: "ipc/app.init/setup-s01.json" },
  "setup-s05-other-user": {
    init: "ipc/app.init/setup-s01.json",
    flows: { "setup.preparePc": "flows/setup.preparePc/resume-other-user.json" },
  },
  "setup-s06": { init: "ipc/app.init/setup-resume-s07.json" },
  "setup-s06-key": { init: "ipc/app.init/setup-resume-s14.json" },
  "setup-s07": { init: "ipc/app.init/setup-s01.json" },
  "setup-s07-kept": { init: "ipc/app.init/setup-s01.json", queries: { "query.keptRead": "helper/kept-read/kept.json" } },
  "setup-s07-kept-newer": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.keptRead": "helper/kept-read/kept_newer.json" },
  },
  "setup-s07-kept-older": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.keptRead": "helper/kept-read/kept_older.json" },
  },
  "setup-s07-kept-unreadable": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.keptRead": "helper/kept-read/kept_unreadable.json" },
  },
  "setup-s07-parent-unsafe": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.dataCheck": "helper/data-check/data_folder_parent_unsafe.json" },
  },
  "setup-s07-not-empty": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.dataCheck": "helper/data-check/not_empty.json" },
  },
  "setup-s08": { init: "ipc/app.init/setup-s01.json" },
  "setup-s10": { init: "ipc/app.init/setup-s01.json" },
  "setup-s10-not-writable": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.driveCheck": "helper/drive-check/not_writable.json" },
  },
  "setup-s13-provisioning": {
    init: "ipc/app.init/setup-s01.json",
    autoFlows: ["setup.install"],
    flows: { "setup.install": "flows/setup.install/fail-install-provisioning.json" },
  },
  "setup-s13-https": {
    init: "ipc/app.init/setup-s01.json",
    autoFlows: ["setup.install"],
    flows: { "setup.install": "flows/setup.install/fail-https.json" },
  },
  "setup-s13-prepare-data": {
    init: "ipc/app.init/setup-s01.json",
    autoFlows: ["setup.install"],
    flows: { "setup.install": "flows/setup.install/fail-prepare-data.json" },
  },
  "setup-s14": { init: "ipc/app.init/setup-s01.json" },
  "setup-s14-missing": {
    init: "ipc/app.init/setup-resume-s14.json",
    recoveryMissing: true,
    flows: { "setup.install": "flows/setup.install/fresh-key-missing.json" },
  },
  "setup-s15": {
    init: "ipc/app.init/setup-s01.json",
    autoFlows: ["setup.install"],
    flows: { "setup.install": "flows/setup.install/fresh-ok.json" },
  },
  "setup-journey": { init: "ipc/app.init/setup-s01.json" },
  "setup-journey-kept": {
    init: "ipc/app.init/setup-s01.json",
    queries: { "query.keptRead": "helper/kept-read/kept.json" },
  },
  // ---- Update ----
  "update-m05": { init: "ipc/app.init/update-m05.json" },
  "update-running": { init: "ipc/app.init/update-m05.json", paceMs: 120 },
  "update-rolled-back": {
    init: "ipc/app.init/update-m05.json",
    autoFlows: ["update.run"],
    flows: { "update.run": "flows/update.run/rolled-back.json" },
  },
  "update-slow": {
    init: "ipc/app.init/update-m05.json",
    autoFlows: ["update.run"],
    flows: { "update.run": "flows/update.run/slow.json" },
    paceMs: 120,
  },
  // ---- Maintenance ----
  "maint-m01": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-m01-not-started": {
    init: "ipc/app.init/maintenance-m01.json",
    flows: { "maint.status": "flows/maint.status/not-started.json" },
  },
  "maint-m02": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-m03": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-m03-key": { init: "ipc/app.init/maintenance-m01.json", flows: { "maint.backup": "flows/maint.backup/ok.json" } },
  "maint-m04-confirm": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-m04-key": { init: "ipc/app.init/maintenance-m01.json", flows: { "maint.newKey": "flows/maint.newKey/ok.json" } },
  "maint-restore-confirm": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-restore-running": { init: "ipc/app.init/maintenance-m01.json", paceMs: 150 },
  "maint-restore-done": {
    init: "ipc/app.init/maintenance-m01.json",
    autoFlows: ["maint.restore"],
    flows: { "maint.restore": "flows/maint.restore/ok.json" },
  },
  "maint-adminpw": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-stop-confirm": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-code": { init: "ipc/app.init/maintenance-m01.json" },
  "maint-not-installed": { init: "ipc/app.init/maintenance-not-installed.json" },
  // ---- Uninstall ----
  "uninstall-u01": { init: "ipc/app.init/uninstall-u01.json" },
  "uninstall-u03": { init: "ipc/app.init/uninstall-u01.json", paceMs: 200 },
  "uninstall-u04-kept": {
    init: "ipc/app.init/uninstall-u01.json",
    autoFlows: ["uninstall.run"],
    flows: { "uninstall.run": "flows/uninstall.run/keep-ok.json" },
  },
  "uninstall-u04-deleted": {
    init: "ipc/app.init/uninstall-u01.json",
    autoFlows: ["uninstall.run"],
    flows: { "uninstall.run": "flows/uninstall.run/delete-ok.json" },
  },
  "uninstall-u04-keep-failed": {
    init: "ipc/app.init/uninstall-u01.json",
    autoFlows: ["uninstall.run"],
    flows: { "uninstall.run": "flows/uninstall.run/keep-failed.json" },
  },
  "uninstall-journey": { init: "ipc/app.init/uninstall-u01.json" },
};

export function mockNames(): string[] {
  return Object.keys(MOCKS).sort();
}

/** Params-aware default: the install/kept, power job and uninstall choices pick the case. */
function defaultFlowFixture(flow: string, params: Record<string, unknown>): string | null {
  if (flow === "setup.install") {
    const kept = (params["params"] as Record<string, unknown> | undefined)?.["kept"] === true;
    return kept ? "flows/setup.install/kept-ok.json" : "flows/setup.install/fresh-ok.json";
  }
  if (flow === "maint.power") {
    const job = (params["params"] as Record<string, unknown> | undefined)?.["job"];
    return job === "start" ? "flows/maint.power/start.json" : "flows/maint.power/stop.json";
  }
  if (flow === "uninstall.run") {
    const inner = params["params"] as Record<string, unknown> | undefined;
    if (inner?.["keep"] === true) return "flows/uninstall.run/keep-ok.json";
    if (inner?.["deleteBackups"] === true) return "flows/uninstall.run/delete-backups.json";
    return "flows/uninstall.run/delete-ok.json";
  }
  return DEFAULT_FLOWS[flow] ?? null;
}

function genericDone(flow: string): FlowEmit[] {
  return [
    { v: 1, type: "event", event: "flow.step", data: { flowId: "$id", flow, step: "run", n: 1, total: 1, milestone: 0, state: "start", at: "$at" } },
    { v: 1, type: "event", event: "flow.step", data: { flowId: "$id", flow, step: "run", n: 1, total: 1, milestone: 0, state: "done", at: "$at" } },
    { v: 1, type: "event", event: "flow.done", data: { flowId: "$id", flow, outcome: "ok", code: "ok", values: {}, at: "$at" } },
  ];
}

export class MockTransport implements Transport {
  private readonly spec: MockCase;
  private readonly options: MockOptions;
  private readonly listeners = new Set<(message: unknown) => void>();
  private readonly secrets = new Set<string>();
  private readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  private readonly flowNames = new Map<string, string>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private flowSeq = 0;
  private keyReady: boolean;
  private readonly paceMs: number;

  constructor(scenarioName: string, options: MockOptions) {
    const found = MOCKS[scenarioName];
    if (found === undefined) throw new Error(`Unknown mock: ${scenarioName}`);
    this.spec = found;
    this.options = options;
    this.paceMs = options.paceMs ?? found.paceMs ?? 5;
    this.keyReady = found.recoveryMissing !== true;
  }

  /** Every call the UI made, in order (tests assert the typed params). */
  get sentCalls(): { method: string; params: Record<string, unknown> }[] {
    return this.calls;
  }

  /** Tests push a host event straight into the client (for example a foreign flowId). */
  pushEvent(event: Record<string, unknown>): void {
    this.later(1, () => {
      this.emit(event);
    });
  }

  onMessage(handler: (message: unknown) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  postMessage(message: CallMessage): void {
    if (!isCall(message)) return;
    this.calls.push({ method: message.method, params: message.params });
    const answer = this.answer(message.method, message.params);
    this.later(5, () => {
      this.emit(answer(message.id));
      if (message.method === "app.init") this.startAutoFlows();
    });
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private later(ms: number, fn: () => void): void {
    this.timers.push(setTimeout(fn, ms));
  }

  private emit(message: unknown): void {
    for (const listener of this.listeners) listener(message);
  }

  private startAutoFlows(): void {
    const names = this.spec.autoFlows ?? [];
    const delay = 120;
    for (const [index, flow] of names.entries()) {
      this.later(delay + index * 20, () => {
        this.replayFlow(flow, this.nextFlowId());
      });
    }
  }

  private nextFlowId(): string {
    this.flowSeq += 1;
    return `flow-mock-${String(this.flowSeq)}`;
  }

  private replayFlow(flow: string, flowId: string): void {
    const path = this.spec.flows?.[flow] ?? defaultFlowFixture(flow, this.lastStartParams(flow)) ?? null;
    const emits = path === null ? genericDone(flow) : flowEmits(path);
    if (flow === "setup.newKey" || flow === "maint.newKey" || flow === "maint.backup") this.keyReady = true;
    const stamped = withIds(emits, flowId);
    for (const [index, emit] of stamped.entries()) {
      this.later(index * this.paceMs, () => {
        this.emit(emit);
      });
    }
  }

  private lastStartParams(flow: string): Record<string, unknown> {
    const calls = this.calls.filter((c) => c.method === "flow.start");
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      const params = calls[i]?.params;
      if (isRecord(params) && params["flow"] === flow) return params;
    }
    return {};
  }

  private answer(
    method: string,
    params: Record<string, unknown>,
  ): (id: string) => Record<string, unknown> {
    switch (method) {
      case "app.init": {
        const value = loadFixture(this.spec.init);
        return (id) =>
          ok(id, {
            ...value,
            theme: this.options.theme,
            dpiScale: this.options.dpi,
          });
      }
      case "flow.start": {
        const flow = typeof params["flow"] === "string" ? params["flow"] : "unknown";
        const flowId = this.nextFlowId();
        this.flowNames.set(flowId, flow);
        if (flow === "setup.newKey" || flow === "maint.newKey" || flow === "maint.backup") this.keyReady = true;
        return (id) => {
          this.later(5, () => {
            this.replayFlow(flow, flowId);
          });
          return ok(id, { flowId });
        };
      }
      case "flow.cancel": {
        const flowId = typeof params["flowId"] === "string" ? params["flowId"] : "";
        const flow = this.flowNames.get(flowId) ?? "unknown";
        return (id) => {
          this.later(5, () => {
            this.emit({
              v: 1,
              type: "event",
              event: "flow.done",
              data: { flowId, flow, outcome: "cancelled", code: "cancelled" },
            });
          });
          return ok(id, {});
        };
      }
      case "app.openExternal":
      case "app.openSettings":
      case "app.showInFolder":
      case "app.close":
      case "app.setBusy":
      case "registration.apply":
      case "resume.register":
      case "resume.clear":
      case "log.append":
      case "secret.clear":
      case "recovery.print":
      case "recovery.discard":
        if (method === "secret.clear" && typeof params["name"] === "string") {
          this.secrets.delete(params["name"]);
        }
        return (id) => ok(id, {});
      case "secret.set": {
        const name = params["name"];
        // The value is held only to answer secret.has; it is never logged,
        // echoed, or put in an event.
        if (typeof name === "string") this.secrets.add(name);
        if (typeof params["value"] !== "string" || typeof name !== "string") {
          return (id) => fail(id, "params_invalid", "A secret needs a name and a value.");
        }
        return (id) => ok(id, {});
      }
      case "secret.has":
        return (id) =>
          ok(id, { set: typeof params["name"] === "string" && this.secrets.has(params["name"]) });
      case "app.notices":
        return (id) => ok(id, this.spec.notices ?? { thirdParty: "", sourceOffer: "" });
      case "recovery.get": {
        if (!this.keyReady) return (id) => fail(id, "recovery_key_missing", "No recovery key is available.");
        const keyFixture = loadFixture(this.spec.keyFixture ?? "events/recovery.key/one.json");
        const data: unknown = keyFixture["data"];
        if (!isRecord(data) || typeof data["key"] !== "string" || !Array.isArray(data["groups"])) {
          return (id) => fail(id, "recovery_key_missing", "No recovery key is available.");
        }
        const groups = data["groups"].filter((g): g is string => typeof g === "string");
        return (id) => ok(id, { key: data["key"], groups });
      }
      case "recovery.save": {
        const drive = typeof params["drive"] === "string" ? params["drive"] : "";
        return (id) => ok(id, { path: `${drive}\\SlateOps-recovery-key.txt` });
      }
      case "recovery.listUsb": {
        const drivesFixture = loadFixture(this.spec.queries?.["query.drives"] ?? DEFAULT_QUERIES["query.drives"] ?? "");
        const values: unknown = drivesFixture["values"];
        const drives: { letter: string; label: string }[] = [];
        if (isRecord(values) && Array.isArray(values["drives"])) {
          for (const entry of values["drives"]) {
            if (!isRecord(entry)) continue;
            if (entry["drive_type"] !== "Removable") continue;
            if (typeof entry["letter"] !== "string") continue;
            drives.push({ letter: entry["letter"], label: "" });
          }
        }
        return (id) => ok(id, { drives });
      }
      case "dialog.pickFolder": {
        const initial = typeof params["initial"] === "string" ? params["initial"] : null;
        return (id) => ok(id, { path: initial });
      }
      case "dialog.saveFile":
        return (id) => ok(id, { path: null });
      default:
        break;
    }
    if (method.startsWith("query.")) {
      const path = this.spec.queries?.[method] ?? DEFAULT_QUERIES[method];
      if (path === undefined) return (id) => fail(id, "method_unknown", `The host does not know ${method}.`);
      const helper = loadFixture(path);
      const code: unknown = helper["code"];
      const messageKey: unknown = helper["message_key"];
      const values: unknown = helper["values"];
      if (typeof code !== "string" || typeof messageKey !== "string" || !isRecord(values)) {
        return (id) => fail(id, "params_invalid", "The helper reply is not a result.");
      }
      return (id) => ok(id, { code, message_key: messageKey, values });
    }
    return (id) => fail(id, "method_unknown", `The host does not know ${method}.`);
  }
}

export type { HostEvent };
