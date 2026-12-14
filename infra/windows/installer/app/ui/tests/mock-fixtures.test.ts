import { describe, expect, it } from "vitest";
import { HostClient } from "../src/ipc/client";
import { MockTransport, mockNames } from "../src/ipc/mock";
import initFixture from "#contract/ipc/app.init/setup-s01.json";

function waitFor(fn: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = (): void => {
      if (fn()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error("Timed out waiting for the mock host."));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

describe("mock host (INTEGRATION-SPEC 2, P2)", () => {
  it("rejects an unknown mock", () => {
    expect(() => new MockTransport("no-such-mock", { theme: "light", dpi: 1 })).toThrow();
  });

  it("answers app.init from the fixture with the harness theme and scale", async () => {
    const transport = new MockTransport("setup-s01", { theme: "dark", dpi: 1.5 });
    try {
      const client = new HostClient(transport, 1000);
      try {
        const init = await client.init();
        expect(init.version).toBe("1.2.3");
        expect(init.entry.screen).toBe("s01");
        expect(init.theme).toBe("dark");
        expect(init.dpiScale).toBe(1.5);
      } finally {
        client.dispose();
      }
    } finally {
      transport.dispose();
    }
  });

  it("resolves the #contract alias to the same init fixture", () => {
    expect(initFixture.version).toBe("1.2.3");
  });

  it("answers query.drives with the normalized helper envelope", async () => {
    const transport = new MockTransport("setup-s07", { theme: "light", dpi: 1 });
    try {
      const client = new HostClient(transport, 1000);
      try {
        const result = await client.queryDrives();
        expect(result.code).toBe("listed");
        expect(typeof result.message_key).toBe("string");
        const drives = ((result.values?.["drives"] ?? []) as { letter: string }[]);
        expect(drives.map((d) => d.letter)).toEqual(["D:", "E:", "F:"]);
      } finally {
        client.dispose();
      }
    } finally {
      transport.dispose();
    }
  });

  it("replays the setup.check emits and ends with flow.done ready", async () => {
    const transport = new MockTransport("setup-s02", { theme: "light", dpi: 1 });
    try {
      const client = new HostClient(transport, 1000);
      try {
        const dones: { code: string; values?: Record<string, unknown> }[] = [];
        const off = client.on("flow.done", (data) => {
          dones.push(data);
        });
        const started = await client.flowStart("setup.check", { kind: "check" });
        expect(typeof started.flowId).toBe("string");
        await waitFor(() => dones.length > 0);
        expect(dones[0]?.code).toBe("ready");
        off();
      } finally {
        client.dispose();
      }
    } finally {
      transport.dispose();
    }
  });

  it("picks the uninstall case from the typed params", async () => {
    for (const [params, result] of [
      [{ keep: true, deleteBackups: false }, "kept"],
      [{ keep: false, deleteBackups: false }, "deleted"],
    ] as const) {
      const transport = new MockTransport("uninstall-u01", { theme: "light", dpi: 1 });
      try {
        const client = new HostClient(transport, 1000);
        try {
          const dones: { values?: Record<string, unknown> }[] = [];
          const off = client.on("flow.done", (data) => {
            dones.push(data);
          });
          await client.flowStart("uninstall.run", { ...params });
          await waitFor(() => dones.length > 0);
          expect(dones[0]?.values?.["result"]).toBe(result);
          off();
        } finally {
          client.dispose();
        }
      } finally {
        transport.dispose();
      }
    }
  });

  it("pulls the recovery key, and reports a missing key until setup.newKey runs", async () => {
    const transport = new MockTransport("setup-s14-missing", { theme: "light", dpi: 1 });
    try {
      const client = new HostClient(transport, 1000);
      try {
        await expect(client.recoveryGet()).rejects.toMatchObject({ code: "recovery_key_missing" });
        await client.flowStart("setup.newKey", {});
        await waitFor(() => transport.sentCalls.some((c) => c.method === "flow.start"), 1000);
        const key = await client.recoveryGet();
        expect(key.key.startsWith("TEST-")).toBe(true);
      } finally {
        client.dispose();
      }
    } finally {
      transport.dispose();
    }
  });

  it("rejects an unknown query with method_unknown", async () => {
    const transport = new MockTransport("setup-s01", { theme: "light", dpi: 1 });
    try {
      const client = new HostClient(transport, 1000);
      try {
        await expect(client.query("query.nope")).rejects.toMatchObject({ code: "method_unknown" });
      } finally {
        client.dispose();
      }
    } finally {
      transport.dispose();
    }
  });

  it("names one mock per init and flow case the screens need", () => {
    const names = mockNames();
    expect(names).toContain("setup-s02");
    expect(names).toContain("setup-s14-missing");
    expect(names).toContain("update-rolled-back");
    expect(names).toContain("uninstall-u04-keep-failed");
  });
});
