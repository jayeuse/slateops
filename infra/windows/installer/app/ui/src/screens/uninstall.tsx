import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "../components/banner";
import { Button } from "../components/button";
import { Card, CardBody } from "../components/card";
import { Checkbox } from "../components/checkbox";
import { Dialog } from "../components/dialog";
import { RadioCard } from "../components/radio-card";
import { StatusBadge } from "../components/badge";
import { label as stripAccessKey, msg } from "../copy";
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

const RAIL = [
  { name: "Keep data", state: "active" as const },
  { name: "Remove", state: "upcoming" as const },
  { name: "Done", state: "upcoming" as const },
];

function ChoiceScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client } = useApp();
  const [choice, setChoice] = useState(str(seed, "choice", "keep"));
  const [deleteBackups, setDeleteBackups] = useState(bool(seed, "deleteBackups", false));
  const [busy, setBusy] = useState(false);
  const folder = str(seed, "dataFolder", "E:\\SlateOps\\kept");
  const gb = num(seed, "dataGb", 42);
  const backupDrive = str(seed, "backupDrive", "F:");
  return (
    <Shell
      steps={RAIL}
      title={msg("u01_title")}
      version={init.version}
      onCancel={() => {
        void client.close(1);
      }}
      primary={{
        label: msg("u01_uninstall"),
        pending: busy,
        onClick: () => {
          setBusy(true);
          setTimeout(() => {
            setBusy(false);
            go(choice === "delete" ? "u02" : "u03");
          }, 50);
        },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <RadioCard
              name="keep-choice"
              options={[
                {
                  value: "keep",
                  title: msg("u01_keep"),
                  description: msg("u01_keep_text", folder, String(gb)),
                  checked: choice === "keep",
                },
                {
                  value: "delete",
                  title: msg("u01_delete"),
                  description: msg("u01_delete_text"),
                  checked: choice === "delete",
                },
              ]}
              onChange={setChoice}
            />
            {choice === "delete" ? (
              <Checkbox
                label={msg("u01_backups", backupDrive)}
                checked={deleteBackups}
                onChange={(e) => {
                  setDeleteBackups(e.target.checked);
                }}
              />
            ) : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function ConfirmScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client } = useApp();
  const [confirmed, setConfirmed] = useState(bool(seed, "confirmed", false));
  const backupDrive = str(seed, "backupDrive", "F:");
  return (
    <Shell
      steps={RAIL}
      title={msg("u02_title")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("u01"); } }}
      onCancel={() => {
        void client.close(1);
      }}
      primary={{
        label: msg("u02_delete"),
        variant: "danger",
        disabled: !confirmed,
        disabledReason: confirmed ? undefined : "Confirm that you understand.",
        onClick: () => { go("u03"); },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <Banner tone="danger">{msg("u02_text")}</Banner>
            <p className="text-sm">
              {bool(seed, "backupsKept", true) ? msg("u02_backups_kept", backupDrive) : msg("u02_backups_deleted", backupDrive)}
            </p>
            <Checkbox
              label={msg("u02_check")}
              checked={confirmed}
              onChange={(e) => {
                setConfirmed(e.target.checked);
              }}
            />
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function RemovingScreen(): ReactNode {
  const { seed, init, client } = useApp();
  const [confirming, setConfirming] = useState(false);
  return (
    <Shell
      steps={RAIL}
      title={msg("u03_stopping")}
      version={init.version}
      busy
      onCancel={() => {
        setConfirming(true);
      }}
      primary={{
        label: "Removing…",
        disabled: true,
        disabledReason: msg("cancel_remove_all"),
        onClick: () => undefined,
      }}
    >
      {confirming ? (
        <Dialog
          title={msg("remove_title")}
          description={msg("cancel_remove_all")}
          onClose={() => {
            setConfirming(false);
          }}
          footer={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setConfirming(false);
                }}
              >
                {stripAccessKey(msg("btn_go_back"))}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  void client.close(1);
                }}
              >
                {stripAccessKey(msg("s13_remove"))}
              </Button>
            </>
          }
        >
          <p className="text-sm">{msg("remove_text")}</p>
        </Dialog>
      ) : null}
      <Card>
        <CardBody>
          <ProgressView
            snapshot={{
              kind: "uninstall",
              weights: "20|60|30",
              stages: str(
                seed,
                "stages",
                `${msg("u03_stop")}|${msg("u03_moving", str(seed, "dataFolder", "E:\\SlateOps\\kept"))}|${msg("u03_remove")}`,
              ).split("|"),
              stage: num(seed, "stage", 2),
              stageSeconds: num(seed, "stageSeconds", 25),
              elapsed: num(seed, "elapsed", 60),
              keyDone: 0,
              keyTotal: 0,
              action: str(seed, "line", "Moving your data to E:\\SlateOps\\kept"),
              slow: false,
            }}
          />
        </CardBody>
      </Card>
    </Shell>
  );
}

function ResultScreen(): ReactNode {
  const { seed, init, client } = useApp();
  const [saving, setSaving] = useState(false);
  const result = str(seed, "result", "kept");
  // The removal is done: drop the uninstall key and shortcuts (A-HOST-5).
  // A failed keep leaves the installation behind, so the key stays.
  useEffect(() => {
    if (result === "keep_failed") return;
    void client.registrationApply("uninstall").catch(() => undefined);
  }, [client, result]);
  const leftovers = bool(seed, "leftovers", false);
  const headline =
    result === "kept"
      ? msg("u04_kept", str(seed, "dataFolder", "E:\\SlateOps\\kept"))
      : result === "keep_failed"
        ? msg("u04_keep_failed")
        : msg("u04_deleted");
  return (
    <Shell
      steps={RAIL}
      title={headline}
      version={init.version}
      primary={{
        label: msg("btn_close"),
        onClick: () => {
          void client.close(0);
        },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <StatusBadge variant={result === "keep_failed" ? "destructive" : "success"}>
              {result === "keep_failed" ? msg("word_stop") : msg("word_ready")}
            </StatusBadge>
            <p className="text-sm">{headline}</p>
            <p className="text-sm text-muted-foreground">{msg("u04_feature")}</p>
            {leftovers ? (
              <Banner tone="warning">
                {msg("u04_leftovers")}{" "}
                <Button
                  variant="secondary"
                  size="sm"
                  pending={saving}
                  onClick={() => {
                    setSaving(true);
                    void client.helperRun("report-collect").finally(() => {
                      setSaving(false);
                    });
                  }}
                >
                  {stripAccessKey(msg("btn_save_report"))}
                </Button>
              </Banner>
            ) : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

export function UninstallScreens({ screen, go }: { screen: string; go: (s: string) => void }): ReactNode {
  switch (screen) {
    case "u02":
      return <ConfirmScreen go={go} />;
    case "u03":
      return <RemovingScreen />;
    case "u04":
      return <ResultScreen />;
    case "u01":
    default:
      return <ChoiceScreen go={go} />;
  }
}
