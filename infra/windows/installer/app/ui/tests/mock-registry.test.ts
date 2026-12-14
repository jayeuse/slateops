import { describe, expect, it } from "vitest";
import { HostClient } from "../src/ipc/client";
import { MOCKS, MockTransport } from "../src/ipc/mock";

// Every mock the screenshots and tests use must resolve to real fixtures:
// a typo in a path would otherwise fail silently in CI screenshots.
describe("mock registry (screenshots and tests share the fixtures)", () => {
  it("every mock init, flow, and query resolves", async () => {
    for (const [name, spec] of Object.entries(MOCKS)) {
      const transport = new MockTransport(name, { theme: "light", dpi: 1 });
      const client = new HostClient(transport, 2000);
      try {
        const init = await client.init();
        expect(typeof init.version, `${name} init`).toBe("string");
        expect(typeof init.runId, `${name} runId`).toBe("string");
        for (const flow of [...Object.keys(spec.flows ?? {}), ...(spec.autoFlows ?? [])]) {
          const started = await client.flowStart(flow, {});
          expect(typeof started.flowId, `${name} ${flow}`).toBe("string");
        }
        for (const query of Object.keys(spec.queries ?? {})) {
          const result = await client.query(query, query === "query.keptRead" ? { dataRoot: "D:\\SlateOps" } : {});
          expect(typeof result.code, `${name} ${query}`).toBe("string");
        }
      } finally {
        client.dispose();
        transport.dispose();
      }
    }
  });

  it("every default query and flow resolves", async () => {
    const transport = new MockTransport("setup-s01", { theme: "light", dpi: 1 });
    const client = new HostClient(transport, 2000);
    try {
      for (const query of ["query.drives", "query.keptRead", "query.dataCheck", "query.nameCheck", "query.driveCheck", "query.providerDetect", "query.uninstallInfo", "query.securityCode"]) {
        const result = await client.query(query, {});
        expect(typeof result.code, query).toBe("string");
        expect(typeof result.message_key, `${query} envelope`).toBe("string");
      }
      for (const flow of ["setup.check", "setup.preparePc", "setup.install", "setup.removal", "setup.newKey", "update.run", "maint.status", "maint.email", "maint.backup", "maint.newKey", "maint.repair", "maint.restore", "maint.adminPassword", "maint.power", "report.save", "uninstall.run", "setup.fix", "setup.restart", "setup.keySaved"]) {
        const started = await client.flowStart(flow, flow === "maint.power" ? { job: "stop" } : flow === "uninstall.run" ? { keep: true } : {});
        expect(typeof started.flowId, flow).toBe("string");
      }
    } finally {
      client.dispose();
      transport.dispose();
    }
  });
});
