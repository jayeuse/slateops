import { describe, expect, it } from "vitest";
import { HostClient, type Transport } from "../src/ipc/client";
import { startInstallJob } from "../src/ipc/install-start";

function fakeHost(failMethod: string | null, failCode: string): { client: HostClient; dispose: () => void } {
  let handler: ((message: unknown) => void) | null = null;
  const transport: Transport = {
    postMessage: (message) => {
      const m = message as { id: string; method: string };
      const reply =
        m.method === failMethod
          ? { v: 1, id: m.id, type: "result", ok: false, error: { code: failCode, message: "No." } }
          : m.method === "exec.start"
            ? { v: 1, id: m.id, type: "result", ok: true, value: { jobId: "j", requestId: "r" } }
            : { v: 1, id: m.id, type: "result", ok: true, value: {} };
      setTimeout(() => {
        handler?.(reply);
      }, 0);
    },
    onMessage: (h) => {
      handler = h;
      return () => {
        handler = null;
      };
    },
  };
  const client = new HostClient(transport, 1000);
  return { client, dispose: () => { client.dispose(); } };
}

describe("install start (setup s11)", () => {
  it("resolves when secret.set and exec.start succeed", async () => {
    const { client, dispose } = fakeHost(null, "");
    await expect(startInstallJob(client, { run_id: "r", version: "v", answers: {} }, ["adminPassword"], "fake-password-12")).resolves.toBeUndefined();
    dispose();
  });

  it("rejects with the code when exec.start is refused and never swallows it", async () => {
    const { client, dispose } = fakeHost("exec.start", "job_unknown");
    await expect(startInstallJob(client, { run_id: "r" }, ["adminPassword"], "fake-password-12")).rejects.toMatchObject({ code: "job_unknown" });
    dispose();
  });

  it("rejects with the code when secret.set is refused", async () => {
    const { client, dispose } = fakeHost("secret.set", "password_invalid");
    await expect(startInstallJob(client, { run_id: "r" }, ["adminPassword"], "short")).rejects.toMatchObject({ code: "password_invalid" });
    dispose();
  });
});
