import { describe, expect, it } from "vitest";
import { HostClient, type Transport } from "../src/ipc/client";
import { resolveScreen } from "../src/app-context";
import type { AppInit } from "../src/ipc/client";

function fakeTransport(): { transport: Transport; sent: unknown[]; push: (message: unknown) => void } {
  const sent: unknown[] = [];
  let handler: ((message: unknown) => void) | null = null;
  const push = (message: unknown): void => {
    if (handler !== null) handler(message);
  };
  return {
    sent,
    transport: {
      postMessage: (message) => {
        sent.push(message);
      },
      onMessage: (h) => {
        handler = h;
        return () => {
          handler = null;
        };
      },
    },
    push,
  };
}

describe("HostClient (PROTOCOL.md section 10)", () => {
  it("resolves calls by id and reports host errors", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const pending = client.query("query.drives");
    const call = fake.sent[0] as { id: string; method: string };
    expect(call.method).toBe("query.drives");
    fake.push({ v: 1, id: call.id, type: "result", ok: true, value: { code: "listed", message_key: "m", values: {} } });
    await expect(pending).resolves.toEqual({ code: "listed", message_key: "m", values: {} });
    const failing = client.flowCancel("flow-1");
    const call2 = fake.sent[1] as { id: string };
    fake.push({ v: 1, id: call2.id, type: "result", ok: false, error: { code: "flow_busy", message: "Busy." } });
    await expect(failing).rejects.toMatchObject({ code: "flow_busy" });
    client.dispose();
  });

  it("flow.start uses the v2 method and validates the flowId envelope", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const pending = client.flowStart("setup.check", { kind: "check" });
    const call = fake.sent[0] as { id: string; method: string; params: Record<string, unknown> };
    expect(call.method).toBe("flow.start");
    expect(call.params).toEqual({ flow: "setup.check", params: { kind: "check" } });
    fake.push({ v: 1, id: call.id, type: "result", ok: true, value: { flowId: "flow-9" } });
    await expect(pending).resolves.toEqual({ flowId: "flow-9" });

    const broken = client.flowStart("setup.check", {});
    const call2 = fake.sent[1] as { id: string };
    fake.push({ v: 1, id: call2.id, type: "result", ok: true, value: {} });
    await expect(broken).rejects.toMatchObject({ code: "params_invalid" });
    client.dispose();
  });

  it("recovery.get pulls the key and reports a missing key", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const pending = client.recoveryGet();
    const call = fake.sent[0] as { id: string; method: string };
    expect(call.method).toBe("recovery.get");
    fake.push({ v: 1, id: call.id, type: "result", ok: false, error: { code: "recovery_key_missing", message: "No key." } });
    await expect(pending).rejects.toMatchObject({ code: "recovery_key_missing" });
    client.dispose();
  });

  it("delivers flow events to subscribers and ignores stray messages", () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const seen: unknown[] = [];
    const off = client.on("flow.done", (data) => {
      seen.push(data);
    });
    fake.push({ v: 1, type: "event", event: "flow.done", data: { flowId: "f", flow: "setup.check", outcome: "ok", code: "ready" } });
    fake.push({ v: 1, type: "event", event: "other", data: {} });
    fake.push({ nonsense: true });
    expect(seen).toHaveLength(1);
    off();
    fake.push({ v: 1, type: "event", event: "flow.done", data: { flowId: "f", flow: "setup.check", outcome: "ok", code: "ready" } });
    expect(seen).toHaveLength(1);
    client.dispose();
  });

  it("rejects a call the host never answers", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 20);
    await expect(client.init()).rejects.toMatchObject({ code: "timeout" });
    client.dispose();
  });
});

describe("screen routing (PROTOCOL.md section 10.1)", () => {
  const base: AppInit = {
    mode: "setup",
    version: "1.2.3",
    wslVersion: "2.5.4.0",
    installedVersion: null,
    runId: "install-20261214T000000Z-aaaa01",
    entry: { screen: "s07", next: null, welcomeBack: false, cleanup: false, newRecoveryKey: false, unsafeCode: null },
    address: null,
    theme: "light",
    highContrast: false,
    dpiScale: 1,
    osBuild: 26100,
    locale: "en",
    devBuild: false,
  };
  it("follows the host entry screen, then the mode default", () => {
    expect(resolveScreen(base)).toBe("s07");
    expect(resolveScreen({ ...base, entry: { ...base.entry, screen: "m01-not-installed" } })).toBe("m01-not-installed");
    expect(resolveScreen({ ...base, mode: "update", entry: { ...base.entry, screen: "" } })).toBe("m05");
    expect(resolveScreen({ ...base, mode: "maintenance", entry: { ...base.entry, screen: "" } })).toBe("m01");
    expect(resolveScreen({ ...base, mode: "uninstall", entry: { ...base.entry, screen: "" } })).toBe("u01");
  });
});
