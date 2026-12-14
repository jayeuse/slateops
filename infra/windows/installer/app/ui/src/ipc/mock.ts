// Mock host implementing PROTOCOL.md from scenario fixtures. Dev and test
// builds only (see vite.config.ts __UI_MOCK__ and src/ipc/host.ts).

import type { HostEvent, Transport } from "./client";
import { SCENARIOS, type Scenario } from "./scenarios";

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

function ok(id: string, value: Record<string, unknown>): Record<string, unknown> {
  return { v: 1, id, type: "result", ok: true, value };
}

function fail(id: string, code: string, message: string): Record<string, unknown> {
  return { v: 1, id, type: "result", ok: false, error: { code, message } };
}

export interface MockOptions {
  theme: "light" | "dark";
  dpi: number;
}

export class MockTransport implements Transport {
  private readonly scenario: Scenario;
  private readonly options: MockOptions;
  private readonly listeners = new Set<(message: unknown) => void>();
  private readonly secrets = new Set<string>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private jobSeq = 0;

  constructor(scenarioName: string, options: MockOptions) {
    const found = SCENARIOS[scenarioName];
    if (found === undefined) throw new Error(`Unknown mock scenario: ${scenarioName}`);
    this.scenario = found;
    this.options = options;
  }

  onMessage(handler: (message: unknown) => void): () => void {
    this.listeners.add(handler);
    // Scripted scenario events (recovery key, etc.) start flowing after init.
    for (const item of this.scenario.events) {
      this.later(item.delayMs, () => {
        this.emit({ v: 1, type: "event", event: item.event, data: item.data });
      });
    }
    return () => {
      this.listeners.delete(handler);
    };
  }

  postMessage(message: CallMessage): void {
    if (!isCall(message)) return;
    const answer = this.answer(message.method, message.params);
    this.later(5, () => {
      this.emit(answer(message.id));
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

  private answer(
    method: string,
    params: Record<string, unknown>,
  ): (id: string) => Record<string, unknown> {
    switch (method) {
      case "app.init":
        return (id) =>
          ok(id, {
            mode: this.scenario.mode,
            resume: false,
            version: "1.1.0",
            runId: "install-20261118T090000Z-abc123",
            installedVersion: this.scenario.mode === "setup" ? undefined : "1.0.1",
            theme: this.options.theme,
            highContrast: false,
            dpiScale: this.options.dpi,
            osBuild: "22631",
            locale: "en",
            entry: { screen: this.scenario.screen },
            devBuild: true,
            mockSeed: this.scenario.seed,
          });
      case "app.openExternal":
      case "app.close":
      case "app.setBusy":
      case "registration.apply":
      case "resume.register":
      case "resume.clear":
      case "log.append":
      case "secret.clear":
      case "recovery.print":
      case "recovery.discard":
      case "exec.cancel":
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
      case "helper.run":
        return (id) => ok(id, this.helperAnswer(params));
      case "helper.runLong":
        return (id) => ok(id, { jobId: this.nextJobId() });
      case "exec.start": {
        const jobId = this.nextJobId();
        const job = typeof params["job"] === "string" ? params["job"] : "job";
        this.playScript(jobId, job);
        return (id) => ok(id, { jobId, requestId: `req-${jobId}` });
      }
      case "recovery.save": {
        const drive = typeof params["drive"] === "string" ? params["drive"] : "F:";
        return (id) => ok(id, { path: `${drive}\\SlateOps-recovery-key.txt` });
      }
      case "recovery.listUsb": {
        const usb: unknown = this.scenario.seed["usb"];
        const drives: { letter: string; label: string }[] = [];
        if (Array.isArray(usb)) {
          for (const entry of usb) {
            if (typeof entry !== "object" || entry === null) continue;
            const record = entry as Record<string, unknown>;
            if (typeof record["letter"] !== "string" || typeof record["label"] !== "string") continue;
            drives.push({ letter: record["letter"], label: record["label"] });
          }
        } else {
          drives.push({ letter: "F:", label: "Backup USB" });
        }
        return (id) => ok(id, { drives });
      }
      case "dialog.pickFolder": {
        const initial = typeof params["initial"] === "string" ? params["initial"] : null;
        return (id) => ok(id, { path: initial ?? "D:\\SlateOps" });
      }
      case "dialog.saveFile":
        return (id) => ok(id, { path: "C:\\Users\\alex\\Desktop\\SlateOps-report.zip" });
      default:
        return (id) => fail(id, "method_unknown", `The host does not know ${method}.`);
    }
  }

  private helperAnswer(params: Record<string, unknown>): Record<string, unknown> {
    const action = params["action"];
    if (typeof action !== "string") return { code: "params_invalid" };
    const override = this.scenario.helper[action];
    if (override !== undefined) return override;
    switch (action) {
      case "drives":
        return {
          code: "listed",
          drives: [
            { letter: "C:", drive_type: "Fixed", file_system: "NTFS", free_bytes: 30064771072 },
            { letter: "D:", drive_type: "Fixed", file_system: "NTFS", free_bytes: 256624295936 },
            { letter: "E:", drive_type: "Fixed", file_system: "NTFS", free_bytes: 962072674304 },
          ],
        };
      case "name-check":
        return { code: "free" };
      case "printers":
        return {
          code: "listed",
          printers: [{ name: "Office Printer", default: true, writes_file: false }],
        };
      case "provider-detect":
        return { code: "detected", provider: "gmail" };
      case "security-code":
        return { code: "ready", security_code: "482 913" };
      case "data-check":
      case "drive-check":
      case "prepare-backup":
      case "r7":
        return { code: "ready" };
      case "report-collect":
      case "report-zip":
        return { code: "ready", path: "C:\\Users\\alex\\Desktop\\SlateOps-report.zip" };
      default:
        return { code: "ready" };
    }
  }

  private nextJobId(): string {
    this.jobSeq += 1;
    return `job-mock-${String(this.jobSeq)}`;
  }

  private playScript(jobId: string, job: string): void {
    for (const item of this.scenario.progressScript) {
      this.later(item.delayMs, () => {
        if (item.kind === "progress") {
          const event: HostEvent = {
            name: "exec.progress",
            data: {
              jobId,
              job: item.job ?? job,
              key: item.key ?? "",
              n: item.n ?? 0,
              total: item.total ?? 0,
              state: item.state ?? "start",
              at: item.delayMs,
            },
          };
          this.emit({ v: 1, type: "event", event: event.name, data: event.data });
        } else if (item.kind === "slow") {
          this.emit({ v: 1, type: "event", event: "exec.slow", data: { jobId, afterMs: item.afterMs ?? 0 } });
        } else {
          this.emit({
            v: 1,
            type: "event",
            event: "exec.done",
            data: { jobId, ok: item.ok ?? true, code: item.code ?? "done", detail: item.detail ?? "" },
          });
        }
      });
    }
  }
}
