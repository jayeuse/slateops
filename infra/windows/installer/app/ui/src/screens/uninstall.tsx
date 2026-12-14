import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "../components/banner";
import { Card, CardBody } from "../components/card";
import { Checkbox } from "../components/checkbox";
import { RadioCard } from "../components/radio-card";
import { StatusBadge } from "../components/badge";
import { msg } from "../copy";
import { StageFlowProgress, ReportSaveButton } from "../components/flow-progress";
import { Reading } from "../components/reading";
import { useFlowRun } from "../ipc/use-flow";
import { Shell } from "../shell";

const RAIL = [
  { name: "Keep data", state: "active" as const },
  { name: "Remove", state: "upcoming" as const },
  { name: "Done", state: "upcoming" as const },
];

function ChoiceScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, setUninstallInfo, setUninstallChoice } = useApp();
  const [choice, setChoice] = useState("keep");
  const [deleteBackups, setDeleteBackups] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [folder, setFolder] = useState("");
  const [diskGb, setDiskGb] = useState(0);
  const [backupDrive, setBackupDrive] = useState("");
  useEffect(() => {
    void client
      .queryUninstallInfo()
      .then((result) => {
        const values = result.values ?? {};
        const dataRoot = typeof values["data_root"] === "string" ? values["data_root"] : "";
        const backupFolder = typeof values["backup_folder"] === "string" ? values["backup_folder"] : "";
        const disk = typeof values["disk_gb"] === "number" ? values["disk_gb"] : 0;
        setFolder(`${dataRoot}\\kept`);
        setDiskGb(disk);
        setBackupDrive(backupFolder);
        setUninstallInfo({ dataRoot, backupFolder, diskGb: disk });
        setLoaded(true);
      })
      .catch(() => {
        setLoaded(true);
      });
  }, [client, setUninstallInfo]);
  return (
    <Shell
      steps={RAIL}
      title={msg("u01_title")}
      version={init.version}
      onCancel={() => {
        void client.close(1).catch(() => undefined);
      }}
      primary={{
        label: msg("u01_uninstall"),
        pending: busy,
        disabled: !loaded,
        disabledReason: loaded ? undefined : "Reading...",
        onClick: () => {
          setBusy(true);
          setUninstallChoice({ keep: choice === "keep", deleteBackups: choice === "delete" && deleteBackups });
          setTimeout(() => {
            setBusy(false);
            go(choice === "delete" ? "u02" : "u03");
          }, 50);
        },
      }}
    >
      <Card>
        <CardBody>
          {!loaded ? (
            <Reading />
          ) : (
            <div className="flex flex-col gap-4">
              <RadioCard
                name="keep-choice"
                options={[
                  {
                    value: "keep",
                    title: msg("u01_keep"),
                    description: msg("u01_keep_text", folder, String(diskGb)),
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
          )}
        </CardBody>
      </Card>
    </Shell>
  );
}

function ConfirmScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, uninstallInfo, uninstallChoice } = useApp();
  const [confirmed, setConfirmed] = useState(false);
  const backupDrive = uninstallInfo?.backupFolder ?? "";
  return (
    <Shell
      steps={RAIL}
      title={msg("u02_title")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("u01"); } }}
      onCancel={() => {
        void client.close(1).catch(() => undefined);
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
          {uninstallInfo === null || uninstallChoice === null ? (
            <Reading />
          ) : (
            <div className="flex flex-col gap-4">
              <Banner tone="danger">{msg("u02_text")}</Banner>
              <p className="text-sm">
                {!uninstallChoice.deleteBackups ? msg("u02_backups_kept", backupDrive) : msg("u02_backups_deleted", backupDrive)}
              </p>
              <Checkbox
                label={msg("u02_check")}
                checked={confirmed}
                onChange={(e) => {
                  setConfirmed(e.target.checked);
                }}
              />
            </div>
          )}
        </CardBody>
      </Card>
    </Shell>
  );
}

function RemovingScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, uninstallInfo, uninstallChoice, setUninstallResult } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const started = useRef(false);
  const savedGo = useRef(go);
  useEffect(() => {
    savedGo.current = go;
  }, [go]);
  useFlowRun("uninstall.run", flowId, (done) => {
    if (done.outcome === "ok") {
      const values = done.values ?? {};
      const rawLeftovers: unknown = values["leftovers"];
      setUninstallResult({
        result: typeof values["result"] === "string" ? values["result"] : "deleted",
        keptFolder: typeof values["keptFolder"] === "string" ? values["keptFolder"] : "",
        leftovers: Array.isArray(rawLeftovers) ? rawLeftovers.filter((l): l is string => typeof l === "string") : [],
        accountRestart: values["accountRestart"] === true,
      });
    } else {
      setUninstallResult({ result: "keep_failed", keptFolder: "", leftovers: [], accountRestart: false });
    }
    savedGo.current("u04");
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client
      .flowStart("uninstall.run", {
        keep: uninstallChoice?.keep ?? true,
        deleteBackups: uninstallChoice?.deleteBackups ?? false,
      })
      .then((startedFlow) => {
        setFlowId(startedFlow.flowId);
      })
      .catch(() => undefined);
  }, [client, uninstallChoice]);
  const dataRoot = uninstallInfo?.dataRoot ?? "";
  const keep = uninstallChoice?.keep ?? true;
  const titles = [msg("u03_stop"), keep ? msg("u03_moving", `${dataRoot}\\kept`) : msg("u03_deleting", dataRoot), msg("u03_remove")];
  return (
    <Shell
      steps={RAIL}
      title={msg("u03_stopping")}
      version={init.version}
      busy
      primary={{
        label: "Removing…",
        disabled: true,
        disabledReason: msg("cancel_remove_all"),
        onClick: () => undefined,
      }}
    >
      <Card>
        <CardBody>
          <StageFlowProgress flow="uninstall.run" flowId={flowId} titles={titles} />
        </CardBody>
      </Card>
    </Shell>
  );
}

function ResultScreen(): ReactNode {
  const { init, client, uninstallResult } = useApp();
  const [late, setLate] = useState<typeof uninstallResult>(null);
  const [failedCode, setFailedCode] = useState<string | null>(null);
  useEffect(() => {
    if (uninstallResult !== null) return;
    return client.on("flow.done", (data) => {
      if (data.flow !== "uninstall.run") return;
      if (data.outcome === "ok") {
        const values = data.values ?? {};
        const rawLeftovers: unknown = values["leftovers"];
        setLate({
          result: typeof values["result"] === "string" ? values["result"] : "deleted",
          keptFolder: typeof values["keptFolder"] === "string" ? values["keptFolder"] : "",
          leftovers: Array.isArray(rawLeftovers) ? rawLeftovers.filter((l): l is string => typeof l === "string") : [],
          accountRestart: values["accountRestart"] === true,
        });
        return;
      }
      if (data.code === "keep_failed") {
        setLate({ result: "keep_failed", keptFolder: "", leftovers: [], accountRestart: false });
        return;
      }
      setFailedCode(data.code);
    });
  }, [client, uninstallResult]);
  const result = uninstallResult ?? late;
  const outcome = result?.result ?? "";
  const headline =
    outcome === "kept"
      ? msg("u04_kept", result?.keptFolder ?? "")
      : outcome === "keep_failed"
        ? msg("u04_keep_failed")
        : msg("u04_deleted");
  const leftovers = result?.leftovers ?? [];
  return (
    <Shell
      steps={RAIL}
      title={result === null ? msg("u01_title") : headline}
      version={init.version}
      primary={{
        label: msg("btn_close"),
        disabled: result === null,
        disabledReason: result === null ? "Reading..." : undefined,
        onClick: () => {
          void client.close(0).catch(() => undefined);
        },
      }}
    >
      <Card>
        <CardBody>
          {failedCode !== null ? (
            <Banner tone="danger">{failedCode}</Banner>
          ) : result === null ? (
            <Reading />
          ) : (
            <div className="flex flex-col gap-4">
              <StatusBadge variant={outcome === "keep_failed" ? "destructive" : "success"}>
                {outcome === "keep_failed" ? msg("word_stop") : msg("word_ready")}
              </StatusBadge>
              <p className="text-sm">{headline}</p>
              <p className="text-sm text-muted-foreground">{msg("u04_feature")}</p>
              {result.accountRestart ? <p className="text-sm text-muted-foreground">{msg("remove_account_restart")}</p> : null}
              {leftovers.length > 0 ? (
                <Banner tone="warning">
                  {msg("u04_leftovers")}{" "}
                  <ReportSaveButton withLinux={false} />
                </Banner>
              ) : null}
            </div>
          )}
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
      return <RemovingScreen go={go} />;
    case "u04":
      return <ResultScreen />;
    case "u01":
    default:
      return <ChoiceScreen go={go} />;
  }
}
