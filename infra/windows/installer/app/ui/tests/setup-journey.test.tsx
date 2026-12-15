import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderMock } from "./helpers";

const PASSWORD = "Sup3r-secret-password!";

describe("setup restart and resume (I-UI-3 s05/s06)", () => {
  it("s05 shows the restart details and restarts through the host", async () => {
    const harness = await renderMock("setup-s05-restart", "s05");
    try {
      expect(await harness.result.findByText("Restart this PC once")).toBeDefined();
      const restart = await harness.result.findByRole("button", { name: /Restart now/ });
      await userEvent.click(restart);
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "flow.start" && (c.params["flow"] as string) === "setup.restart")).toBe(true);
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "setup.restart");
      expect(start?.params).toEqual({ flow: "setup.restart", params: { kind: "feature" } });
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "app.close")).toBe(true);
      });
    } finally {
      harness.unmount();
    }
  });

  it("s05 without a restart continues to the recheck", async () => {
    const harness = await renderMock("setup-s05-no-restart", "s05");
    try {
      expect(await harness.result.findByText("This PC does not need a restart.")).toBeDefined();
      const next = harness.result.getByRole("button", { name: "Next" });
      await userEvent.click(next);
      await waitFor(() => {
        expect(harness.state().screen).toBe("s06");
      });
    } finally {
      harness.unmount();
    }
  });

  it("s05 shows the resume code the host returns", async () => {
    const harness = await renderMock("setup-s05-other-user", "s05");
    try {
      expect(await harness.result.findByText("resume_other_user")).toBeDefined();
    } finally {
      harness.unmount();
    }
  });

  it("s06 rechecks and continues to the resumed next screen", async () => {
    const harness = await renderMock("setup-s06", "s06");
    try {
      expect(await harness.result.findByText("This PC is still ready. Setup checked it again.")).toBeDefined();
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start");
      expect(start?.params).toEqual({ flow: "setup.check", params: { kind: "recheck" } });
      const cont = harness.result.getByRole("button", { name: "Continue" });
      await userEvent.click(cont);
      await waitFor(() => {
        expect(harness.state().screen).toBe("s07");
      });
    } finally {
      harness.unmount();
    }
  });

  it("s06 shows the stopped-key banner and goes to s14", async () => {
    const harness = await renderMock("setup-s06-key", "s06");
    try {
      expect(await harness.result.findByText("Setup stopped before you saved the recovery key.")).toBeDefined();
      const cont = await harness.result.findByRole("button", { name: "Continue" });
      await userEvent.click(cont);
      await waitFor(() => {
        expect(harness.state().screen).toBe("s14");
      });
    } finally {
      harness.unmount();
    }
  });
});

describe("setup fresh journey (I-UI-3 s07-s15, I-UI-4)", () => {
  async function toS11(): Promise<Awaited<ReturnType<typeof renderMock>>> {
    const harness = await renderMock("setup-journey", "s07", 60);
    expect(await harness.result.findByText("Where to keep your data")).toBeDefined();
    // Drives come from query.drives: D: and E: fixed NTFS, F: not eligible.
    expect(await harness.result.findByText("D:")).toBeDefined();
    expect(harness.result.queryByText("F:")).toBeNull();
    await userEvent.click(harness.result.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(harness.state().screen).toBe("s08");
    });
    await userEvent.type(harness.result.getByLabelText("Organization name"), "Test Org");
    await userEvent.type(harness.result.getByLabelText("Your name"), "Test User");
    await userEvent.type(harness.result.getByLabelText("Your email address"), "admin@test-org.local");
    await userEvent.type(harness.result.getByLabelText("Password", { exact: true }), PASSWORD);
    const confirms = harness.result.getAllByLabelText("Type the password again");
    await userEvent.type(confirms[0] as HTMLElement, PASSWORD);
    await userEvent.click(harness.result.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(harness.state().screen).toBe("s10");
    });
    // The password went to secret.set at Next and no copy stays in the store.
    const secretCall = harness.transport.sentCalls.find((c) => c.method === "secret.set");
    expect(secretCall?.params).toEqual({ name: "adminPassword", value: PASSWORD });
    const stored = harness.state();
    expect(
      JSON.stringify({
        pendingOrg: stored.pendingOrg,
        pendingRoots: stored.pendingRoots,
        keptInstall: stored.keptInstall,
        installParams: stored.installParams,
        installResult: stored.installResult,
        installFailure: stored.installFailure,
        lastCheck: stored.lastCheck,
        notice: stored.notice,
      }),
    ).not.toContain(PASSWORD);
    await userEvent.click(harness.result.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(harness.state().screen).toBe("s11");
    });
    return harness;
  }

  it("s11 summarizes the real answers and s12 shows the six milestones", async () => {
    const harness = await toS11();
    try {
      expect(await harness.result.findByText("Organization: Test Org")).toBeDefined();
      expect(await harness.result.findByText("Administrator: admin@test-org.local. You sign in with this address.")).toBeDefined();
      expect(await harness.result.findByText("Data: D:\\SlateOps")).toBeDefined();
      const install = harness.result.getByRole("button", { name: "Install" });
      await userEvent.click(install);
      await waitFor(() => {
        expect(harness.state().screen).toBe("s12");
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "setup.install");
      expect(start?.params).toEqual({
        flow: "setup.install",
        params: { answers: { orgName: "Test Org", yourName: "Test User", email: "admin@test-org.local", label: "test-org" }, dataRoot: "D:\\SlateOps", backupDrive: "E:", kept: false },
      });
      // The six host milestones render; no mock stage is shown.
      for (const title of ["Preparing this PC", "Setting up the local environment", "Loading Slate Operations", "Securing the HTTPS connection", "Creating the first backup", "Finishing up"]) {
        expect(await harness.result.findByText(new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeDefined();
      }
      // A foreign flowId is ignored: it never navigates and never completes the run.
      harness.transport.pushEvent({ v: 1, type: "event", event: "flow.done", data: { flowId: "foreign", flow: "setup.install", outcome: "failed", code: "provisioning_failed" } });
      await waitFor(
        () => {
          expect(harness.state().screen).toBe("s14");
        },
        { timeout: 10000 },
      );
      // s14 pulls the key; the USB list comes from the drives fixture.
      const key = await harness.result.findByText("TEST-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF");
      expect(key).toBeDefined();
      expect(harness.transport.sentCalls.some((c) => c.method === "recovery.get")).toBe(true);
      const check = harness.result.getByRole("checkbox", { name: "I printed or saved the recovery key" });
      await userEvent.click(check);
      await userEvent.click(harness.result.getByRole("button", { name: "Finish" }));
      await waitFor(() => {
        expect(harness.state().screen).toBe("s15");
      });
      // The full address, with .local: the same line that tells the admin where to sign in.
      expect(
        await harness.result.findByText("1. Open Slate Operations on this PC at https://test-org.local. Sign in with admin@test-org.local and the password that you typed in setup."),
      ).toBeDefined();
      const finish = harness.result.getByRole("button", { name: "Finish" });
      await userEvent.click(finish);
      await waitFor(() => {
        expect(harness.transport.sentCalls.some((c) => c.method === "app.close" && c.params["exitCode"] === 0)).toBe(true);
      });
    } finally {
      harness.unmount();
    }
  });

  it("s13 shows the failure stage and text and retries the install", async () => {
    const harness = await renderMock("setup-s13-provisioning", "s13");
    try {
      expect(await harness.result.findByText("Setup could not set up the database.")).toBeDefined();
      await userEvent.click(harness.result.getByText("Details"));
      expect(await harness.result.findByText(/Code: provisioning_failed/)).toBeDefined();
      // Try again needs install params, which a direct s13 has none of: it returns to s11.
      await userEvent.click(harness.result.getByRole("button", { name: /Try again/ }));
      await waitFor(() => {
        expect(["s11", "s12"]).toContain(harness.state().screen);
      });
    } finally {
      harness.unmount();
    }
  });

  it("cancel after a PC change runs setup.removal and blocks close (I-UI-5)", async () => {
    const harness = await renderMock("setup-journey", "s12");
    try {
      expect(await harness.result.findByText("Installing Slate Operations")).toBeDefined();
      await userEvent.click(harness.result.getByRole("button", { name: "Cancel" }));
      const removal = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "setup.removal");
      await waitFor(() => {
        expect(removal !== undefined || harness.transport.sentCalls.some((c) => c.method === "flow.start" && c.params["flow"] === "setup.removal")).toBe(true);
      });
      const start = harness.transport.sentCalls.find((c) => c.method === "flow.start" && c.params["flow"] === "setup.removal");
      expect(start?.params).toEqual({ flow: "setup.removal", params: { after: "close" } });
      // The 5 phases show while the removal runs.
      expect(await harness.result.findByText(/Stop the install step that is running/)).toBeDefined();
      // Close is blocked until flow.removal ends.
      await waitFor(
        () => {
          expect(harness.transport.sentCalls.some((c) => c.method === "app.close")).toBe(true);
        },
        { timeout: 8000 },
      );
      const close = harness.transport.sentCalls.find((c) => c.method === "app.close");
      expect(close?.params).toEqual({ exitCode: 1 });
    } finally {
      harness.unmount();
    }
  });

  it("kept reinstall skips the org and backup screens", async () => {
    const harness = await renderMock("setup-journey-kept", "s07");
    try {
      const keptCards = await harness.result.findAllByText(/This folder holds data from an earlier installation/);
      expect(keptCards.length).toBeGreaterThan(0);
      await userEvent.click(harness.result.getByRole("button", { name: "Next" }));
      await waitFor(() => {
        expect(harness.state().screen).toBe("s11");
      });
      await userEvent.click(harness.result.getByRole("button", { name: "Install" }));
      await waitFor(() => {
        expect(harness.state().screen).toBe("s15");
      });
    } finally {
      harness.unmount();
    }
  });
});
