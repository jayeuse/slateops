import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp, type CheckRowData } from "../app-context";
import { Banner } from "../components/banner";
import { Button } from "../components/button";
import { Card, CardBody, CardHeader, CardTitle, Well } from "../components/card";
import { Checkbox } from "../components/checkbox";
import { Dialog } from "../components/dialog";
import { Disclosure } from "../components/disclosure";
import { Field, RuleChecklist } from "../components/field";
import { QrCode } from "../components/qr-code";
import { RadioCard } from "../components/radio-card";
import { StatusBadge } from "../components/badge";
import { label as stripAccessKey, hasCopy, msg } from "../copy";
import { checkPrimary, checkShellBusy } from "./check-primary";
import { asCheckRows, checkCouldNotRun, defaultFolderFor } from "./check-rows";
import { CheckRow } from "./check-row";
import { MilestoneFlowProgress, ReportSaveButton } from "../components/flow-progress";
import { CancelRemovalDialog, RemovalPhases } from "../components/cancel-removal";
import { Reading } from "../components/reading";
import { useFlowRun, startReportSave, waitFlowDone } from "../ipc/use-flow";
import { LICENSE_TEXT } from "../license";
import { Shell } from "../shell";
import {
  labelFromName,
  orgNameProblem,
  passwordProblem,
  userFromName,
  validEmail,
  validLabel,
} from "../validators";

const RAIL = [msg("strip_name_1"), msg("strip_name_2"), msg("strip_name_3"), msg("strip_name_4")];

function railSteps(active: number, finishedThrough: number): { name: string; state: "done" | "active" | "upcoming" }[] {
  return RAIL.map((name, i) => ({
    name,
    state: i < finishedThrough || i < active ? "done" : i === active ? "active" : "upcoming",
  }));
}

function useCancel(changed: boolean): { open: boolean; setOpen: (v: boolean) => void; changed: boolean } {
  const [open, setOpen] = useState(false);
  return { open, setOpen, changed };
}

function CancelDialog({ changed, onClose }: { changed: boolean; onClose: () => void }): ReactNode {
  const { client } = useApp();
  if (changed) {
    return (
      <Dialog title={msg("remove_title")} description={msg("cancel_remove_all")} onClose={onClose} footer={<></>}>
        <CancelRemovalDialog
          onClose={() => {
            onClose();
          }}
        />
      </Dialog>
    );
  }
  return (
    <Dialog
      title="Stop setup?"
      description={msg("cancel_nothing")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {stripAccessKey(msg("btn_go_back"))}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void client.close(1).catch(() => undefined);
              onClose();
            }}
          >
            {stripAccessKey(msg("btn_close"))}
          </Button>
        </>
      }
    >
      <p className="text-sm">{msg("cancel_nothing")}</p>
    </Dialog>
  );
}

function WelcomeScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init } = useApp();
  const unsafe = init.entry.unsafeCode ?? "";
  const cleanup = init.entry.cleanup;
  const unsafeText =
    unsafe === "unsafe_owner"
      ? msg("s01_state_unsafe_owner")
      : unsafe === "unsafe_access"
        ? msg("s01_state_unsafe_access")
        : unsafe === "unsafe_link"
          ? msg("s01_state_unsafe_link")
          : unsafe === "program_unreadable"
            ? msg("s01_program_unreadable")
            : unsafe !== ""
              ? msg("s01_state_unsafe")
              : "";
  const { client } = useApp();
  const cancel = useCancel(false);
  const [cleaned, setCleaned] = useState(false);
  const [cleanupFlowId, setCleanupFlowId] = useState<string | null>(null);
  const [cleanupProblem, setCleanupProblem] = useState<string | null>(null);
  const showCleanup = cleanup && !cleaned;
  const cleanupStarted = useRef(false);
  // An earlier setup did not finish: the host does not start the removal, this screen does.
  useEffect(() => {
    if (!cleanup || cleanupStarted.current) return;
    cleanupStarted.current = true;
    client.flowStart("setup.removal", { after: "start" }).then(
      (started) => {
        setCleanupFlowId(started.flowId);
      },
      () => {
        setCleanupProblem("could_not_start");
      },
    );
  }, [cleanup, client]);
  return (
    <Shell
      steps={railSteps(0, 0)}
      title={msg("s01_title")}
      version={init.version}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("s01_next"),
        disabled: unsafeText !== "" || showCleanup,
        disabledReason: unsafeText !== "" ? unsafeText : showCleanup ? msg("remove_text") : undefined,
        onClick: () => {
          go("s02");
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <p className="whitespace-pre-line text-sm">{msg("s01_text")}</p>
        </CardBody>
      </Card>
      {showCleanup ? (
        <Card>
          <CardHeader>
            <CardTitle>{msg("remove_title")}</CardTitle>
          </CardHeader>
          <CardBody>
            <p className="text-sm text-muted-foreground">{msg("remove_start")}</p>
            <RemovalPhases
              flowId={cleanupFlowId}
              onDone={(ok, code) => {
                if (ok) setCleaned(true);
                else setCleanupProblem(code === "" ? "failed" : code);
              }}
            />
            {cleanupProblem !== null ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm text-danger-text">{msg("remove_problem")}</p>
                <p className="font-mono text-xs text-muted-foreground">Code: {cleanupProblem}</p>
                <div>
                  <ReportSaveButton withLinux={false} />
                </div>
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}
      {unsafeText !== "" ? (
        <>
          <Banner tone="danger">{unsafeText}</Banner>
          <Card>
            <CardBody>
              <ReportSaveButton withLinux={false} />
            </CardBody>
          </Card>
        </>
      ) : null}
    </Shell>
  );
}

function useCheckFlow(kind: "check" | "recheck", onDone?: (verdict: string, rows: CheckRowData[], needPrepare: boolean) => void): {
  flowId: string | null;
  starting: boolean;
  startError: string | null;
  verdict: string;
  rows: CheckRowData[];
  needPrepare: boolean;
  failed: boolean;
  notRun: boolean;
  rerun: () => void;
} {
  const { client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [startError, setStartError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const started = useRef(false);
  const savedOnDone = useRef(onDone);
  useEffect(() => {
    savedOnDone.current = onDone;
  }, [onDone]);
  const run = useFlowRun("setup.check", flowId, (data) => {
    const values = data.values ?? {};
    const verdict = typeof values["verdict"] === "string" ? values["verdict"] : "";
    const rows = asCheckRows(values["rows"]);
    const needPrepare =
      typeof values["needPrepare"] === "boolean"
        ? values["needPrepare"]
        : rows.some((row) => row.id.toUpperCase() === "C26" && row.class === "auto");
    savedOnDone.current?.(verdict, rows, needPrepare);
  });

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setStarting(true);
    setStartError(null);
    void client.flowStart("setup.check", { kind }).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
        setStarting(false);
      },
      (error: unknown) => {
        setStarting(false);
        setStartError(typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed");
      },
    );
  }, [client, kind, round]);

  const done = run.done;
  const values = done?.values ?? {};
  const verdict = typeof values["verdict"] === "string" ? values["verdict"] : "";
  const rows = asCheckRows(values["rows"]);
  const needPrepare =
    typeof values["needPrepare"] === "boolean"
      ? values["needPrepare"]
      : rows.some((row) => row.id.toUpperCase() === "C26" && row.class === "auto");

  return {
    flowId,
    starting,
    startError,
    verdict,
    rows,
    needPrepare,
    failed: done !== null && done.outcome !== "ok",
    notRun: checkCouldNotRun(done !== null && done.outcome !== "ok", verdict),
    rerun: () => {
      started.current = false;
      setFlowId(null);
      setRound((n) => n + 1);
    },
  };
}

function CheckScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, setLastCheck } = useApp();
  const [showAll, setShowAll] = useState(false);
  const cancel = useCancel(false);
  const check = useCheckFlow("check", (verdict, rows) => {
    setLastCheck(rows);
    if (verdict === "not_suitable") go("s03");
  });
  const issues = check.rows.filter((i) => i.class !== "pass" && i.class !== "log");
  const passed = check.rows.filter((i) => i.class === "pass");
  const fixCount = check.rows.filter((i) => i.class === "fix").length;
  const verdictLine =
    check.verdict === "ready"
      ? msg("s02_ready")
      : fixCount === 1
        ? msg("s02_needs_one")
        : msg("s02_needs", String(fixCount));
  const running = check.starting || (check.flowId !== null && check.verdict === "" && !check.failed);
  return (
    <Shell
      steps={railSteps(0, 0)}
      title={msg("s02_title")}
      subtitle={msg("s02_subtitle")}
      version={init.version}
      busy={checkShellBusy(running, false)}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        ...checkPrimary({
          running,
          verdict: check.verdict === "" ? "needs" : check.verdict,
          verdictLine,
          checkingLine: msg("s02_checking"),
          nextLabel: msg("btn_next"),
          checkAgainLabel: msg("btn_check_again"),
          busy: false,
        }),
        onClick: () => {
          if (check.verdict !== "ready") {
            check.rerun();
            return;
          }
          go("s04");
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      {check.startError !== null ? <Banner tone="danger">{check.startError}</Banner> : null}
      {running ? (
        <Card>
          <CardBody>
            <p className="text-sm font-semibold">{msg("s02_checking")}</p>
            <Reading />
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardBody>
            <div className="flex flex-col gap-4">
              {check.notRun ? <Banner tone="danger">{msg("s02_not_run")}</Banner> : <p className="text-sm font-semibold">{verdictLine}</p>}
              {check.needPrepare ? <Banner tone="info">{msg("s02_ready_restart")}</Banner> : null}
              {init.entry.welcomeBack ? <Banner tone="info">{msg("s02_welcome_back")}</Banner> : null}
              {issues.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {issues.map((item) => (
                    <CheckRow
                      key={item.id}
                      row={item}
                      onFixed={() => {
                        check.rerun();
                      }}
                    />
                  ))}
                </ul>
              ) : null}
              {passed.length > 0 ? (
                showAll ? (
                  <ul className="flex flex-col gap-2">
                    {passed.map((item) => (
                      <CheckRow
                        key={item.id}
                        row={item}
                        onFixed={() => {
                          check.rerun();
                        }}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {msg("s02_passed", String(passed.length))}{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setShowAll(true);
                      }}
                      aria-expanded={false}
                      className="font-semibold text-action-text hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {stripAccessKey(msg("s02_show_all"))}
                    </button>
                  </p>
                )
              ) : null}
            </div>
          </CardBody>
        </Card>
      )}
    </Shell>
  );
}

function StopScreen(): ReactNode {
  const { init, lastCheck } = useApp();
  const [lateRows, setLateRows] = useState<CheckRowData[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const { client } = useApp();
  useEffect(() => {
    if (lastCheck !== null) return;
    return client.on("flow.done", (data) => {
      if (data.flow !== "setup.check" || data.outcome === "ok") return;
      setLateRows(asCheckRows(data.values?.["rows"]));
    });
  }, [client, lastCheck]);
  const rows = (lastCheck ?? lateRows ?? []).filter((row) => row.class !== "log");
  return (
    <Shell
      steps={railSteps(0, 0)}
      title={msg("s03_title")}
      subtitle={msg("s03_subtitle")}
      version={init.version}
      primary={{
        label: msg("btn_save_report"),
        pending: saving,
        onClick: () => {
          setSaving(true);
          setSaveFailed(false);
          setSavedTo(null);
          void startReportSave(client, false).then(
            (fileName) => {
              setSaving(false);
              setSavedTo(fileName);
            },
            () => {
              setSaving(false);
              setSaveFailed(true);
            },
          );
        },
      }}
    >
      <Banner tone="danger">{msg("s03_verdict")}</Banner>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm">{msg("s03_suitable")}</p>
            <p className="text-sm font-semibold">{msg("s03_what")}</p>
            <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
              <li>{msg("s03_home_todo")}</li>
              <li>{msg("s03_memory_todo")}</li>
              <li>{msg("s03_win10_todo")}</li>
            </ul>
            {rows.length === 0 ? (
              <Reading />
            ) : (
              <ul className="flex flex-col gap-2">
                {rows.map((item) => (
                  <CheckRow
                    key={item.id}
                    row={item}
                    onFixed={() => undefined}
                  />
                ))}
              </ul>
            )}
            {savedTo !== null ? <Banner tone="success">{msg("report_saved", savedTo)}</Banner> : null}
            {saveFailed ? <Banner tone="danger">{msg("report_failed")}</Banner> : null}
            {savedTo !== null && savedTo !== "" ? (
              <div>
                <Button
                  variant="secondary"
                  onClick={() => {
                    void client.showInFolder();
                  }}
                >
                  {stripAccessKey(msg("btn_show_in_folder"))}
                </Button>
              </div>
            ) : null}
            <p className="text-sm text-muted-foreground">{msg("s03_wrong")}</p>
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function LicenseScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, lastCheck, client } = useApp();
  const [accepted, setAccepted] = useState(false);
  const [notices, setNotices] = useState<{ thirdParty: string; sourceOffer: string } | null>(null);
  const [noticesFailed, setNoticesFailed] = useState(false);
  const cancel = useCancel(false);
  const c26 = lastCheck?.find((i) => i.id.toUpperCase() === "C26");
  const needsRestart = c26 !== undefined ? c26.class === "auto" : true;
  useEffect(() => {
    void client
      .notices()
      .then((value) => {
        setNotices(value);
        if (value.thirdParty === "" && value.sourceOffer === "") setNoticesFailed(true);
      })
      .catch(() => {
        setNoticesFailed(true);
      });
  }, [client]);
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s04_subtitle")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("s02"); } }}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("btn_next"),
        disabled: !accepted,
        disabledReason: accepted ? undefined : "Select I accept to continue.",
        onClick: () => {
          go(needsRestart ? "s05" : "s06");
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <Well className="max-h-[45vh] overflow-auto p-4 text-sm whitespace-pre-line xl:max-h-[calc(100vh-15rem)]">{LICENSE_TEXT}</Well>
        </CardBody>
      </Card>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            <p className="text-sm font-semibold">{msg("s04_notices")}</p>
            {noticesFailed ? (
              <p className="text-sm text-muted-foreground">{msg("s04_notices_failed")}</p>
            ) : notices === null ? (
              <Reading />
            ) : (
              <>
                <Well className="max-h-60 overflow-auto p-4 text-sm whitespace-pre-line">{notices.thirdParty}</Well>
                <Well className="max-h-60 overflow-auto p-4 text-sm whitespace-pre-line">{notices.sourceOffer}</Well>
              </>
            )}
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardBody>
          <Checkbox label="I accept" checked={accepted} onChange={(e) => { setAccepted(e.target.checked); }} />
        </CardBody>
      </Card>
    </Shell>
  );
}

function RestartScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const started = useRef(false);
  const run = useFlowRun("setup.preparePc", flowId);
  const cancel = useCancel(true);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.flowStart("setup.preparePc", {}).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
      },
      (error: unknown) => {
        setStartError(typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed");
      },
    );
  }, [client]);
  const values = run.done?.values ?? {};
  const restartNeeded = values["restartNeeded"] === true;
  const resumeCode = typeof values["resumeCode"] === "string" ? values["resumeCode"] : null;
  const feature = typeof values["feature"] === "string" ? values["feature"] : "";
  const wsl = typeof values["wsl"] === "string" ? values["wsl"] : "";
  const working = flowId === null && run.done === null && startError === null;
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s05_title")}
      subtitle={run.done !== null && restartNeeded ? msg("s05_done") : working ? msg("s05_subtitle") : run.done !== null ? msg("s05_subtitle_ready") : msg("s05_subtitle")}
      version={init.version}
      busy={working || restarting}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={
        working
          ? {
              label: "Preparing…",
              disabled: true,
              disabledReason: msg("s05_subtitle"),
              onClick: () => undefined,
            }
          : run.done !== null && restartNeeded
            ? {
                label: msg("s05_next"),
                pending: restarting,
                onClick: () => {
                  setRestarting(true);
                  void client
                    .flowStart("setup.restart", { kind: "feature" })
                    .then(() => client.close(0))
                    .catch(() => {
                      setRestarting(false);
                      setStartError("failed");
                    });
                },
              }
            : {
                label: msg("btn_next"),
                disabled: run.done === null,
                disabledReason: run.done === null ? msg("s05_subtitle") : undefined,
                onClick: () => {
                  go("s06");
                },
              }
      }
    >
      {cancel.open ? <CancelDialog changed onClose={() => { cancel.setOpen(false); }} /> : null}
      {startError !== null ? <Banner tone="danger">{startError}</Banner> : null}
      {working ? (
        <Card>
          <CardBody>
            <p className="text-sm font-semibold">{msg("s05_subtitle")}</p>
            <Reading />
          </CardBody>
        </Card>
      ) : run.done !== null && run.done.outcome !== "ok" ? (
        <Card>
          <CardBody>
            <div className="flex flex-col gap-4">
              <Banner tone="danger">{msg("s05_failed")}</Banner>
              <ReportSaveButton withLinux={false} />
            </div>
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardBody>
            <div className="flex flex-col gap-4">
              {restartNeeded ? <p className="whitespace-pre-line text-sm">{msg("s05_steps")}</p> : <p className="text-sm">{msg("s05_done_no_restart")}</p>}
              {resumeCode !== null && resumeCode !== "registered" ? <Banner tone="warning">{resumeCode}</Banner> : null}
              {feature !== "" || wsl !== "" ? (
                <details className="text-sm">
                  <summary className="cursor-pointer font-semibold">{msg("btn_details")}</summary>
                  <p className="mt-2 text-muted-foreground">{msg("s05_details", init.wslVersion, feature, wsl)}</p>
                </details>
              ) : null}
              {restarting ? <p className="text-sm text-muted-foreground">{msg("later_restarting")}</p> : null}
            </div>
          </CardBody>
        </Card>
      )}
    </Shell>
  );
}

function WelcomeBackScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init } = useApp();
  const check = useCheckFlow("recheck");
  const fixCount = check.rows.filter((i) => i.class === "fix").length;
  const running = check.starting || (check.flowId !== null && check.verdict === "" && !check.failed);
  const issues = check.rows.filter((i) => i.class !== "pass" && i.class !== "log");
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s06_title")}
      subtitle={msg("s06_continue")}
      version={init.version}
      busy={running}
      primary={{
        label: msg("btn_continue"),
        disabled: running || fixCount > 0 || check.notRun,
        disabledReason: running
          ? msg("s06_checking")
          : check.notRun
            ? msg("s02_not_run")
            : fixCount > 0
              ? msg("s02_needs", String(fixCount))
              : undefined,
        onClick: () => {
          go(init.entry.next ?? "s07");
        },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            {init.entry.newRecoveryKey ? <Banner tone="warning">{msg("s06_stopped_key")}</Banner> : null}
            {running ? (
              <>
                <p className="text-sm">{msg("s06_checking")}</p>
                <Reading />
              </>
            ) : check.startError !== null ? (
              <Banner tone="danger">{check.startError}</Banner>
            ) : (
              <>
                {check.notRun ? <Banner tone="danger">{msg("s02_not_run")}</Banner> : <p className="text-sm">{msg("s06_still_ready")}</p>}
                {issues.length > 0 ? (
                  <ul className="flex flex-col gap-2">
                    {issues.map((item) => (
                      <CheckRow
                        key={item.id}
                        row={item}
                        onFixed={() => {
                          check.rerun();
                        }}
                      />
                    ))}
                  </ul>
                ) : null}
              </>
            )}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

interface DriveInfo {
  letter: string;
  freeBytes: number;
}

function eligibleDrives(values: Record<string, unknown>): DriveInfo[] {
  const raw: unknown = values["drives"];
  if (!Array.isArray(raw)) return [];
  const out: DriveInfo[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const drive = entry as Record<string, unknown>;
    if (drive["drive_type"] !== "Fixed") continue;
    if (drive["file_system"] !== "NTFS") continue;
    if (drive["compressed"] === true || drive["encrypted"] === true) continue;
    if (typeof drive["letter"] !== "string" || typeof drive["free_bytes"] !== "number") continue;
    if (drive["free_bytes"] < 15 * 1073741824) continue;
    out.push({ letter: drive["letter"], freeBytes: drive["free_bytes"] });
  }
  out.sort((a, b) => b.freeBytes - a.freeBytes);
  return out;
}

function gbOf(bytes: number): string {
  return String(Math.floor(bytes / 1073741824));
}

interface KeptCard {
  name: string;
  version: string;
  keptOn: string;
  newer: boolean;
  older: boolean;
  unreadable: boolean;
}

function keptFromCode(code: string, values: Record<string, unknown>): KeptCard | null {
  if (code === "none") return null;
  if (code === "kept_unreadable") return { name: "", version: "", keptOn: "", newer: false, older: false, unreadable: true };
  const name = typeof values["business_name"] === "string" ? values["business_name"] : "";
  const version = typeof values["version"] === "string" ? values["version"] : "";
  const keptOn = typeof values["kept_on"] === "string" ? values["kept_on"] : "";
  if (code === "kept") return { name, version, keptOn, newer: false, older: false, unreadable: false };
  if (code === "kept_newer") return { name, version, keptOn, newer: true, older: false, unreadable: false };
  if (code === "kept_older") return { name, version, keptOn, newer: false, older: true, unreadable: false };
  return null;
}

function DataScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, pendingRoots, setPendingRoots, setKeptInstall } = useApp();
  const [drives, setDrives] = useState<DriveInfo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDefault, setErrorDefault] = useState<string | null>(null);
  const [kept, setKept] = useState<KeptCard | null>(null);
  const [useKept, setUseKept] = useState(true);
  const cancel = useCancel(false);

  useEffect(() => {
    void client
      .queryDrives()
      .then((result) => {
        const list = eligibleDrives(result.values ?? {});
        setDrives(list);
        setSelected((current) => current ?? (list.length > 0 && list[0] !== undefined ? `${list[0].letter}\\SlateOps` : null));
      })
      .catch(() => {
        setDrives([]);
      });
  }, [client]);

  useEffect(() => {
    if (selected === null) return;
    let alive = true;
    void client
      .queryKeptRead(selected)
      .then((result) => {
        if (alive) setKept(keptFromCode(result.code, result.values ?? {}));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, selected]);

  const usableKept = kept !== null && !kept.unreadable && !kept.newer && !kept.older;
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s07_title")}
      subtitle={msg("s07_subtitle")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("s06"); } }}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("btn_next"),
        disabled: error !== null || busy || selected === null,
        disabledReason: error ?? (drives === null ? "Reading..." : selected === null ? msg("c07_no_drive") : undefined),
        pending: busy,
        onClick: () => {
          if (selected === null) return;
          setBusy(true);
          setError(null);
          const keep = usableKept && useKept;
          void client
            .queryDataCheck(selected, keep)
            .then((result) => {
              if (result.code === "ready") {
                setPendingRoots({ dataRoot: selected, backupDrive: pendingRoots?.backupDrive ?? "" });
                if (keep) {
                  setKeptInstall({ name: kept.name, version: kept.version, keptOn: kept.keptOn });
                  go("s11");
                } else {
                  setKeptInstall(null);
                  go("s08");
                }
                return;
              }
              if (result.code === "not_empty") {
                setError(msg("s07_not_empty"));
                return;
              }
              if (result.code === "data_folder_parent_unsafe") {
                const fallback = defaultFolderFor(selected, (drives ?? []).map((d) => d.letter));
                setError(msg("s07_parent_unsafe", selected, fallback));
                setErrorDefault(fallback);
                return;
              }
              setError(`Code: ${result.code}`);
            })
            .catch(() => {
              setError(msg("s07_start_failed"));
            })
            .finally(() => {
              setBusy(false);
            });
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">{msg("s07_first")}</p>
            {drives === null ? (
              <Reading />
            ) : drives.length === 0 ? (
              <Banner tone="danger">{msg("c07_no_drive")}</Banner>
            ) : (
              <RadioCard
                name="data-drive"
                options={drives.map((d, i) => ({
                  value: `${d.letter}\\SlateOps`,
                  title: d.letter,
                  description: `${msg("s07_free", gbOf(d.freeBytes))}${i === 0 ? ` · ${msg("s07_most_space")}` : ""}`,
                  checked: selected === `${d.letter}\\SlateOps`,
                }))}
                onChange={(value) => {
                  setKept(null);
                  setSelected(value);
                  setError(null);
                  setErrorDefault(null);
                }}
              />
            )}
            {selected !== null ? <Well className="p-3 text-sm">{msg("s07_folder", selected)}</Well> : null}
            <div>
              <Button
                variant="secondary"
                onClick={() => {
                  void client
                    .pickFolder("data", selected ?? undefined)
                    .then((chosen) => {
                      if (chosen.path !== null) {
                        setKept(null);
                        setSelected(chosen.path);
                        setError(null);
                        setErrorDefault(null);
                      }
                    })
                    .catch(() => undefined);
                }}
              >
                {stripAccessKey(msg("s07_change_folder"))}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{msg("s07_usb_note")}</p>
            {error !== null ? <Banner tone="danger">{error}</Banner> : null}
            {errorDefault !== null ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setKept(null);
                  setSelected(errorDefault);
                  setError(null);
                  setErrorDefault(null);
                }}
              >
                {msg("s07_use_default", errorDefault)}
              </Button>
            ) : null}
          </div>
        </CardBody>
      </Card>
      {kept !== null ? (
        <Card>
          <CardHeader>
            <CardTitle>Kept data</CardTitle>
          </CardHeader>
          <CardBody>
            <div className="flex flex-col gap-4">
              {kept.unreadable ? (
                <Banner tone="warning">{msg("s07_kept_unreadable")}</Banner>
              ) : (
                <p className="text-sm">{msg("s07_kept", kept.name, kept.version, kept.keptOn)}</p>
              )}
              {kept.newer ? <Banner tone="danger">{msg("s07_kept_newer", kept.version)}</Banner> : null}
              {kept.older ? <Banner tone="danger">{msg("s07_kept_older", kept.version)}</Banner> : null}
              {usableKept ? (
                <RadioCard
                  name="kept"
                  options={[
                    { value: "use", title: msg("s07_use_kept"), description: msg("s07_kept", kept.name, kept.version, kept.keptOn), checked: useKept },
                    { value: "new", title: msg("s07_start_new"), description: "Choose another folder.", checked: !useKept },
                  ]}
                  onChange={(v) => {
                    setUseKept(v === "use");
                  }}
                />
              ) : null}
            </div>
          </CardBody>
        </Card>
      ) : null}
    </Shell>
  );
}

function emailError(email: string): string {
  if (email === "") return "";
  return validEmail(email) ? "" : msg("s08_err_email");
}

function OrgScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, setPendingOrg } = useApp();
  const [orgName, setOrgName] = useState("");
  const [yourName, setYourName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [shortOpen, setShortOpen] = useState(false);
  const [typedSlug, setTypedSlug] = useState<string | null>(null);
  const [checkingName, setCheckingName] = useState(false);
  const [nameInUse, setNameInUse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const cancel = useCancel(false);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const timer = checkTimer.current;
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  const shownSlug = (typedSlug ?? labelFromName(orgName)).trim();
  const queueNameCheck = (value: string, open: boolean): void => {
    if (checkTimer.current !== null) clearTimeout(checkTimer.current);
    if (!open || value === "") {
      setCheckingName(false);
      setNameInUse(false);
      return;
    }
    setCheckingName(true);
    checkTimer.current = setTimeout(() => {
      client
        .queryNameCheck(value)
        .then((r) => {
          setNameInUse(r.code === "in_use");
        })
        .catch(() => undefined)
        .finally(() => {
          setCheckingName(false);
        });
    }, 300);
  };

  const orgErr = orgName !== "" ? orgNameProblem(orgName) : "";
  const orgErrText = orgErr === "" ? "" : orgErr === "s08_err_name" ? msg("s08_err_name") : msg("s08_err_name_long");
  const mailErr = email === "" ? "" : emailError(email);
  const pwProblem = password === "" ? "" : passwordProblem(password);
  const pwErr =
    password === ""
      ? ""
      : pwProblem === ""
        ? ""
        : pwProblem === "s08_err_password_long"
          ? msg("s08_err_password_long")
          : pwProblem === "s08_err_password_chars"
            ? msg("s08_err_password_chars")
            : msg("s08_err_password");
  const confirmErr = confirm !== "" && confirm !== password ? msg("s08_err_confirm") : "";
  const slugRuleErr = shortOpen && shownSlug !== "" && !validLabel(shownSlug) ? msg("s08_err_label") : "";

  const canNext =
    orgNameProblem(orgName) === "" &&
    yourName !== "" &&
    validEmail(email) &&
    passwordProblem(password) === "" &&
    confirm === password &&
    (!shortOpen || (!nameInUse && !checkingName && validLabel(shownSlug)));

  const orgProblem = orgNameProblem(orgName);
  const disabledReason = canNext
    ? undefined
    : orgProblem !== ""
      ? orgProblem === "s08_err_name"
        ? msg("s08_err_name")
        : msg("s08_err_name_long")
      : yourName === ""
        ? msg("s08_err_your_name")
        : !validEmail(email)
          ? msg("s08_err_email")
          : pwErr !== ""
            ? pwErr
            : confirmErr !== ""
              ? confirmErr
              : shortOpen && (nameInUse || !validLabel(shownSlug))
                ? nameInUse
                  ? msg("s08_err_label_in_use", shownSlug)
                  : msg("s08_err_label")
                : msg("s08_checking_name", shownSlug);

  const adminPreview = yourName === "" && email === "" ? "" : userFromName(yourName, email);
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s08_title")}
      subtitle={msg("s08_subtitle")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("s07"); } }}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("btn_next"),
        pending: busy,
        disabled: !canNext,
        disabledReason,
        onClick: () => {
          setBusy(true);
          setNameError(null);
          // The answers stay for the S11 summary; the admin password travels
          // only in secret.set and never stays in the React store (PROTOCOL 4).
          void client
            .queryNameCheck(shownSlug)
            .then((result) => {
              if (result.code === "in_use") {
                setNameError(msg("s08_err_label_in_use", shownSlug));
                setShortOpen(true);
                return;
              }
              if (result.code === "label_invalid") {
                setNameError(msg("s08_err_label"));
                setShortOpen(true);
                return;
              }
              if (result.code !== "free" && result.code !== "unreadable") {
                setNameError(`Code: ${result.code}`);
                return;
              }
              if (result.code === "unreadable") {
                void client.logAppend("info", "name-check unreadable").catch(() => undefined);
              }
              return client.secretSet("adminPassword", password).then(() => {
                setPendingOrg({ orgName, yourName, email, label: shownSlug });
                setPassword("");
                setConfirm("");
                go("s10");
              });
            })
            .catch(() => {
              setNameError(msg("s07_start_failed"));
            })
            .finally(() => {
              setBusy(false);
            });
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Field
              label={msg("s08_name")}
              name="orgName"
              value={orgName}
              hint={msg("s08_name_help")}
              error={orgErrText}
              onChange={(e) => {
                setOrgName(e.target.value);
              }}
            />
            <Field
              label={msg("s08_your_name")}
              name="yourName"
              value={yourName}
              onChange={(e) => {
                setYourName(e.target.value);
              }}
            />
            <Field
              label={msg("s08_email")}
              name="email"
              type="email"
              value={email}
              hint={msg("s08_email_help")}
              error={mailErr}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
            <p className="text-sm text-muted-foreground xl:mt-7 xl:self-start">
              {msg("s08_address_line", shownSlug === "" ? "…" : shownSlug)}{" "}
              <button
                type="button"
                onClick={() => {
                  setShortOpen((v) => !v);
                }}
                className="font-semibold text-action-text hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {stripAccessKey(msg("s08_address_change"))}
              </button>
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:col-span-2">
              <Field
                label={msg("s08_password")}
                name="password"
                showToggle
                value={password}
                hint={msg("s08_password_help")}
                error={pwErr}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
              />
              <Field
                label={msg("s08_confirm")}
                name="confirm"
                showToggle
                value={confirm}
                error={confirmErr}
                onChange={(e) => {
                  setConfirm(e.target.value);
                }}
              />
            </div>
            {password !== "" ? (
              <RuleChecklist
                rules={[
                  { label: "At least 12 characters", met: Array.from(password).length >= 12 },
                  { label: "No more than 72 characters", met: new TextEncoder().encode(password).length <= 72 },
                  { label: "Letters, numbers, spaces and symbols only", met: pwProblem !== "s08_err_password_chars" },
                ]}
              />
            ) : null}
            {shortOpen ? (
              <div className="flex flex-col gap-4 rounded-lg border border-border p-4 xl:col-span-2">
                <Field
                  label={msg("s08_slug")}
                  name="slug"
                  value={shownSlug}
                  hint={msg("s08_slug_help")}
                  error={slugRuleErr}
                  onChange={(e) => {
                    const value = e.target.value;
                    setTypedSlug(value);
                    queueNameCheck(value, true);
                  }}
                />
                {checkingName ? <p className="text-sm text-muted-foreground">{msg("s08_checking_name", shownSlug)}</p> : null}
                {nameInUse ? <Banner tone="danger">{msg("s08_err_label_in_use", shownSlug)}</Banner> : null}
                {adminPreview !== "" ? <p className="text-sm text-muted-foreground">Sign-in name: {adminPreview}</p> : null}
              </div>
            ) : null}
            {nameError !== null ? <Banner tone="danger">{nameError}</Banner> : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function BackupScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, pendingRoots, setPendingRoots } = useApp();
  const [drives, setDrives] = useState<DriveInfo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useCancel(false);
  const dataDrive = pendingRoots?.dataRoot.slice(0, 2) ?? "";

  useEffect(() => {
    void client
      .queryDrives()
      .then((result) => {
        const raw: unknown = result.values?.["drives"];
        const out: DriveInfo[] = [];
        if (Array.isArray(raw)) {
          for (const entry of raw) {
            if (typeof entry !== "object" || entry === null) continue;
            const drive = entry as Record<string, unknown>;
            if (typeof drive["letter"] !== "string" || typeof drive["free_bytes"] !== "number") continue;
            out.push({ letter: drive["letter"], freeBytes: drive["free_bytes"] });
          }
        }
        out.sort((a, b) => b.freeBytes - a.freeBytes);
        setDrives(out);
        setSelected((current) => {
          if (current !== null) return current;
          const first = out.find((d) => d.letter !== dataDrive) ?? out[0];
          return first !== undefined ? first.letter : null;
        });
      })
      .catch(() => {
        setDrives([]);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const confirmNeeded = selected !== null && dataDrive !== "" && selected === dataDrive;
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s10_title")}
      subtitle={msg("s10_subtitle")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("s08"); } }}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("btn_next"),
        pending: busy,
        disabled: error !== null || (confirmNeeded && !confirmed) || selected === null,
        disabledReason: error ?? (confirmNeeded && !confirmed ? msg("s10_confirm", selected) : undefined),
        onClick: () => {
          if (selected === null) return;
          setBusy(true);
          setError(null);
          const drive = selected;
          void client
            .queryDriveCheck(drive)
            .then((result) => {
              if (result.code !== "ready") {
                if (result.code === "not_writable") setError(msg("s10_not_writable", drive));
                else if (result.code === "too_small") {
                  const values = result.values ?? {};
                  const free = typeof values["free_gb"] === "number" ? String(values["free_gb"]) : "?";
                  setError(msg("s10_too_small", drive, free));
                } else setError(`Code: ${result.code}`);
                return;
              }
              setPendingRoots({
                dataRoot: pendingRoots?.dataRoot ?? "",
                backupDrive: drive,
              });
              go("s11");
            })
            .catch(() => {
              setError(msg("s07_start_failed"));
            })
            .finally(() => {
              setBusy(false);
            });
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">{msg("s10_first")}</p>
            {drives === null ? (
              <Reading />
            ) : drives.length === 0 ? (
              <Banner tone="danger">{msg("s10_none")}</Banner>
            ) : (
              <RadioCard
                name="backup-drive"
                options={drives.map((d) => ({
                  value: d.letter,
                  title: d.letter === dataDrive ? `${d.letter} (data)` : d.letter,
                  description: d.letter === dataDrive ? msg("s10_data_drive", d.letter) : msg("s07_free", gbOf(d.freeBytes)),
                  checked: selected === d.letter,
                }))}
                onChange={(value) => {
                  setSelected(value);
                  setError(null);
                }}
              />
            )}
            <p className="text-sm text-muted-foreground">{msg("s10_plug")}</p>
            {confirmNeeded ? (
              <Checkbox
                label={msg("s10_confirm", dataDrive)}
                checked={confirmed}
                onChange={(e) => {
                  setConfirmed(e.target.checked);
                }}
              />
            ) : null}
            {error !== null ? <Banner tone="danger">{error}</Banner> : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function ReadyScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, pendingOrg, pendingRoots, keptInstall, lastCheck, setInstallParams, setInstallFlowId, setInstallFailure } = useApp();
  const [busy, setBusy] = useState(false);
  const [startFailed, setStartFailed] = useState<string | null>(null);
  const cancel = useCancel(false);
  const kept = keptInstall;
  const dataRoot = pendingRoots?.dataRoot ?? "";
  const backupDrive = pendingRoots?.backupDrive ?? "";
  const backupTarget = backupDrive === "" ? "" : `${backupDrive}\\SlateOps-backups`;
  const ready = kept !== null ? dataRoot !== "" : pendingOrg !== null && dataRoot !== "" && backupDrive !== "";
  const slug = pendingOrg?.label ?? "";
  const fullRows: [string, string, string][] =
    pendingOrg === null
      ? []
      : [
          [msg("s11_org", pendingOrg.orgName), "s08", "Your organization"],
          [msg("s11_admin", pendingOrg.email), "s08", "Your organization"],
          [msg("s11_data", dataRoot), "s07", "Where to keep your data"],
          [msg("s11_backups", backupTarget), "s10", "Where to keep backups"],
          [msg("s11_address", `https://${slug}.local`), "s08", "Your organization"],
        ];
  const keptRows: [string, string, string][] =
    kept === null
      ? []
      : [
          [msg("s11_address", `https://${slug === "" ? "…" : slug}.local`), "s07", "Where to keep your data"],
          [msg("s11_data", dataRoot), "s07", "Where to keep your data"],
        ];
  const rows = kept === null ? fullRows : keptRows;
  const recheckRows = (lastCheck ?? []).filter((row) => row.class === "fix");
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s11_title")}
      subtitle={msg("s11_subtitle")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go(kept === null ? "s10" : "s07"); } }}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("s11_next"),
        pending: busy,
        disabled: !ready,
        disabledReason: ready ? undefined : msg("s11_subtitle"),
        onClick: () => {
          setBusy(true);
          setStartFailed(null);
          setInstallFailure(null);
          // Typed flow params only: answers, roots and the kept flag. No
          // helper, job or secret fields are built in the UI (PROTOCOL 10).
          // The admin password was handed to the host at the S08 Next click.
          const baseAnswers =
            pendingOrg === null
              ? { orgName: "", yourName: "", email: "", label: "" }
              : { orgName: pendingOrg.orgName, yourName: pendingOrg.yourName, email: pendingOrg.email, label: pendingOrg.label };
          const params =
            kept === null
              ? { answers: baseAnswers, dataRoot, backupDrive, kept: false as const }
              : { answers: { orgName: kept.name }, dataRoot, backupDrive: "", kept: true as const };
          void client.flowStart("setup.install", params).then(
            (started) => {
              setInstallParams(params);
              setInstallFlowId(started.flowId);
              setBusy(false);
              go("s12");
            },
            (error: unknown) => {
              setBusy(false);
              // A refusal rejects: the screen shows the code and stays (never s12).
              setStartFailed(typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed");
            },
          );
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      {startFailed !== null ? <Banner tone="danger">{startFailed}</Banner> : null}
      {!ready ? (
        <Card>
          <CardBody>
            <Reading />
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardBody>
            <div className="flex flex-col gap-4">
              {kept !== null ? <Banner tone="info">{msg("s07_kept", kept.name, kept.version, kept.keptOn)}</Banner> : null}
              {recheckRows.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {recheckRows.map((item) => (
                    <CheckRow
                      key={item.id}
                      row={item}
                      onFixed={() => undefined}
                    />
                  ))}
                </ul>
              ) : null}
              <ul className="flex flex-col gap-2">
                {rows.map(([text, target, name]) => (
                  <li key={text} className="flex items-center justify-between gap-4 rounded-lg bg-muted px-3 py-2 text-sm shadow-well">
                    <span>{text}</span>
                    <button
                      type="button"
                      onClick={() => {
                        go(target);
                      }}
                      aria-label={`Change ${name}`}
                      className="h-8 shrink-0 rounded-lg px-2 text-sm font-semibold text-action-text hover:bg-tint-hover focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {stripAccessKey(msg("s11_change"))}
                    </button>
                  </li>
                ))}
                {kept === null ? <li className="rounded-lg bg-muted px-3 py-2 text-sm shadow-well">{msg("s11_edition")}</li> : null}
              </ul>
            </div>
          </CardBody>
        </Card>
      )}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            <p className="text-sm">{msg("s11_time")}</p>
            <Disclosure title={msg("s11_what")}>
              {msg("s11_what_text")}
              {"\n\n"}
              {msg("s11_what_lid")}
            </Disclosure>
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function InstallScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, keptInstall, installFlowId, setInstallFailure, setInstallResult, setLastCheck } = useApp();
  const savedGo = useRef(go);
  useEffect(() => {
    savedGo.current = go;
  }, [go]);
  useFlowRun("setup.install", installFlowId, (done) => {
    if (done.code === "recheck_fix") {
      // The host recheck found fixes: back to the summary with the rows.
      setLastCheck(asCheckRows(done.values?.["rows"]));
      setInstallFailure(null);
      setInstallResult(null);
      savedGo.current("s11");
      return;
    }
    if (done.outcome === "ok") {
      const values = done.values ?? {};
      const address = typeof values["address"] === "string" ? values["address"] : null;
      const adminEmail = typeof values["adminEmail"] === "string" ? values["adminEmail"] : null;
      const securityCode = typeof values["securityCode"] === "string" ? values["securityCode"] : null;
      if (address === null || adminEmail === null || securityCode === null) {
        setInstallFailure({ code: done.code, detail: "The install finished without its result values." });
        savedGo.current("s13");
        return;
      }
      setInstallFailure(null);
      setInstallResult({ address, adminEmail, securityCode, keyReady: values["keyReady"] === true });
      savedGo.current(keptInstall !== null ? "s15" : "s14");
      return;
    }
    const values = done.values ?? {};
    const rows = asCheckRows(values["rows"]);
    setInstallResult(null);
    setInstallFailure({
      code: done.code,
      stage: done.stage,
      textKey: typeof values["textKey"] === "string" ? values["textKey"] : undefined,
      detail: done.detail,
      rows: rows.length > 0 ? rows : undefined,
    });
    savedGo.current("s13");
  });
  const cancel = useCancel(true);
  return (
    <Shell
      steps={railSteps(2, 2)}
      title={msg("s12_title")}
      subtitle={msg("s12_subtitle")}
      version={init.version}
      busy
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: "Installing…",
        disabled: true,
        disabledReason: msg("s12_subtitle"),
        onClick: () => undefined,
      }}
    >
      {cancel.open ? <CancelDialog changed onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <MilestoneFlowProgress flow="setup.install" flowId={installFlowId} />
        </CardBody>
      </Card>
      <Card>
        <CardBody>
          <p className="text-sm text-muted-foreground">{msg("s12_box")}</p>
        </CardBody>
      </Card>
    </Shell>
  );
}

function failureText(stage: number | undefined, textKey: string | undefined): string {
  if (textKey !== undefined && textKey !== "s13_could_not") {
    return hasCopy(textKey) ? msg(textKey) : textKey;
  }
  const stageText = stage === undefined || stage === 0 ? msg("s12_stage_data") : hasCopy(`s12_fail${String(stage)}`) ? msg(`s12_fail${String(stage)}`) : `step ${String(stage)}`;
  return msg("s13_could_not", stageText);
}

function StoppedScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, installFailure, installParams, setInstallFlowId, setInstallFailure } = useApp();
  const [late, setLate] = useState<typeof installFailure>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const cancel = useCancel(true);
  useEffect(() => {
    if (installFailure !== null) return;
    return client.on("flow.done", (data) => {
      if (data.flow !== "setup.install" || data.outcome === "ok") return;
      const values = data.values ?? {};
      setLate({
        code: data.code,
        stage: data.stage,
        textKey: typeof values["textKey"] === "string" ? values["textKey"] : undefined,
        detail: data.detail,
        rows: undefined,
      });
    });
  }, [client, installFailure]);
  const failure = installFailure ?? late;
  return (
    <Shell
      steps={railSteps(2, 2)}
      title={msg("s13_title")}
      version={init.version}
      primary={{
        label: msg("btn_try_again"),
        pending: busy,
        onClick: () => {
          if (installParams === null) {
            go("s11");
            return;
          }
          setBusy(true);
          void client.flowStart("setup.install", installParams).then(
            (started) => {
              setInstallFailure(null);
              setInstallFlowId(started.flowId);
              setBusy(false);
              go("s12");
            },
            (error: unknown) => {
              setBusy(false);
              setInstallFailure({
                code: typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed",
              });
            },
          );
        },
      }}
    >
      {cancel.open ? <CancelDialog changed onClose={() => { cancel.setOpen(false); }} /> : null}
      {failure === null ? (
        <Card>
          <CardBody>
            <Reading />
          </CardBody>
        </Card>
      ) : (
        <>
          <Banner tone="danger">{failureText(failure.stage, failure.textKey)}</Banner>
          <Card>
            <CardBody>
              <div className="flex flex-col gap-4">
                <p className="whitespace-pre-line text-sm">{msg("s13_what")}</p>
                {failure.rows !== undefined && failure.rows.length > 0 ? (
                  <ul className="flex flex-col gap-2">
                    {failure.rows.map((item) => (
                      <CheckRow
                        key={item.id}
                        row={item}
                        onFixed={() => undefined}
                      />
                    ))}
                  </ul>
                ) : null}
                <Disclosure title={msg("s13_details")}>
                  {failure.detail ?? `Code: ${failure.code}`}
                  {"\n"}
                  {msg("m05_detail_code", failure.code)}
                </Disclosure>
                <div className="flex flex-wrap gap-2">
                  <ReportSaveButton withLinux />
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setRemoving(true);
                    }}
                  >
                    {stripAccessKey(msg("s13_remove"))}
                  </Button>
                </div>
                {removing ? <CancelRemovalDialog onClose={() => { setRemoving(false); }} /> : null}
                <p className="text-sm text-muted-foreground">{msg("s13_remove_what")}</p>
              </div>
            </CardBody>
          </Card>
        </>
      )}
    </Shell>
  );
}

function KeyScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client } = useApp();
  const [key, setKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedTo, setSavedTo] = useState("");
  const [printed, setPrinted] = useState(false);
  const [usb, setUsb] = useState<{ letter: string; label: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const busyMaking = making || (key === null && loadError === null);

  useEffect(() => {
    let alive = true;
    void client
      .recoveryGet()
      .then((value) => {
        if (alive) setKey(value.key);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "";
        if (code === "recovery_key_missing") {
          setMaking(true);
          void client
            .flowStart("setup.newKey", {})
            .then((started) => waitFlowDone(client, started.flowId))
            .then((finished) => (finished.outcome === "ok" ? client.recoveryGet() : Promise.reject(new Error(finished.code))))
            .then(
              (value) => {
                if (alive) {
                  setKey(value.key);
                  setMaking(false);
                }
              },
              () => {
                if (alive) {
                  setMaking(false);
                  setLoadError("recovery_key_missing");
                }
              },
            )
            .catch(() => {
              if (alive) {
                setMaking(false);
                setLoadError("recovery_key_missing");
              }
            });
          return;
        }
        setLoadError(code === "" ? "failed" : code);
      });
    void client
      .recoveryListUsb()
      .then((value) => {
        if (alive) setUsb(value.drives);
      })
      .catch(() => {
        if (alive) setUsb([]);
      });
    return () => {
      alive = false;
    };
  }, [client]);

  useEffect(() => {
    return () => {
      setKey(null);
      void client.recoveryDiscard().catch(() => undefined);
    };
  }, [client]);

  return (
    <Shell
      steps={railSteps(3, 3)}
      title={msg("s14_title")}
      subtitle={msg("s14_subtitle")}
      version={init.version}
      busy={busyMaking}
      primary={
        busyMaking
          ? {
              label: "Making key…",
              disabled: true,
              disabledReason: msg("s14_making"),
              onClick: () => undefined,
            }
          : {
              label: msg("s15_finish"),
              pending: busy,
              disabled: !checked || key === null,
              disabledReason: !checked ? "Confirm that you saved the key." : key === null ? msg("s14_making") : undefined,
              onClick: () => {
                setBusy(true);
                void client
                  .flowStart("setup.keySaved", {})
                  .then(() => client.recoveryDiscard())
                  .catch(() => undefined)
                  .finally(() => {
                    setKey(null);
                    setBusy(false);
                    go("s15");
                  });
              },
            }
      }
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm">{msg("s14_text")}</p>
            {loadError !== null ? <Banner tone="danger">{msg("s14_key_failed")}</Banner> : null}
            {busyMaking ? (
              <p className="text-sm font-semibold">{msg("s14_making")}</p>
            ) : (
              <Well className="p-4 text-center font-mono text-base tracking-widest" aria-label="Recovery key">
                {key ?? "···· ···· ···· ···· ···· ····"}
              </Well>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  void client.recoveryPrint().then(() => {
                    setPrinted(true);
                  });
                }}
              >
                {stripAccessKey(msg("s14_print"))}
              </Button>
              {usb === null ? (
                <Reading />
              ) : usb.length === 0 ? (
                <span className="self-center text-sm text-muted-foreground">{msg("s14_no_usb")}</span>
              ) : (
                usb.map((d) => (
                  <Button
                    key={d.letter}
                    variant="secondary"
                    pending={saving}
                    onClick={() => {
                      setSaving(true);
                      void client
                        .recoverySave(d.letter)
                        .then((r) => {
                          setSavedTo(r.path);
                        })
                        .catch(() => undefined)
                        .finally(() => {
                          setSaving(false);
                        });
                    }}
                  >
                    {stripAccessKey(msg("s14_usb"))} ({d.letter})
                  </Button>
                ))
              )}
            </div>
            {printed ? <Banner tone="success">{msg("s14_printed")}</Banner> : null}
            {savedTo !== "" ? <Banner tone="success">{msg("s14_saved", savedTo)}</Banner> : null}
            <Checkbox
              label={msg("s14_check")}
              checked={checked}
              onChange={(e) => {
                setChecked(e.target.checked);
              }}
            />
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function DoneScreen(): ReactNode {
  const { init, client, installResult } = useApp();
  const [late, setLate] = useState<typeof installResult>(null);
  useEffect(() => {
    if (installResult !== null) return;
    return client.on("flow.done", (data) => {
      if (data.flow !== "setup.install" || data.outcome !== "ok") return;
      const values = data.values ?? {};
      const address = typeof values["address"] === "string" ? values["address"] : null;
      const adminEmail = typeof values["adminEmail"] === "string" ? values["adminEmail"] : null;
      const securityCode = typeof values["securityCode"] === "string" ? values["securityCode"] : null;
      if (address === null || adminEmail === null || securityCode === null) return;
      setLate({ address, adminEmail, securityCode, keyReady: values["keyReady"] === true });
    });
  }, [client, installResult]);
  const result = installResult ?? late;
  const address = result?.address ?? init.address ?? null;
  const email = result?.adminEmail ?? null;
  const code = result?.securityCode ?? null;
  const host = address === null ? "" : address.replace(/^https?:\/\//, "");
  return (
    <Shell
      steps={railSteps(3, 4)}
      title={msg("s15_title")}
      version={init.version}
      primary={{
        label: msg("s15_finish"),
        onClick: () => {
          void client.close(0).catch(() => undefined);
        },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <StatusBadge variant="success">{msg("word_ready")}</StatusBadge>
            {address === null ? (
              <Reading />
            ) : (
              <>
                <p className="text-sm">{email === null ? msg("s15_step1_no_address", host) : msg("s15_step1", host, email)}</p>
                <p className="text-sm">{msg("s15_step2")}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void client.openExternal(address).catch(() => undefined);
                    }}
                  >
                    {stripAccessKey(msg("s15_open"))}
                  </Button>
                </div>
              </>
            )}
            <p className="text-sm">{msg("s15_step3")}</p>
            <div className="flex flex-col items-start gap-2">
              {address === null ? <Reading /> : <QrCode text={`http://${host}/trust`} />}
              {code === null ? <Reading /> : <p className="text-sm [overflow-wrap:anywhere]">{msg("s15_security", code)}</p>}
            </div>
            <p className="text-sm text-muted-foreground">{msg("s15_desk")}</p>
            <p className="text-sm text-muted-foreground">{msg("s15_starts")}</p>
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

export function SetupScreens({ screen, go }: { screen: string; go: (s: string) => void }): ReactNode {
  switch (screen) {
    case "s01":
      return <WelcomeScreen go={go} />;
    case "s02":
      return <CheckScreen go={go} />;
    case "s03":
      return <StopScreen />;
    case "s04":
      return <LicenseScreen go={go} />;
    case "s05":
      return <RestartScreen go={go} />;
    case "s06":
      return <WelcomeBackScreen go={go} />;
    case "s07":
      return <DataScreen go={go} />;
    case "s08":
      return <OrgScreen go={go} />;
    case "s10":
      return <BackupScreen go={go} />;
    case "s11":
      return <ReadyScreen go={go} />;
    case "s12":
      return <InstallScreen go={go} />;
    case "s13":
      return <StoppedScreen go={go} />;
    case "s14":
      return <KeyScreen go={go} />;
    case "s15":
      return <DoneScreen />;
    default:
      return <WelcomeScreen go={go} />;
  }
}
