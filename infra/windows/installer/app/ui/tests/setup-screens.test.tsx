import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "@testing-library/react";
import { AppProvider } from "../src/provider";
import { HostClient } from "../src/ipc/client";
import { MockTransport } from "../src/ipc/mock";
import { CheckRow } from "../src/screens/check-row";
import type { CheckRowData } from "../src/app-context";
import { asCheckRows, checkCouldNotRun, defaultFolderFor, fixFor, rowMessage, rowName } from "../src/screens/check-rows";
import { renderMock } from "./helpers";

describe("the folder setup offers when a parent folder is unsafe", () => {
  it("is SlateOps in the root of the chosen folder's drive when that drive is listed", () => {
    expect(defaultFolderFor("D:\\Docs\\SlateOps", ["C:", "D:"])).toBe("D:\\SlateOps");
    expect(defaultFolderFor("d:\\x", ["C:", "D:"])).toBe("D:\\SlateOps");
  });
  it("falls back to the first listed drive, then to the chosen drive", () => {
    expect(defaultFolderFor("E:\\x", ["C:", "D:"])).toBe("C:\\SlateOps");
    expect(defaultFolderFor("E:\\x", [])).toBe("E:\\SlateOps");
  });
});

describe("the keep-awake row", () => {
  it("has a name and a plain message, not the raw check id", () => {
    const row = { id: "C27", class: "auto", code: "keep_awake", values: {} } as const;
    expect(rowName(row)).toBe("Keeps this PC awake");
    expect(rowMessage(row)).toContain("Setup turns off sleep and hibernate");
  });
});

describe("a check that did not run", () => {
  it("is a failed flow whose verdict is none of the three check results", () => {
    expect(checkCouldNotRun(true, "not_administrator")).toBe(true);
    expect(checkCouldNotRun(true, "helper_timeout")).toBe(true);
    expect(checkCouldNotRun(true, "")).toBe(true);
    expect(checkCouldNotRun(true, "needs_fixes")).toBe(false);
    expect(checkCouldNotRun(true, "not_suitable")).toBe(false);
    expect(checkCouldNotRun(false, "ready")).toBe(false);
    expect(checkCouldNotRun(false, "")).toBe(false);
  });
});

describe("setup entry screens (I-UI-2, I-UI-3)", () => {
  it("s01 shows the entry banners and unsafe state from init", async () => {
    const fresh = await renderMock("setup-s01", "s01");
    try {
      expect(await fresh.result.findByText("Set up Slate Operations on this PC")).toBeDefined();
      expect(fresh.transport.sentCalls.some((c) => c.method === "app.init")).toBe(true);
    } finally {
      fresh.unmount();
    }
    const unsafe = await renderMock("setup-s01-unsafe", "s01");
    try {
      const alert = await unsafe.result.findByRole("alert");
      expect(alert.textContent).toMatch(/a user who is not an administrator owns it/);
      const next = unsafe.result.getByRole("button", { name: "Check this PC" });
      expect(next.hasAttribute("disabled") || next.getAttribute("aria-disabled") === "true").toBe(true);
      expect(await unsafe.result.findByRole("button", { name: /Save report/ })).toBeDefined();
    } finally {
      unsafe.unmount();
    }
  });

  it("s01 cleanup starts the removal itself, shows its phases and enables Next afterwards", async () => {
    const harness = await renderMock("setup-s01-cleanup", "s01");
    try {
      // The real host never starts it: the screen has to ask for setup.removal with after:"start".
      await waitFor(() => {
        const starts = harness.transport.sentCalls.filter((c) => c.method === "flow.start");
        expect(starts.length).toBe(1);
        expect(starts[0]?.params).toMatchObject({ flow: "setup.removal", params: { after: "start" } });
      });
      expect(await harness.result.findByText(/Stop the install step that is running/)).toBeDefined();
      await waitFor(
        () => {
          expect(harness.result.getByRole("button", { name: /Check this PC/ }).hasAttribute("disabled")).toBe(false);
        },
        { timeout: 8000 },
      );
    } finally {
      harness.unmount();
    }
  });

  it("s01 cleanup that stops shows where it stopped, its code and Save report, not all steps Done", async () => {
    const harness = await renderMock("setup-s01-cleanup-failed", "s01");
    try {
      expect(await harness.result.findByText(/Stopped: Remove the server part and its data/)).toBeDefined();
      expect(harness.result.getByText(/Code: keep_failed/)).toBeDefined();
      expect(harness.result.getByRole("button", { name: /Save report/ })).toBeDefined();
      expect(harness.result.queryByText(/Done: Remove the Windows settings/)).toBeNull();
      expect(harness.result.getByRole("button", { name: /Check this PC/ }).hasAttribute("disabled")).toBe(true);
    } finally {
      harness.unmount();
    }
  });

  it("s02 runs setup.check on mount and gates Next on the real verdict", async () => {
    const harness = await renderMock("setup-s02", "s02");
    try {
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "flow.start")).toBe(true);
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start");
      expect(start?.params).toEqual({ flow: "setup.check", params: { kind: "check" } });
      // Rows come from the fixture: names via copy, codes from the host.
      const showAll = await harness.result.findByRole("button", { name: /Show all checks/ });
      await userEvent.click(showAll);
      expect(await harness.result.findByText("Windows version")).toBeDefined();
      const next = await harness.result.findByRole("button", { name: "Next" });
      expect(next.hasAttribute("disabled")).toBe(false);
      await userEvent.click(next);
      await waitFor(() => {
        expect(harness.state().screen).toBe("s04");
      });
    } finally {
      harness.unmount();
    }
  });

  it("s02 shows the welcome-back banner from the entry", async () => {
    const harness = await renderMock("setup-s02-welcome", "s02");
    try {
      expect(await harness.result.findByText("Welcome back. Setup checks this PC again.")).toBeDefined();
    } finally {
      harness.unmount();
    }
  });

  it("s03 shows the stop rows after a not_suitable verdict", async () => {
    const harness = await renderMock("setup-s03", "s03");
    try {
      expect(await harness.result.findByText("This PC cannot be the Slate Operations server")).toBeDefined();
      expect(await harness.result.findByText(/Arm processor/)).toBeDefined();
      expect(await harness.result.findByRole("button", { name: /Save report/ })).toBeDefined();
    } finally {
      harness.unmount();
    }
  });

  it("s04 shows the bundled license and says so when the notices cannot be read", async () => {
    const harness = await renderMock("setup-s04", "s04");
    try {
      expect(await harness.result.findByText("Third-party notices")).toBeDefined();
      expect(await harness.result.findByText(/The third-party notices could not be read/)).toBeDefined();
      expect(harness.result.queryByText("Reading...")).toBeNull();
      const checkbox = harness.result.getByRole("checkbox", { name: "I accept" });
      await userEvent.click(checkbox);
      const next = harness.result.getByRole("button", { name: "Next" });
      expect(next.hasAttribute("disabled")).toBe(false);
    } finally {
      harness.unmount();
    }
  });
});

describe("check row fix buttons (I-UI-3 s02)", () => {
  async function renderRow(row: CheckRowData, onFixed: () => void): Promise<Awaited<ReturnType<typeof renderMock>>> {
    const transport = new MockTransport("setup-s02", { theme: "light", dpi: 1 });
    const client = new HostClient(transport, 5000);
    const init = await client.init();
    const result = render(
      <AppProvider client={client} init={init} initialScreen="s02">
        <CheckRow row={row} onFixed={onFixed} />
      </AppProvider>,
    );
    return {
      result,
      client,
      transport,
      state: () => {
        throw new Error("no store probe in this harness");
      },
      unmount: () => {
        result.unmount();
        client.dispose();
        transport.dispose();
      },
    };
  }

  it("C10 calls flow setup.fix then re-runs the check", async () => {
    let fixed = 0;
    const harness = await renderRow({ id: "C10", class: "fix", code: "public", values: {} }, () => {
      fixed += 1;
    });
    try {
      await userEvent.click(harness.result.getByRole("button", { name: "Make this network private" }));
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "flow.start" && c.params["flow"] === "setup.fix")).toBe(true);
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "setup.fix");
      expect(start?.params).toEqual({ flow: "setup.fix", params: { item: "C10", action: "fix-network-private" } });
      await waitFor(() => {
        expect(fixed).toBe(1);
      });
    } finally {
      harness.unmount();
    }
  });

  it("C04 confirms then calls flow setup.restart", async () => {
    let fixed = 0;
    const harness = await renderRow({ id: "C04", class: "fix", code: "off", values: {} }, () => {
      fixed += 1;
    });
    try {
      await userEvent.click(harness.result.getByRole("button", { name: "Restart to startup settings" }));
      const dialog = await harness.result.findByRole("dialog");
      const { within } = await import("@testing-library/react");
      await userEvent.click(within(dialog).getByRole("button", { name: "Restart to startup settings" }));
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "flow.start" && c.params["flow"] === "setup.restart")).toBe(true);
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "setup.restart");
      expect(start?.params).toEqual({ flow: "setup.restart", params: { kind: "check", firmware: true } });
      await waitFor(() => {
        expect(fixed).toBe(1);
      });
    } finally {
      harness.unmount();
    }
  });

  it("C01 opens the Windows settings page", async () => {
    const harness = await renderRow({ id: "C01", class: "fix", code: "too_old", values: {} }, () => undefined);
    try {
      await userEvent.click(harness.result.getByRole("button", { name: "Open Windows Update" }));
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "app.openSettings")).toBe(true);
      });
      const open = harness.transport.sentCalls.find((c) => c.method === "app.openSettings");
      expect(open?.params).toEqual({ page: "windowsupdate" });
    } finally {
      harness.unmount();
    }
  });
});

describe("check row helpers (fixture rows, copy names)", () => {
  it("names every fixture row via copy and maps fix actions", async () => {
    const transport = new MockTransport("setup-s02", { theme: "light", dpi: 1 });
    const client = new HostClient(transport, 5000);
    try {
      await client.query("query.drives");
      await client.flowStart("setup.check", { kind: "check" });
      const dones: { values?: Record<string, unknown> }[] = [];
      const off = client.on("flow.done", (data) => {
        dones.push(data);
      });
      await waitFor(() => {
        expect(dones.length).toBeGreaterThan(0);
      });
      const rows = asCheckRows(dones[0]?.values?.["rows"]);
      expect(rows.length).toBeGreaterThan(20);
      expect(rows.every((row) => rowName(row) !== "")).toBe(true);
      expect(rowName({ id: "C01", class: "pass", code: "ok", values: {} })).toBe("Windows version");
      expect(rowMessage({ id: "C26", class: "auto", code: "prepare", values: { wsl_install_needed: true } })).toContain("Windows Subsystem for Linux (WSL)");
      expect(fixFor({ id: "C10", class: "fix", code: "public", values: {} })).toEqual({ kind: "flow", action: "fix-network-private" });
      expect(fixFor({ id: "C01", class: "pass", code: "ok", values: {} })).toBeNull();
      off();
    } finally {
      client.dispose();
      transport.dispose();
    }
  });
});

describe("s07 after a refused folder", () => {
  it("clears the refusal and enables Next when another drive is chosen", async () => {
    const harness = await renderMock("setup-s07-parent-unsafe", "s07");
    try {
      const next = await harness.result.findByRole("button", { name: "Next" });
      await waitFor(() => {
        expect(next.hasAttribute("disabled") || next.getAttribute("aria-disabled") === "true").toBe(false);
      });
      await userEvent.click(next);
      expect((await harness.result.findAllByText(/cannot protect a folder above it/)).length).toBeGreaterThan(0);
      const radios = harness.result.getAllByRole("radio");
      const other = radios.find((r) => !(r as HTMLInputElement).checked);
      expect(other).toBeDefined();
      await userEvent.click(other as HTMLElement);
      await waitFor(() => {
        expect(harness.result.queryAllByText(/cannot protect a folder above it/)).toHaveLength(0);
      });
      expect(harness.result.queryByRole("button", { name: /^Use / })).toBeNull();
    } finally {
      harness.unmount();
    }
  });
});
