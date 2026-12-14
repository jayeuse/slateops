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

describe("HostClient (PROTOCOL.md section 3)", () => {
  it("resolves calls by id and reports host errors", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const pending = client.helperRun("check");
    const call = fake.sent[0] as { id: string; method: string };
    expect(call.method).toBe("helper.run");
    fake.push({ v: 1, id: call.id, type: "result", ok: true, value: { code: "ready" } });
    await expect(pending).resolves.toEqual({ code: "ready" });
    const failing = client.execCancel("job-1");
    const call2 = fake.sent[1] as { id: string };
    fake.push({ v: 1, id: call2.id, type: "result", ok: false, error: { code: "refused", message: "No." } });
    await expect(failing).rejects.toMatchObject({ code: "refused" });
    client.dispose();
  });

  it("delivers events to subscribers and ignores stray messages", () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const seen: unknown[] = [];
    const off = client.on("exec.done", (data) => {
      seen.push(data);
    });
    fake.push({ v: 1, type: "event", event: "exec.done", data: { jobId: "j", ok: true, code: "done" } });
    fake.push({ v: 1, type: "event", event: "other", data: {} });
    fake.push({ nonsense: true });
    expect(seen).toHaveLength(1);
    off();
    fake.push({ v: 1, type: "event", event: "exec.done", data: { jobId: "j", ok: true, code: "done" } });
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

describe("screen routing", () => {
  const base: AppInit = {
    mode: "setup",
    resume: false,
    version: "1.1.0",
    runId: "install-20261118T090000Z-abc123",
    theme: "light",
    highContrast: false,
    dpiScale: 1,
    osBuild: "22631",
    locale: "en",
    devBuild: true,
  };
  it("follows the host entry screen, then the mode default", () => {
    expect(resolveScreen({ ...base, entry: { screen: "s07" } })).toBe("s07");
    expect(resolveScreen({ ...base })).toBe("s01");
    expect(resolveScreen({ ...base, mode: "update" })).toBe("m05");
    expect(resolveScreen({ ...base, mode: "maintenance" })).toBe("m01");
    expect(resolveScreen({ ...base, mode: "uninstall" })).toBe("u01");
  });
});
