import { StrictMode, useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Router } from "./app";
import { AppProvider } from "./provider";
import { createHost, screenFromQuery, type HostHandle } from "./ipc/host";
import type { AppInit } from "./ipc/client";
import { isUsableInit } from "./ipc/init-check";
import { applyUiScale } from "./ui-scale";
import "./styles/slate-tokens.css";

export function Boot(): ReactNode {
  const [handle] = useState<HostHandle>(() => createHost());
  const [init, setInit] = useState<AppInit | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const scale = (): void => {
      applyUiScale(document.documentElement, window.innerWidth, window.innerHeight);
    };
    scale();
    window.addEventListener("resize", scale);
    return () => {
      window.removeEventListener("resize", scale);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    handle.client
      .init()
      .then((value) => {
        if (!alive) return;
        if (isUsableInit(value)) setInit(value);
        else setFailure("Setup could not read this PC. Close setup and open it again.");
      })
      .catch(() => {
        if (alive) setFailure("Setup could not start. Close setup and open it again.");
      });
    const detach = handle.client.on("app.closeRequested", () => {
      window.close();
    });
    return () => {
      alive = false;
      detach();
      handle.dispose();
    };
  }, [handle]);

  const fallback = useMemo(() => {
    if (failure !== null) return <p className="p-5 text-sm">{failure}</p>;
    return <p className="p-5 text-sm">Starting…</p>;
  }, [failure]);

  if (init === null) return fallback;
  // The screenshot harness pins a screen with ?screen= in mock mode only.
  // Production always follows the host entry (resolveScreen).
  const pinned = handle.mockName === null ? undefined : (screenFromQuery() ?? undefined);
  return (
    <AppProvider client={handle.client} init={init} initialScreen={pinned}>
      <div className="flex h-full min-h-0 bg-background text-foreground">
        <Router />
      </div>
    </AppProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing #root.");
createRoot(root).render(
  <StrictMode>
    <Boot />
  </StrictMode>,
);
