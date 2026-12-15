import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "../components/banner";
import { Button } from "../components/button";
import { Card, CardBody, Well } from "../components/card";
import { Checkbox } from "../components/checkbox";
import { Dialog } from "../components/dialog";
import { Field } from "../components/field";
import { QrCode } from "../components/qr-code";
import { StatusBadge } from "../components/badge";
import { label as stripAccessKey, msg } from "../copy";
import { ReportSaveButton, StageFlowProgress } from "../components/flow-progress";
import { Reading } from "../components/reading";
import { useFlowRun } from "../ipc/use-flow";
import { passwordProblem } from "../validators";

interface MaintStatus {
  state: string;
  emailConfigured: boolean;
  backupFolder: string;
  backupBad: boolean;
  networkChanged: boolean;
  stopped: boolean;
  notStarted: boolean;
}

function statusFromValues(values: Record<string, unknown>, code: string): MaintStatus {
  return {
    state: typeof values["state"] === "string" ? values["state"] : code,
    emailConfigured: values["email_configured"] === true,
    backupFolder: typeof values["backup_folder"] === "string" ? values["backup_folder"] : "",
    backupBad: typeof values["backup"] === "string" && values["backup"] !== "ok",
    networkChanged: values["network_changed"] === true,
    stopped: values["stopped"] === true,
    notStarted: code === "not_started",
  };
}

function MaintPage({ title, children, onClose, busy = false, wide = false }: { title: string; children: ReactNode; onClose?: () => void; busy?: boolean; wide?: boolean }): ReactNode {
  const { init } = useApp();
  const address = init.address ?? "";
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-busy={busy ? "true" : undefined}>
      <main className="min-h-0 flex-1 overflow-y-auto p-5 xl:px-10 xl:py-8" aria-label={title}>
        <div className={`mx-auto flex max-w-160 flex-col gap-4 ${wide ? "xl:max-w-6xl" : "xl:max-w-5xl"}`}>
          <header className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h1>{title}</h1>
              <p className="text-sm text-muted-foreground">{msg("m01_subtitle", init.version, address)}</p>
            </div>
            {onClose !== undefined ? (
              <Button variant="ghost" onClick={onClose}>
                {stripAccessKey(msg("btn_close"))}
              </Button>
            ) : null}
          </header>
          {children}
        </div>
      </main>
    </div>
  );
}

function ActionCard({
  title,
  hint,
  action,
  onAction,
  disabled,
}: {
  title: string;
  hint: string;
  action: string;
  onAction: () => void;
  disabled?: boolean;
}): ReactNode {
  return (
    <Card>
      <CardBody>
        <div className="flex flex-col items-start gap-2">
          <span className="text-sm font-semibold">{title}</span>
          <span className="text-sm text-muted-foreground">{hint}</span>
          <Button variant="secondary" disabled={disabled} onClick={onAction} className="whitespace-nowrap">
            {action}
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

function useMaintStatus(): { flowId: string | null; status: MaintStatus | null; pending: boolean; failed: string | null; refresh: () => void } {
  const { client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const started = useRef(false);
  const run = useFlowRun("maint.status", flowId);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.flowStart("maint.status", {}).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
      },
      (error: unknown) => {
        setFailed(typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed");
      },
    );
  }, [client, round]);
  const done = run.done;
  const status = done?.outcome === "ok" ? statusFromValues(done.values ?? {}, done.code) : null;
  return {
    flowId,
    status,
    pending: done === null && failed === null,
    failed: failed ?? (done !== null && done.outcome !== "ok" ? done.code : null),
    refresh: () => {
      started.current = false;
      setFailed(null);
      setFlowId(null);
      setRound((n) => n + 1);
    },
  };
}

function MaintHome({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client, notice, setNotice } = useApp();
  const { status, pending, failed, refresh } = useMaintStatus();
  const [powerBusy, setPowerBusy] = useState(false);
  const address = init.address ?? "";
  const running = status !== null && !status.notStarted && !status.stopped;
  const statusLine = status === null ? "" : status.notStarted ? msg("m01_not_started") : status.stopped ? msg("m01_stopped") : status.state === "running" ? msg("m01_running") : msg("m01_not_ready");
  return (
    <MaintPage title={msg("m01_title")} wide>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            {pending ? (
              <Reading />
            ) : failed !== null ? (
              <Banner tone="danger">{failed}</Banner>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  {running ? <StatusBadge variant="success">{msg("word_ready")}</StatusBadge> : <StatusBadge variant="secondary">{msg("word_stop")}</StatusBadge>}
                  <span className="text-sm font-semibold">{statusLine}</span>
                </div>
                <p className="text-sm text-muted-foreground">{address}</p>
              </>
            )}
            {notice !== null ? <Banner tone="success">{notice}</Banner> : null}
            {status !== null && !status.emailConfigured ? <Banner tone="warning">{msg("m01_email_not_set")}</Banner> : null}
            {status !== null && status.backupBad ? <Banner tone="warning">{msg("m01_needs_backup_repair", status.backupFolder)}</Banner> : null}
            {status !== null && status.networkChanged ? <Banner tone="warning">{msg("m01_needs_network")}</Banner> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  if (address !== "") void client.openExternal(address);
                }}
              >
                {stripAccessKey(msg("m01_open"))}
              </Button>
              <ReportSaveButton withLinux />
            </div>
            <p className="text-xs text-muted-foreground">{msg("m01_report_hint")}</p>
          </div>
        </CardBody>
      </Card>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <ActionCard title={msg("m01_open")} hint={msg("m01_open_hint")} action="Open" onAction={() => { if (address !== "") void client.openExternal(address); }} />
        <ActionCard title={msg("m01_email")} hint={msg("m01_email_hint")} action="Set up" onAction={() => { setNotice(null); go("m02"); }} />
        <ActionCard title={msg("m01_backup")} hint={msg("m01_backup_hint")} action="Change" onAction={() => { setNotice(null); go("m03"); }} />
        <ActionCard title={msg("m01_key")} hint={msg("m01_key_hint")} action="New key" onAction={() => { setNotice(null); go("m04-confirm"); }} />
        <ActionCard
          title={msg("m01_repair")}
          hint={msg("m01_repair_hint")}
          action="Repair"
          onAction={() => {
            setNotice(null);
            go("m01-repair");
          }}
        />
        <ActionCard
          title={msg("m01_restore")}
          hint={msg("m01_restore_hint")}
          action="Restore"
          onAction={() => { setNotice(null); go("m01-restore-confirm"); }}
        />
        <ActionCard
          title={msg("m01_adminpw")}
          hint={msg("m01_adminpw_hint")}
          action={stripAccessKey(msg("adminpw_go"))}
          onAction={() => { setNotice(null); go("m01-adminpw"); }}
        />
        <ActionCard
          title={status !== null && status.stopped ? msg("m01_start") : msg("m01_stop")}
          hint={status !== null && status.stopped ? msg("m01_start_hint") : msg("m01_stop_hint")}
          action={status !== null && status.stopped ? msg("m01_start") : stripAccessKey(msg("m01_stop_confirm_go"))}
          disabled={powerBusy}
          onAction={() => {
            if (status !== null && status.stopped) {
              setPowerBusy(true);
              void client
                .flowStart("maint.power", { job: "start" })
                .catch(() => undefined)
                .finally(() => {
                  setPowerBusy(false);
                  refresh();
                });
            } else {
              setNotice(null);
              go("m01-stop-confirm");
            }
          }}
        />
      </div>
      <Card>
        <CardBody>
          <div className="flex flex-col items-start gap-2">
            <span className="text-sm font-semibold">{msg("m01_code")}</span>
            <span className="text-sm text-muted-foreground">{msg("m01_code_hint")}</span>
            <Button variant="secondary" onClick={() => { go("m01-code"); }}>
              {stripAccessKey(msg("m01_code"))}
            </Button>
          </div>
        </CardBody>
      </Card>
      {powerBusy ? <Banner tone="info">{msg("m01_starting")}</Banner> : null}
      <p className="text-xs text-muted-foreground">{msg("m01_footer")}</p>
    </MaintPage>
  );
}

function EmailScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { client, setNotice } = useApp();
  const [provider, setProvider] = useState("gmail");
  const [manualProvider, setManualProvider] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState("");
  const [server, setServer] = useState("");
  const [portText, setPortText] = useState("465");
  const [user, setUser] = useState("");

  if (provider === "outlook") {
    return (
      <MaintPage title={msg("m02_title")}>
        <Banner tone="warning">{msg("s09_outlook")}</Banner>
        <Button variant="primary" onClick={() => { go("m01"); }}>
          {stripAccessKey(msg("m01_restore_back"))}
        </Button>
      </MaintPage>
    );
  }
  return (
    <MaintPage title={msg("m02_title")}>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <div className="flex gap-2" role="radiogroup" aria-label={msg("s09_provider")}>
              {(["gmail", "other"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={provider === p}
                  onClick={() => {
                    setProvider(p);
                    setManualProvider(true);
                  }}
                  className={`h-9 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring ${provider === p ? "bg-secondary" : "hover:bg-tint-hover"}`}
                >
                  {p === "gmail" ? msg("s09_gmail") : msg("s09_other")}
                </button>
              ))}
            </div>
            <Field label={msg("s09_from")} name="from" value={from} onChange={(e) => { setFrom(e.target.value); }} />
            {provider === "gmail" ? (
              <p className="text-sm text-muted-foreground">{msg("s09_gmail_help", msg("s09_gmail_2sv_link"), msg("s09_gmail_link"))}</p>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={msg("s09_server")} name="server" value={server} onChange={(e) => { setServer(e.target.value); }} />
                  <Field label={msg("s09_port")} name="port" value={portText} onChange={(e) => { setPortText(e.target.value); }} />
                </div>
                <Field label={msg("s09_user")} name="user" value={user} onChange={(e) => { setUser(e.target.value); }} />
              </>
            )}
            <Field
              label={provider === "gmail" ? msg("s09_app_password") : msg("s09_password")}
              name="mailpw"
              showToggle
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
            {error !== null ? <Banner tone="danger">{error}</Banner> : null}
            {sent ? (
              <Banner tone="success">{msg("m02_test_sent_admin")}</Banner>
            ) : (
              <p className="text-sm text-muted-foreground">{msg("m02_sending")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                pending={busy}
                onClick={() => {
                  const gmail = provider === "gmail";
                  const host = gmail ? "smtp.gmail.com" : server.trim();
                  const port = gmail ? 465 : Number.parseInt(portText.trim(), 10);
                  const login = gmail ? from.trim() : user.trim() === "" ? from.trim() : user.trim();
                  if (from.trim() === "" || host === "" || !Number.isFinite(port) || login === "" || password === "") {
                    setError(msg("s09_err_fields"));
                    return;
                  }
                  setBusy(true);
                  setError(null);
                  const domain = from.trim().split("@")[1] ?? "";
                  const detect = domain === "" || manualProvider ? Promise.resolve(null) : client.queryProviderDetect(domain).catch(() => null);
                  void detect
                    .then((detected) => {
                      if (detected !== null && !manualProvider) {
                        if (detected.code === "gmail") setProvider("gmail");
                        else if (detected.code === "outlook") setProvider("outlook");
                        else setProvider("other");
                      }
                      return client.secretSet("smtpPassword", password);
                    })
                    .then(() =>
                      client.flowStart("maint.email", {
                        host,
                        port,
                        user: login,
                        senderEmail: from.trim(),
                        senderName: from.trim(),
                      }),
                    )
                    .then(
                      (started) =>
                        new Promise<void>((resolve, reject) => {
                          const off = client.on("flow.done", (data) => {
                            if (data.flowId !== started.flowId) return;
                            off();
                            if (data.outcome === "ok") resolve();
                            else reject(new Error(data.code));
                          });
                        }),
                    )
                    .then(
                      () => {
                        setPassword("");
                        void client.secretClear("smtpPassword").catch(() => undefined);
                        setSent(true);
                        setNotice(msg("m02_done", from.trim()));
                      },
                      (failure: unknown) => {
                        setPassword("");
                        void client.secretClear("smtpPassword").catch(() => undefined);
                        const code = failure instanceof Error ? failure.message : "failed";
                        if (code === "smtp_auth_refused") setError(gmail ? msg("s09_err_auth_gmail") : msg("s09_err_auth"));
                        else if (code === "c18_policy") setError(msg("c18_policy"));
                        else setError(msg("s09_err_other"));
                      },
                    )
                    .finally(() => {
                      setBusy(false);
                    });
                }}
              >
                {stripAccessKey(msg("s09_next_test"))}
              </Button>
              <Button variant="ghost" onClick={() => { go("m01"); }}>
                {stripAccessKey(msg("btn_done"))}
              </Button>
            </div>
          </div>
        </CardBody>
      </Card>
    </MaintPage>
  );
}

interface DriveEntry {
  letter: string;
  freeBytes: number;
}

function allDrives(values: Record<string, unknown>): DriveEntry[] {
  const raw: unknown = values["drives"];
  const out: DriveEntry[] = [];
  if (!Array.isArray(raw)) return out;
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const drive = entry as Record<string, unknown>;
    if (typeof drive["letter"] !== "string" || typeof drive["free_bytes"] !== "number") continue;
    out.push({ letter: drive["letter"], freeBytes: drive["free_bytes"] });
  }
  out.sort((a, b) => b.freeBytes - a.freeBytes);
  return out;
}

function BackupScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { client } = useApp();
  const [drives, setDrives] = useState<DriveEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void client
      .queryDrives()
      .then((result) => {
        const list = allDrives(result.values ?? {});
        setDrives(list);
        if (list.length > 0 && list[0] !== undefined) setSelected(list[0].letter);
      })
      .catch(() => {
        setDrives([]);
      });
  }, [client]);
  return (
    <MaintPage title={msg("m01_backup")}>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            {drives === null ? (
              <Reading />
            ) : drives.length === 0 ? (
              <Banner tone="danger">{msg("s10_none")}</Banner>
            ) : (
              <div className="flex flex-col gap-2" role="radiogroup" aria-label={msg("m01_backup")}>
                {drives.map((drive) => (
                  <button
                    key={drive.letter}
                    type="button"
                    role="radio"
                    aria-checked={selected === drive.letter}
                    onClick={() => {
                      setSelected(drive.letter);
                    }}
                    className={`flex h-11 items-center gap-2 rounded-md border p-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring ${selected === drive.letter ? "border-primary bg-action-tint text-action-text" : "border-border hover:bg-muted"}`}
                  >
                    {drive.letter}
                  </button>
                ))}
              </div>
            )}
            {error !== null ? <Banner tone="danger">{error}</Banner> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                pending={busy}
                disabled={selected === null}
                onClick={() => {
                  if (selected === null) return;
                  setBusy(true);
                  setError(null);
                  void client
                    .flowStart("maint.backup", { drive: selected })
                    .then(
                      (started) =>
                        new Promise<void>((resolve, reject) => {
                          const off = client.on("flow.done", (data) => {
                            if (data.flowId !== started.flowId) return;
                            off();
                            if (data.outcome === "ok") resolve();
                            else reject(new Error(data.code));
                          });
                        }),
                    )
                    .then(
                      () => {
                        setBusy(false);
                        go("m03-key");
                      },
                      (failure: unknown) => {
                        setBusy(false);
                        setError(failure instanceof Error ? failure.message : "failed");
                      },
                    );
                }}
              >
                {stripAccessKey(msg("btn_continue"))}
              </Button>
              <Button variant="ghost" onClick={() => { go("m01"); }}>
                {stripAccessKey(msg("btn_go_back"))}
              </Button>
            </div>
          </div>
        </CardBody>
      </Card>
    </MaintPage>
  );
}

function NewKeyBody({ firstLine, onDone }: { firstLine: string; onDone: () => void }): ReactNode {
  const { client } = useApp();
  const [key, setKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let alive = true;
    void client
      .recoveryGet()
      .then((value) => {
        if (alive) setKey(value.key);
      })
      .catch(() => {
        if (alive) setLoadError(true);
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
    <div className="flex flex-col gap-4">
      <Banner tone="warning">{firstLine}</Banner>
      {loadError ? (
        <Banner tone="danger">{msg("s14_key_failed")}</Banner>
      ) : key === null ? (
        <p className="text-sm font-semibold">{msg("s14_making")}</p>
      ) : (
        <Well className="p-4 text-center font-mono text-base tracking-widest" aria-label="Recovery key">
          {key}
        </Well>
      )}
      <Checkbox label={msg("s14_check")} checked={checked} onChange={(e) => { setChecked(e.target.checked); }} />
      {!checked || key === null ? (
        <p id="newkey-reason" className="text-sm text-muted-foreground">
          {!checked ? msg("s14_check") : msg("s14_making")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={!checked || key === null}
          title={!checked || key === null ? (!checked ? msg("s14_check") : msg("s14_making")) : undefined}
          aria-describedby={!checked || key === null ? "newkey-reason" : undefined}
          onClick={() => {
            setKey(null);
            onDone();
          }}
        >
          {stripAccessKey(msg("btn_done"))}
        </Button>
      </div>
    </div>
  );
}

function formatBackupTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(parsed);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit" }).format(parsed);
  return `${date} at ${time}`;
}

export function MaintenanceScreens({ screen, go }: { screen: string; go: (s: string) => void }): ReactNode {
  const { client } = useApp();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [restoreTime, setRestoreTime] = useState<string | null>(null);

  switch (screen) {
    case "m02":
      return <EmailScreen go={go} />;
    case "m03":
      return <BackupScreen go={go} />;
    case "m03-key":
      return (
        <MaintPage title={msg("m01_backup")}>
          <Card>
            <CardBody>
              <NewKeyBody firstLine={msg("m03_first")} onDone={() => { go("m01"); }} />
            </CardBody>
          </Card>
        </MaintPage>
      );
    case "m04-confirm":
      return (
        <MaintPage title={msg("m01_key")}>
          <Dialog
            title={msg("m04_confirm_title")}
            onClose={() => { go("m01"); }}
            footer={
              <>
                <Button variant="ghost" onClick={() => { go("m01"); }}>
                  {stripAccessKey(msg("btn_go_back"))}
                </Button>
                <Button variant="primary" onClick={() => { go("m04-key"); }}>
                  {stripAccessKey(msg("m04_confirm_go"))}
                </Button>
              </>
            }
          >
            <p className="text-sm">{msg("m04_confirm_text")}</p>
          </Dialog>
        </MaintPage>
      );
    case "m04-key":
      return <NewMaintKeyScreen go={go} />;
    case "m01-repair":
      return <FlowActionScreen flow="maint.repair" titles={msg("repair_stages").split("|")} doneText={msg("m01_repaired")} go={go} />;
    case "m01-restore-confirm":
      return (
        <MaintPage title={msg("m01_restore")}>
          <Dialog
            title={msg("m01_restore_confirm_title")}
            onClose={() => { go("m01"); }}
            footer={
              <>
                <Button variant="ghost" onClick={() => { go("m01"); }}>
                  {stripAccessKey(msg("btn_go_back"))}
                </Button>
                <Button variant="primary" onClick={() => { go("m01-restore-running"); }}>
                  {stripAccessKey(msg("m01_restore_confirm_go"))}
                </Button>
              </>
            }
          >
            <p className="text-sm">{msg("m01_restore_confirm_text")}</p>
          </Dialog>
        </MaintPage>
      );
    case "m01-restore-running":
      return <RestoreRunningScreen go={go} onDone={(backupTime) => { setRestoreTime(backupTime); go("m01-restore-done"); }} />;
    case "m01-restore-done":
      return <RestoreDoneScreen time={restoreTime} go={go} />;
    case "m01-adminpw": {
      return (
        <MaintPage title={msg("m01_adminpw")}>
          <Card>
            <CardBody>
              <div className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{msg("m01_adminpw_hint")}</p>
                <Field label={msg("adminpw_new")} name="nwpw" showToggle value={pw} onChange={(e) => { setPw(e.target.value); }} />
                <Field label={msg("adminpw_again")} name="nwpw2" showToggle value={pw2} onChange={(e) => { setPw2(e.target.value); }} />
                {pwError !== null ? <Banner tone="danger">{pwError}</Banner> : null}
                {pw === "" || pw !== pw2 ? (
                  <p id="adminpw-reason" className="text-sm text-muted-foreground">
                    {pwError ?? msg("m01_adminpw_hint")}
                  </p>
                ) : null}
                <div>
                  <Button
                    variant="primary"
                    pending={pwBusy}
                    disabled={pw === "" || pw !== pw2}
                    title={pw === "" || pw !== pw2 ? (pwError ?? msg("m01_adminpw_hint")) : undefined}
                    aria-describedby={pw === "" || pw !== pw2 ? "adminpw-reason" : undefined}
                    onClick={() => {
                      if (passwordProblem(pw) !== "") {
                        setPwError(msg("m01_adminpw_invalid"));
                        return;
                      }
                      setPwBusy(true);
                      setPwError(null);
                      void client
                        .secretSet("adminPassword", pw)
                        .then(() => client.flowStart("maint.adminPassword", {}))
                        .then(
                          (started) =>
                            new Promise<void>((resolve, reject) => {
                              const off = client.on("flow.done", (data) => {
                                if (data.flowId !== started.flowId) return;
                                off();
                                if (data.outcome === "ok") resolve();
                                else reject(new Error(data.code));
                              });
                            }),
                        )
                        .then(
                          () => {
                            setPw("");
                            setPw2("");
                            void client.secretClear("adminPassword").catch(() => undefined);
                            setPwBusy(false);
                            go("m01");
                          },
                          (failure: unknown) => {
                            setPw("");
                            setPw2("");
                            void client.secretClear("adminPassword").catch(() => undefined);
                            setPwBusy(false);
                            setPwError(failure instanceof Error ? failure.message : "failed");
                          },
                        );
                    }}
                  >
                    {stripAccessKey(msg("adminpw_go"))}
                  </Button>
                </div>
                <Button variant="ghost" onClick={() => { go("m01"); }}>
                  {stripAccessKey(msg("btn_go_back"))}
                </Button>
              </div>
            </CardBody>
          </Card>
        </MaintPage>
      );
    }
    case "m01-stop-confirm":
      return (
        <MaintPage title={msg("m01_stop")}>
          <Dialog
            title={msg("m01_stop_confirm_title")}
            onClose={() => { go("m01"); }}
            footer={
              <>
                <Button variant="ghost" onClick={() => { go("m01"); }}>
                  {stripAccessKey(msg("btn_go_back"))}
                </Button>
                <StopButton go={go} />
              </>
            }
          >
            <p className="text-sm">{msg("m01_stop_confirm_text")}</p>
          </Dialog>
        </MaintPage>
      );
    case "m01-code":
      return <PhoneCodeScreen go={go} />;
    case "m01-not-installed":
      return (
        <MaintPage title={msg("m01_title")}>
          <Banner tone="warning">{msg("m01_not_installed")}</Banner>
          <Button
            variant="primary"
            onClick={() => {
              void client.close(0).catch(() => undefined);
            }}
          >
            {stripAccessKey(msg("btn_close"))}
          </Button>
        </MaintPage>
      );
    case "m01":
    default:
      return <MaintHome go={go} />;
  }
}

function NewMaintKeyScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const started = useRef(false);
  const run = useFlowRun("maint.newKey", flowId);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.flowStart("maint.newKey", {}).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
      },
      (error: unknown) => {
        setFailed(error instanceof Error ? error.message : "failed");
      },
    );
  }, [client]);
  if (failed !== null) {
    return (
      <MaintPage title={msg("m01_key")}>
        <Banner tone="danger">{failed}</Banner>
        <Button variant="primary" onClick={() => { go("m01"); }}>
          {stripAccessKey(msg("m01_restore_back"))}
        </Button>
      </MaintPage>
    );
  }
  if (run.done === null) {
    return (
      <MaintPage title={msg("m01_key")} busy>
        <Card>
          <CardBody>
            <p className="text-sm font-semibold">{msg("s14_making")}</p>
            <Reading />
          </CardBody>
        </Card>
      </MaintPage>
    );
  }
  return (
    <MaintPage title={msg("m01_key")}>
      <Card>
        <CardBody>
          <NewKeyBody firstLine={msg("m04_first")} onDone={() => { go("m01"); }} />
        </CardBody>
      </Card>
    </MaintPage>
  );
}

function FlowActionScreen({ flow, titles, doneText, go }: { flow: string; titles: string[]; doneText: string; go: (s: string) => void }): ReactNode {
  const { client, setNotice } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const started = useRef(false);
  const savedGo = useRef(go);
  useEffect(() => {
    savedGo.current = go;
  }, [go]);
  const run = useFlowRun(flow, flowId, (done) => {
    void client.setBusy(false).catch(() => undefined);
    if (done.outcome === "ok") {
      setNotice(doneText);
      savedGo.current("m01");
    } else {
      setFailed(done.code);
    }
  });
  const finished = run.done !== null;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.setBusy(true).catch(() => undefined);
    void client.flowStart(flow, {}).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
      },
      (error: unknown) => {
        setFailed(error instanceof Error ? error.message : "failed");
        void client.setBusy(false).catch(() => undefined);
      },
    );
  }, [client, flow]);
  return (
    <MaintPage title={msg("m01_repair")} busy={!finished && failed === null}>
      <Card>
        <CardBody>
          {failed !== null ? (
            <div className="flex flex-col gap-4">
              <Banner tone="danger">{msg("m01_repair_failed")}</Banner>
              <div>
                <Button variant="primary" onClick={() => { go("m01"); }}>
                  {stripAccessKey(msg("m01_restore_back"))}
                </Button>
              </div>
            </div>
          ) : (
            <StageFlowProgress flow={flow} flowId={flowId} titles={titles} />
          )}
        </CardBody>
      </Card>
    </MaintPage>
  );
}

function StopButton({ go }: { go: (s: string) => void }): ReactNode {
  const { client } = useApp();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <>
      {failed !== null ? <Banner tone="danger">{failed}</Banner> : null}
      <Button
        variant="primary"
        pending={busy}
        onClick={() => {
          setBusy(true);
          setFailed(null);
          void client
            .flowStart("maint.power", { job: "stop" })
            .then(
              (started) =>
                new Promise<void>((resolve, reject) => {
                  const off = client.on("flow.done", (data) => {
                    if (data.flowId !== started.flowId) return;
                    off();
                    if (data.outcome === "ok") resolve();
                    else reject(new Error(data.code));
                  });
                }),
            )
            .then(
              () => {
                setBusy(false);
                go("m01");
              },
              (failure: unknown) => {
                setBusy(false);
                setFailed(failure instanceof Error ? failure.message : "failed");
              },
            );
        }}
      >
        {stripAccessKey(msg("m01_stop_confirm_go"))}
      </Button>
    </>
  );
}

function RestoreRunningScreen({ go, onDone }: { go: (s: string) => void; onDone: (backupTime: string | null) => void }): ReactNode {
  const { client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const started = useRef(false);
  const savedOnDone = useRef(onDone);
  useEffect(() => {
    savedOnDone.current = onDone;
  }, [onDone]);
  const run = useFlowRun("maint.restore", flowId, (done) => {
    void client.setBusy(false).catch(() => undefined);
    if (done.outcome === "ok") {
      const values = done.values ?? {};
      savedOnDone.current(typeof values["backup_time"] === "string" ? values["backup_time"] : null);
    } else {
      setFailed(done.code);
    }
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.setBusy(true).catch(() => undefined);
    void client.flowStart("maint.restore", {}).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
      },
      (error: unknown) => {
        setFailed(error instanceof Error ? error.message : "failed");
        void client.setBusy(false).catch(() => undefined);
      },
    );
  }, [client]);
  const done = run.done;
  return (
    <MaintPage title={msg("m01_restore")} busy={done === null && failed === null}>
      <Card>
        <CardBody>
          {failed !== null ? (
            <div className="flex flex-col gap-4">
              <Banner tone="danger">{msg("m01_restore_failed")}</Banner>
              <div>
                <Button
                  variant="primary"
                  onClick={() => {
                    go("m01");
                  }}
                >
                  {stripAccessKey(msg("m01_restore_back"))}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <p id="restore-running-reason" className="text-sm font-semibold">{msg("m01_restore_running")}</p>
              <StageFlowProgress flow="maint.restore" flowId={flowId} titles={msg("restore_stages").split("|")} />
              <div>
                <Button
                  variant="primary"
                  title={msg("m01_restore_running")}
                  aria-describedby="restore-running-reason"
                  aria-disabled="true"
                  className="pointer-events-none opacity-50"
                  onClick={() => undefined}
                >
                  Restoring…
                </Button>
              </div>
            </div>
          )}
        </CardBody>
      </Card>
    </MaintPage>
  );
}

function RestoreDoneScreen({ time, go }: { time: string | null; go: (s: string) => void }): ReactNode {
  const { client } = useApp();
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    if (time !== null) return;
    return client.on("flow.done", (data) => {
      if (data.flow !== "maint.restore" || data.outcome !== "ok") return;
      const values = data.values ?? {};
      setLate(typeof values["backup_time"] === "string" ? values["backup_time"] : null);
    });
  }, [client, time]);
  const when = time ?? late;
  return (
    <MaintPage title={msg("m01_restore")}>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            <Banner tone="success">{msg("m01_restore_done")}</Banner>
            {when === null ? <Reading /> : <p className="text-sm">{msg("m01_restore_done_when", formatBackupTime(when))}</p>}
            <p className="text-sm">{msg("m01_restore_done_next")}</p>
            <div>
              <Button variant="primary" onClick={() => { go("m01"); }}>
                {stripAccessKey(msg("m01_restore_back"))}
              </Button>
            </div>
          </div>
        </CardBody>
      </Card>
    </MaintPage>
  );
}

function PhoneCodeScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { init, client } = useApp();
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void client
      .querySecurityCode()
      .then((result) => {
        const values = result.values ?? {};
        setCode(typeof values["security_code"] === "string" ? values["security_code"] : null);
      })
      .catch(() => {
        setFailed(true);
      });
  }, [client]);
  const host = (init.address ?? "").replace(/^https?:\/\//, "");
  const url = `http://${host === "" ? "…" : host}/trust`;
  return (
    <MaintPage title={msg("m01_code")}>
      <Card>
        <CardBody>
          <div className="flex flex-col items-start gap-4">
            <QrCode text={url} />
            {failed ? <Banner tone="danger">{msg("m01_reading_code")}</Banner> : code === null ? <Reading /> : <p className="text-sm [overflow-wrap:anywhere]">{msg("s15_security", code)}</p>}
            <Button variant="primary" onClick={() => { go("m01"); }}>
              {stripAccessKey(msg("btn_done"))}
            </Button>
          </div>
        </CardBody>
      </Card>
    </MaintPage>
  );
}
