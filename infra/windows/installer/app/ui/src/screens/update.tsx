import { useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "../components/banner";
import { Card, CardBody } from "../components/card";
import { label as stripAccessKey, msg } from "../copy";
import { updateKeyStage } from "../progress";
import { ProgressView } from "../progress-view";
import { Shell } from "../shell";

function str(seed: Record<string, unknown>, key: string, fallback: string): string {
  const v = seed[key];
  return typeof v === "string" ? v : fallback;
}

function num(seed: Record<string, unknown>, key: string, fallback: number): number {
  const v = seed[key];
  return typeof v === "number" ? v : fallback;
}

function bool(seed: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = seed[key];
  return typeof v === "boolean" ? v : fallback;
}

/** Update mode (M05): idle, running, rolled back, needs support. */
export function UpdateScreens(): ReactNode {
  const { seed, init, client } = useApp();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const phase = str(seed, "phase", "idle");
  const installed = str(seed, "installed", "1.0.1");
  const next = str(seed, "next", "1.1.0");
  const running = phase === "update";

  const steps = [
    { name: "Prepare", state: "done" as const },
    { name: "Update", state: running ? ("active" as const) : ("upcoming" as const) },
    { name: "Done", state: "upcoming" as const },
  ];

  return (
    <Shell
      steps={steps}
      title={msg("m05_title")}
      subtitle={msg("m05_subtitle", installed, next)}
      version={init.version}
      onCancel={
        phase === "idle" || phase === "rolled_back"
          ? () => {
              void client.close(1);
            }
          : undefined
      }
      primary={
        running
          ? {
              label: msg("btn_cancel"),
              onClick: () => {
                client.execCancel(str(seed, "jobId", "job-update-1")).catch(() => undefined);
              },
            }
          : phase === "idle"
            ? {
                label: msg("m05_next"),
                pending: busy,
                onClick: () => {
                  setBusy(true);
                  void client
                    .execStart("update", {}, [], 60)
                    .catch(() => undefined)
                    .finally(() => {
                      setBusy(false);
                    });
                },
              }
            : {
                label: msg("btn_done"),
                onClick: () => {
                  void client.close(0);
                },
              }
      }
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            {phase === "idle" ? (
              <>
                <p className="text-sm">{msg("m05_backup", installed)}</p>
                <p className="text-sm">{msg("m05_people")}</p>
              </>
            ) : null}
            {running ? (
              <ProgressView
                snapshot={{
                  kind: "update",
                  weights: str(seed, "weights", "600|300|300|120"),
                  stages: str(seed, "stages", "").split("|"),
                  stage: num(seed, "stage", 3),
                  stageSeconds: num(seed, "stageSeconds", 120),
                  elapsed: num(seed, "elapsed", 900),
                  keyDone: 3,
                  keyTotal: 8,
                  action: "Loading the programs of version 1.1.0.",
                  slow: bool(seed, "slow", false),
                }}
                jobId={str(seed, "jobId", "") === "" ? undefined : str(seed, "jobId", "")}
                mapStage={(job, key) => ({ stage: updateKeyStage(key), action: `${job} ${key}` })}
              />
            ) : null}
            {phase === "rolled_back" ? <Banner tone="warning">{msg("m05_rolled_back", installed)}</Banner> : null}
            {phase === "support" ? <Banner tone="danger">{msg("m05_support")}</Banner> : null}
            {phase === "done" ? <Banner tone="success">{msg("m05_done", next)}</Banner> : null}
            {phase === "space" ? (
              <Banner tone="danger">{msg("m05_space", str(seed, "needGb", "10"))}</Banner>
            ) : null}
            {phase !== "idle" && phase !== "update" ? (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setSaving(true);
                    void client.helperRun("report-collect").finally(() => {
                      setSaving(false);
                    });
                  }}
                  className="h-9 rounded-lg border border-button-edge bg-card px-4 text-sm font-semibold hover:over-tint-hover focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {stripAccessKey(msg("btn_save_report"))}
                </button>
              </div>
            ) : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}
