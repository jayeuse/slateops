import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderMock } from "./helpers";

describe("mode routing from init (I-UI-2)", () => {
  const cases: [string, string][] = [
    ["setup-s01", "s01"],
    ["setup-s01-cleanup", "s01"],
    ["setup-s01-unsafe", "s01"],
    ["setup-s02-welcome", "s02"],
    ["setup-s06", "s06"],
    ["setup-s06-key", "s06"],
    ["maint-m01", "m01"],
    ["maint-not-installed", "m01-not-installed"],
    ["update-m05", "m05"],
    ["uninstall-u01", "u01"],
  ];
  for (const [mock, screen] of cases) {
    it(`${mock} opens ${screen}`, async () => {
      const harness = await renderMock(mock);
      try {
        await waitFor(() => {
          expect(harness.state().screen).toBe(screen);
        });
        expect(harness.state().init.entry.screen).toBeDefined();
      } finally {
        harness.unmount();
      }
    });
  }
});

describe("maintenance home (I-UI-3 m01)", () => {
  it("shows the engine status from maint.status", async () => {
    const harness = await renderMock("maint-m01", "m01");
    try {
      expect(await harness.result.findByText("Running.")).toBeDefined();
      expect(await harness.result.findByText("https://test-org.local")).toBeDefined();
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start");
      expect(start?.params).toEqual({ flow: "maint.status", params: {} });
    } finally {
      harness.unmount();
    }
  });

  it("shows the not-started state from the fixture", async () => {
    const harness = await renderMock("maint-m01-not-started", "m01");
    try {
      expect(await harness.result.findByText(/Not started/)).toBeDefined();
    } finally {
      harness.unmount();
    }
  });

  it("repair runs the host flow and returns with a notice", async () => {
    const harness = await renderMock("maint-m01", "m01");
    try {
      await harness.result.findByText("Running.");
      await userEvent.click(harness.result.getByRole("button", { name: "Repair" }));
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "maint.repair");
      expect(start?.params).toEqual({ flow: "maint.repair", params: {} });
      await waitFor(
        () => {
          expect(harness.state().screen).toBe("m01");
        },
        { timeout: 8000 },
      );
      expect(await harness.result.findByText("Repair finished. Slate Operations starts again.")).toBeDefined();
    } finally {
      harness.unmount();
    }
  });

  it("restore confirms, runs, and shows the backup time", async () => {
    const harness = await renderMock("maint-m01", "m01");
    try {
      await harness.result.findByText("Running.");
      await userEvent.click(harness.result.getByRole("button", { name: "Restore" }));
      await userEvent.click(await harness.result.findByRole("button", { name: /Restore/ }));
      await waitFor(
        () => {
          expect(harness.transport.sentCalls.some((c) => c.method === "flow.start" && c.params["flow"] === "maint.restore")).toBe(true);
        },
        { timeout: 8000 },
      );
      await waitFor(
        () => {
          expect(harness.state().screen).toBe("m01-restore-done");
        },
        { timeout: 10000 },
      );
      expect(await harness.result.findByText("The latest backup is restored.")).toBeDefined();
      expect(await harness.result.findByText(/14 December 2026/)).toBeDefined();
    } finally {
      harness.unmount();
    }
  });

  it("admin password goes to secret.set and starts maint.adminPassword", async () => {
    const harness = await renderMock("maint-m01", "m01-adminpw");
    try {
      await userEvent.type(harness.result.getByLabelText("New password"), "Sup3r-secret-password!");
      await userEvent.type(harness.result.getByLabelText("Type it again"), "Sup3r-secret-password!");
      await userEvent.click(harness.result.getByRole("button", { name: "Change password" }));
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "secret.set" && c.params["name"] === "adminPassword")).toBe(true);
      });
      await waitFor(
        () => {
          expect(harness.transport.sentCalls.some((c) => c.method === "flow.start" && c.params["flow"] === "maint.adminPassword")).toBe(true);
        },
        { timeout: 8000 },
      );
      const stored = harness.state();
      expect(
        JSON.stringify({ notice: stored.notice }),
      ).not.toContain("Sup3r-secret-password!");
    } finally {
      harness.unmount();
    }
  });

  it("phone code comes from query.securityCode", async () => {
    const harness = await renderMock("maint-m01", "m01-code");
    try {
      expect(await harness.result.findByText(/Security code:/)).toBeDefined();
      expect(harness.transport.sentCalls.some((c) => c.method === "query.securityCode")).toBe(true);
    } finally {
      harness.unmount();
    }
  });
});

describe("update screens (I-UI-3 m05)", () => {
  it("shows installed and next versions from init and runs update.run", async () => {
    const harness = await renderMock("update-m05", "m05");
    try {
      expect(await harness.result.findByText(/Version 1\.0\.1 is installed\. This setup installs version 1\.2\.3\./)).toBeDefined();
      await userEvent.click(harness.result.getByRole("button", { name: /Update now/ }));
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "flow.start" && c.params["flow"] === "update.run")).toBe(true);
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "update.run");
      expect(start?.params).toEqual({ flow: "update.run", params: { version: "1.2.3" } });
      await waitFor(
        () => {
          expect(harness.state().screen).toBe("m05");
        },
        { timeout: 8000 },
      );
    } finally {
      harness.unmount();
    }
  });

  it("shows the rolled-back phase from the flow result", async () => {
    const harness = await renderMock("update-rolled-back", "m05");
    try {
      expect(await harness.result.findByText(/went back to version 1\.0\.1/, {}, { timeout: 8000 })).toBeDefined();
    } finally {
      harness.unmount();
    }
  });
});

describe("uninstall screens (I-UI-3 u01-u04)", () => {
  it("u01 shows the folder and disk from uninstallInfo", async () => {
    const harness = await renderMock("uninstall-u01", "u01");
    try {
      expect(await harness.result.findByText(/D:\\SlateOps\\kept/)).toBeDefined();
      expect(await harness.result.findByText(/60/)).toBeDefined();
      expect(harness.transport.sentCalls.some((c) => c.method === "query.uninstallInfo")).toBe(true);
    } finally {
      harness.unmount();
    }
  });

  it("delete journey runs uninstall.run and shows the kept result", async () => {
    const harness = await renderMock("uninstall-journey", "u01");
    try {
      await harness.result.findByText(/D:\\SlateOps\\kept/, {}, { timeout: 8000 });
      await userEvent.click(harness.result.getByText("Delete everything"));
      await userEvent.click(harness.result.getByLabelText(/Also delete the backups/));
      await userEvent.click(harness.result.getByRole("button", { name: /Uninstall/ }));
      await waitFor(() => {
        expect(harness.state().screen).toBe("u02");
      });
      expect(await harness.result.findByText(/deleted too/)).toBeDefined();
      await userEvent.click(harness.result.getByLabelText("I understand that this cannot be undone"));
      await userEvent.click(harness.result.getByRole("button", { name: /Delete everything/ }));
      await waitFor(() => {
        expect(harness.state().screen).toBe("u03");
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "uninstall.run");
      expect(start?.params).toEqual({ flow: "uninstall.run", params: { keep: false, deleteBackups: true } });
      await waitFor(
        () => {
          expect(harness.state().screen).toBe("u04");
        },
        { timeout: 10000 },
      );
      const deleted = await harness.result.findAllByText("Slate Operations and its data are removed.");
      expect(deleted.length).toBeGreaterThan(0);
    } finally {
      harness.unmount();
    }
  });

  it("u04 shows the keep_failed stop state", async () => {
    const harness = await renderMock("uninstall-u04-keep-failed", "u04");
    try {
      const headlines = await harness.result.findAllByText("Setup could not keep your data safely. Nothing was removed.", {}, { timeout: 8000 });
      expect(headlines.length).toBeGreaterThan(0);
    } finally {
      harness.unmount();
    }
  });
});
