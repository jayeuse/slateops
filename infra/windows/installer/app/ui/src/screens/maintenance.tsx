import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "../components/banner";
import { Button } from "../components/button";
import { Card, CardBody, CardHeader, CardTitle, Well } from "../components/card";
import { Checkbox } from "../components/checkbox";
import { Dialog } from "../components/dialog";
import { Field } from "../components/field";
import { QrCode } from "../components/qr-code";
import { StatusBadge } from "../components/badge";
import { label as stripAccessKey, msg } from "../copy";
import { buildAdminPasswordInput, buildSetEmailInput, buildSmtpTestInput } from "../ipc/job-inputs";
import { ProgressView } from "../progress-view";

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

function trustUrl(seed: Record<string, unknown>): string {
  const direct = str(seed, "url", "");
  if (direct !== "") return direct;
  const host = str(seed, "address", "https://riverside-learning.local").replace(/^https?:\/\//, "");
  return `http://${host}/trust`;
}

function MaintPage({ title, children, onClose, busy = false }: { title: string; children: ReactNode; onClose?: () => void; busy?: boolean }): ReactNode {
  const { init, seed } = useApp();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-busy={busy ? "true" : undefined}>
      <main className="min-h-0 flex-1 overflow-y-auto p-5" aria-label={title}>
        <div className="mx-auto flex max-w-160 flex-col gap-4">
          <header className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h1>{title}</h1>
              <p className="text-sm text-muted-foreground">{msg("m01_subtitle", init.version, str(seed, "address", "https://riverside-learning.local"))}</p>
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

function MaintHome({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, client } = useApp();
  const status = str(seed, "status", "running");
  const [stopping, setStopping] = useState(false);
  const [saving, setSaving] = useState(false);
  const statusBadge =
    status === "running" ? (
      <StatusBadge variant="success">{msg("word_ready")}</StatusBadge>
    ) : status === "stopped" ? (
      <StatusBadge variant="secondary">{msg("m01_stopped")}</StatusBadge>
    ) : status === "support" ? (
      <StatusBadge variant="destructive">{msg("word_stop")}</StatusBadge>
    ) : (
      <StatusBadge variant="warning">{msg("word_fix")}</StatusBadge>
    );
  const statusLine =
    status === "running"
      ? msg("m01_running")
      : status === "stopped"
        ? msg("m01_stopped")
        : status === "support"
          ? msg("m01_needs_support")
          : status === "checking"
            ? msg("m01_checking")
            : msg("m01_not_ready");
  return (
    <MaintPage title={msg("m01_title")}>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              {statusBadge}
              <span className="text-sm font-semibold">{statusLine}</span>
            </div>
            <p className="text-sm text-muted-foreground">{str(seed, "address", "https://riverside-learning.local")}</p>
            {bool(seed, "emailSet", true) ? null : <Banner tone="warning">{msg("m01_email_not_set")}</Banner>}
            {str(seed, "repairFailed", "") !== "" ? <Banner tone="danger">{str(seed, "repairFailed", "")}</Banner> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  void client.openExternal(str(seed, "address", "https://riverside-learning.local"));
                }}
              >
                {stripAccessKey(msg("m01_open"))}
              </Button>
              <Button
                variant="secondary"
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
            </div>
            <p className="text-xs text-muted-foreground">{msg("m01_report_hint")}</p>
          </div>
        </CardBody>
      </Card>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ActionCard title={msg("m01_open")} hint={msg("m01_open_hint")} action="Open" onAction={() => { void client.openExternal(str(seed, "address", "https://riverside-learning.local")); }} />
        <ActionCard title={msg("m01_email")} hint={msg("m01_email_hint")} action="Set up" onAction={() => { go("m02"); }} />
        <ActionCard title={msg("m01_backup")} hint={msg("m01_backup_hint")} action="Change" onAction={() => { go("m03"); }} />
        <ActionCard title={msg("m01_key")} hint={msg("m01_key_hint")} action="New key" onAction={() => { go("m04-confirm"); }} />
        <ActionCard
          title={msg("m01_repair")}
          hint={msg("m01_repair_hint")}
          action="Repair"
          onAction={() => {
            go("m01-repair");
          }}
        />
        <ActionCard
          title={msg("m01_restore")}
          hint={msg("m01_restore_hint")}
          action="Restore"
          onAction={() => { go("m01-restore-confirm"); }}
        />
        <ActionCard
          title={msg("m01_adminpw")}
          hint={msg("m01_adminpw_hint")}
          action={stripAccessKey(msg("adminpw_go"))}
          onAction={() => { go("m01-adminpw"); }}
        />
        <ActionCard
          title={status === "stopped" ? msg("m01_start") : msg("m01_stop")}
          hint={status === "stopped" ? msg("m01_start_hint") : msg("m01_stop_hint")}
          action={status === "stopped" ? msg("m01_start") : stripAccessKey(msg("m01_stop_confirm_go"))}
          onAction={() => {
            if (status === "stopped") {
              setStopping(true);
              setTimeout(() => { setStopping(false); }, 200);
            } else {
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
            <span className="font-mono text-sm">{trustUrl(seed)}</span>
            <QrCode text={trustUrl(seed)} />
          </div>
        </CardBody>
      </Card>
      {stopping ? <Banner tone="info">{msg("m01_starting")}</Banner> : null}
      <p className="text-xs text-muted-foreground">{msg("m01_footer")}</p>
    </MaintPage>
  );
}

function EmailScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client } = useApp();
  const [provider, setProvider] = useState(str(seed, "provider", "gmail"));
  const [sent, setSent] = useState(bool(seed, "sent", false));
  const [busy, setBusy] = useState(false);
  const outlook = bool(seed, "outlook", false);
  const error = str(seed, "error", "");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState(str(seed, "from", "office@riverside-learning.example"));
  const [server, setServer] = useState(str(seed, "server", "mail.example.com"));
  const [portText, setPortText] = useState(str(seed, "port", "465"));
  const [user, setUser] = useState(str(seed, "user", "office"));
  const [smtpJob, setSmtpJob] = useState<string | null>(null);
  useEffect(() => {
    if (smtpJob === null) return;
    return client.on("exec.done", (data) => {
      if (data.jobId !== smtpJob || !data.ok) return;
      // The test email went out: save the account, then forget the password.
      // set-email takes only run_id (Maintenance.iss StartSetEmail): the
      // staged values come from the pipe, never from this call.
      void client
        .execStart("set-email", buildSetEmailInput({ runId: init.runId }), [], 2)
        .catch(() => undefined)
        .finally(() => {
          setPassword("");
          void client.secretClear("smtpPassword").catch(() => undefined);
          setSmtpJob(null);
          setSent(true);
        });
    });
  }, [client, smtpJob, init.runId]);
  if (outlook) {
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
            {error !== "" ? <Banner tone="danger">{error}</Banner> : null}
            {sent ? (
              <Banner tone="success">
                {str(seed, "sentTo", "") !== "" ? msg("m02_test_sent", str(seed, "sentTo", "")) : msg("m02_test_sent_admin")}
              </Banner>
            ) : (
              <p className="text-sm text-muted-foreground">{msg("m02_sending")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                pending={busy}
                onClick={() => {
                  setBusy(true);
                  // The old wizard's smtp-test request (Wizard.iss:5154-5156):
                  // every field in the input, the password only in secrets.
                  const gmail = provider === "gmail";
                  const smtpInput = buildSmtpTestInput({
                    runId: init.runId,
                    host: gmail ? "smtp.gmail.com" : server.trim(),
                    port: gmail ? 465 : Number.parseInt(portText.trim(), 10),
                    user: gmail ? from.trim() : user.trim() === "" ? from.trim() : user.trim(),
                    senderEmail: from.trim(),
                    senderName: from.trim(),
                  });
                  void client
                    .secretSet("smtpPassword", password)
                    .then(() => client.execStart("smtp-test", smtpInput, ["smtpPassword"], 2))
                    .then((started) => {
                      setSmtpJob(started.jobId);
                    })
                    .catch(() => undefined)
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

function BackupScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, client } = useApp();
  const list = ((seed["drives"] ?? []) as { letter: string; label: string; freeGb: number }[]).map((d) => d.letter);
  const [selected, setSelected] = useState(str(seed, "selected", "F:"));
  const [busy, setBusy] = useState(false);
  const keyFailed = str(seed, "keyFailedText", "");
  return (
    <MaintPage title={msg("m01_backup")}>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2" role="radiogroup" aria-label={msg("m01_backup")}>
              {list.map((letter) => (
                <button
                  key={letter}
                  type="button"
                  role="radio"
                  aria-checked={selected === letter}
                  onClick={() => {
                    setSelected(letter);
                  }}
                  className={`flex h-11 items-center gap-2 rounded-md border p-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring ${selected === letter ? "border-primary bg-action-tint text-action-text" : "border-border hover:bg-muted"}`}
                >
                  {letter}
                </button>
              ))}
            </div>
            {keyFailed !== "" ? <Banner tone="danger">{keyFailed}</Banner> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                pending={busy}
                onClick={() => {
                  setBusy(true);
                  void client
                    .execStart("set-backup-target", { drive: selected }, [], 5)
                    .catch(() => undefined)
                    .finally(() => {
                      setBusy(false);
                      go("m03-key");
                    });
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
  const [key, setKey] = useState("");
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    const detach = client.on("recovery.key", (data) => {
      setKey(typeof data.key === "string" ? data.key : "");
    });
    return detach;
  }, [client]);
  useEffect(() => {
    return () => {
      setKey("");
      void client.recoveryDiscard().catch(() => undefined);
    };
  }, [client]);
  return (
    <div className="flex flex-col gap-4">
      <Banner tone="warning">{firstLine}</Banner>
      <Well className="p-4 text-center font-mono text-base tracking-widest" aria-label="Recovery key">
        {key === "" ? "···· ···· ···· ···· ···· ····" : key}
      </Well>
      <Checkbox label={msg("s14_check")} checked={checked} onChange={(e) => { setChecked(e.target.checked); }} />
      {!checked || key === "" ? (
        <p id="newkey-reason" className="text-sm text-muted-foreground">
          {!checked ? msg("s14_check") : msg("s14_making")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={!checked || key === ""}
          title={!checked || key === "" ? (!checked ? msg("s14_check") : msg("s14_making")) : undefined}
          aria-describedby={!checked || key === "" ? "newkey-reason" : undefined}
          onClick={() => {
            setKey("");
            onDone();
          }}
        >
          {stripAccessKey(msg("btn_done"))}
        </Button>
      </div>
    </div>
  );
}

export function MaintenanceScreens({ screen, go }: { screen: string; go: (s: string) => void }): ReactNode {
  const { seed, init, client } = useApp();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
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
      return (
        <MaintPage title={msg("m01_key")}>
          <Card>
            <CardBody>
              <NewKeyBody firstLine={msg("m04_first")} onDone={() => { go("m01"); }} />
            </CardBody>
          </Card>
        </MaintPage>
      );
    case "m01-repair":
      return (
        <MaintPage title={msg("m01_repair")}>
          <Card>
            <CardHeader>
              <CardTitle>{msg("m01_repair")}</CardTitle>
            </CardHeader>
            <CardBody>
              <ProgressView
                snapshot={{
                  kind: "repair",
                  weights: str(seed, "weights", "5|10|10|10|5|60|10"),
                  stages: str(seed, "stages", msg("repair_stages")).split("|"),
                  stage: num(seed, "stage", 4),
                  stageSeconds: num(seed, "stageSeconds", 12),
                  elapsed: num(seed, "elapsed", 35),
                  keyDone: 0,
                  keyTotal: 0,
                  action: "Allowing Slate Operations through Windows Firewall on Private networks.",
                  slow: false,
                }}
              />
            </CardBody>
          </Card>
          <Button variant="primary" onClick={() => { go("m01"); }}>
            {stripAccessKey(msg("m01_restore_back"))}
          </Button>
        </MaintPage>
      );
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
      return (
        <MaintPage title={msg("m01_restore")} busy>
          <Card>
            <CardBody>
              <div className="flex flex-col gap-4">
                <p id="restore-running-reason" className="text-sm font-semibold">{msg("m01_restore_running")}</p>
                <ProgressView
                  snapshot={{
                    kind: "restore",
                    weights: "10|20|60|2|15|60|10",
                    stages: str(seed, "stages", msg("restore_stages")).split("|"),
                    stage: num(seed, "stage", 3),
                    stageSeconds: num(seed, "stageSeconds", 90),
                    elapsed: num(seed, "elapsed", 150),
                    keyDone: 0,
                    keyTotal: 0,
                    action: "Restoring the latest backup.",
                    slow: false,
                  }}
                />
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
            </CardBody>
          </Card>
        </MaintPage>
      );
    case "m01-restore-done":
      return (
        <MaintPage title={msg("m01_restore")}>
          <Card>
            <CardBody>
              <div className="flex flex-col gap-2">
                <Banner tone="success">{msg("m01_restore_done")}</Banner>
                <p className="text-sm">{msg("m01_restore_done_when", str(seed, "when", "11 December 2026 at 2:00"))}</p>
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
    case "m01-adminpw": {
      const err = str(seed, "error", "");
      const finished = bool(seed, "done", false);
      return (
        <MaintPage title={msg("m01_adminpw")}>
          <Card>
            <CardBody>
              <div className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{msg("m01_adminpw_hint")}</p>
                {finished ? (
                  <>
                    <Banner tone="success">{msg("m01_adminpw_done")}</Banner>
                    <div>
                      <Button variant="primary" onClick={() => { go("m01"); }}>
                        {stripAccessKey(msg("m01_restore_back"))}
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <Field label={msg("adminpw_new")} name="nwpw" showToggle value={pw} onChange={(e) => { setPw(e.target.value); }} />
                    <Field label={msg("adminpw_again")} name="nwpw2" showToggle value={pw2} onChange={(e) => { setPw2(e.target.value); }} />
                    {err !== "" ? <Banner tone="danger">{err}</Banner> : null}
                    {pw === "" || pw !== pw2 ? (
                      <p id="adminpw-reason" className="text-sm text-muted-foreground">
                        {err !== "" ? err : msg("m01_adminpw_hint")}
                      </p>
                    ) : null}
                    <div>
                      <Button
                        variant="primary"
                        pending={pwBusy}
                        disabled={pw === "" || pw !== pw2}
                        title={pw === "" || pw !== pw2 ? (err !== "" ? err : msg("m01_adminpw_hint")) : undefined}
                        aria-describedby={pw === "" || pw !== pw2 ? "adminpw-reason" : undefined}
                        onClick={() => {
                          setPwBusy(true);
                          void client
                            .secretSet("adminPassword", pw)
                            .then(() => client.execStart("admin-password", buildAdminPasswordInput({ runId: init.runId }), ["adminPassword"], 2))
                            .catch(() => undefined)
                            .finally(() => {
                              setPw("");
                              setPw2("");
                              void client.secretClear("adminPassword").catch(() => undefined);
                              setPwBusy(false);
                              go("m01");
                            });
                        }}
                      >
                        {stripAccessKey(msg("adminpw_go"))}
                      </Button>
                    </div>
                  </>
                )}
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
                <Button
                  variant="primary"
                  onClick={() => {
                    void client.execStart("stop", {}, [], 12).catch(() => undefined);
                    go("m01");
                  }}
                >
                  {stripAccessKey(msg("m01_stop_confirm_go"))}
                </Button>
              </>
            }
          >
            <p className="text-sm">{msg("m01_stop_confirm_text")}</p>
          </Dialog>
        </MaintPage>
      );
    case "m01-code":
      return (
        <MaintPage title={msg("m01_code")}>
          <Card>
            <CardBody>
              <div className="flex flex-col items-start gap-4">
                <QrCode text={str(seed, "url", "http://riverside-learning.local/trust")} />
                <p className="text-sm">{msg("s15_security", str(seed, "code", "482 913"))}</p>
                <Button variant="primary" onClick={() => { go("m01"); }}>
                  {stripAccessKey(msg("btn_done"))}
                </Button>
              </div>
            </CardBody>
          </Card>
        </MaintPage>
      );
    case "m01":
    default:
      return <MaintHome go={go} />;
  }
}
