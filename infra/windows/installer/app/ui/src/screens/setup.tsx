import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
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
import { label as stripAccessKey, msg } from "../copy";
import type { HelperAction } from "../ipc/client";
import type { ScenarioCheckItem, ScenarioDrive } from "../ipc/scenarios";
import { installKeyStage, stageList } from "../progress";
import { hasCopy } from "../copy";
import { buildInstallInput } from "../ipc/job-inputs";
import { startInstallJob } from "../ipc/install-start";
import { checkPrimary, checkShellBusy } from "./check-primary";
import { MilestoneProgress } from "../components/milestone-progress";
import { licenseFor } from "../license";
import { installStageMilestones, milestoneFor, stepCopyKey } from "../progress/milestones";
import { ProgressView } from "../progress-view";
import { Shell } from "../shell";
import {
  labelFromName,
  orgNameProblem,
  passwordProblem,
  userFromName,
  validEmail,
  validLabel,
} from "../validators";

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

function checks(seed: Record<string, unknown>): ScenarioCheckItem[] {
  const v = seed["items"];
  return Array.isArray(v) ? (v as ScenarioCheckItem[]) : [];
}

function drives(seed: Record<string, unknown>): ScenarioDrive[] {
  const v = seed["drives"];
  return Array.isArray(v) ? (v as ScenarioDrive[]) : [];
}

const RAIL = [msg("strip_name_1"), msg("strip_name_2"), msg("strip_name_3"), msg("strip_name_4")];

function railSteps(active: number, finishedThrough: number): { name: string; state: "done" | "active" | "upcoming" }[] {
  return RAIL.map((name, i) => ({
    name,
    state: i < finishedThrough || i < active ? "done" : i === active ? "active" : "upcoming",
  }));
}

function useCancel(): { open: boolean; setOpen: (v: boolean) => void; changed: boolean } {
  const { screen } = useApp();
  const changed = ["s12", "s13"].includes(screen);
  const [open, setOpen] = useState(false);
  return { open, setOpen, changed };
}

function CancelDialog({ changed, onClose }: { changed: boolean; onClose: () => void }): ReactNode {
  const { client } = useApp();
  return (
    <Dialog
      title={changed ? msg("remove_title") : "Stop setup?"}
      description={changed ? msg("remove_text") : msg("cancel_nothing")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {stripAccessKey(msg("btn_go_back"))}
          </Button>
          <Button
            variant={changed ? "secondary" : "primary"}
            onClick={() => {
              void client.close(1);
              onClose();
            }}
          >
            {changed ? stripAccessKey(msg("s13_remove")) : stripAccessKey(msg("btn_close"))}
          </Button>
        </>
      }
    >
      <p className="text-sm">{changed ? msg("cancel_remove_all") : msg("cancel_nothing")}</p>
    </Dialog>
  );
}

const FIX_ACTIONS: Record<string, { button: string; action: HelperAction }> = {
  c10: { button: msg("c10_btn"), action: "fix-network-private" },
  c17: { button: msg("c17_btn"), action: "fix-mdns" },
  c29: { button: msg("c29_btn"), action: "remove-kit" },
};

function CheckRow({ item }: { item: ScenarioCheckItem }): ReactNode {
  const { client } = useApp();
  const [fixing, setFixing] = useState(false);
  const fix = item.cls === "fix" ? FIX_ACTIONS[item.code] : undefined;
  const badge =
    item.cls === "pass" ? (
      <StatusBadge variant="success">{msg("word_ready")}</StatusBadge>
    ) : item.cls === "fix" ? (
      <StatusBadge variant="warning">{msg("word_fix")}</StatusBadge>
    ) : item.cls === "stop" ? (
      <StatusBadge variant="destructive">{msg("word_stop")}</StatusBadge>
    ) : item.cls === "advice" ? (
      <StatusBadge variant="secondary">{msg("word_advice")}</StatusBadge>
    ) : (
      <StatusBadge variant="outline">{item.name}</StatusBadge>
    );
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">{item.name}</span>
        {badge}
      </div>
      {item.message !== undefined ? <p className="text-sm text-muted-foreground">{item.message}</p> : null}
      {fix !== undefined ? (
        <div>
          <Button
            variant="secondary"
            size="sm"
            pending={fixing}
            onClick={() => {
              setFixing(true);
              void client
                .helperRun(fix.action)
                .catch(() => undefined)
                .finally(() => {
                  setFixing(false);
                });
            }}
          >
            {stripAccessKey(fix.button)}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function WelcomeScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init } = useApp();
  const unsafe = str(seed, "unsafeCode", "");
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
  const cancel = useCancel();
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
      {unsafeText !== "" ? <Banner tone="danger">{unsafeText}</Banner> : null}
    </Shell>
  );
}

function CheckScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client, setLastCheck } = useApp();
  const running = bool(seed, "running", false);
  const verdict = str(seed, "verdict", running ? "" : "ready");
  const items = checks(seed);
  const fixCount = num(seed, "fixCount", items.filter((i) => i.cls === "fix").length);
  const needsRestart = bool(seed, "needsRestart", false);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const cancel = useCancel();
  const issues = items.filter((i) => i.cls !== "pass");
  const passed = items.filter((i) => i.cls === "pass");

  useEffect(() => {
    setLastCheck(items.map((i) => ({ code: i.code, cls: i.cls })));
  }, [items, setLastCheck]);
  const verdictLine =
    verdict === "ready"
      ? msg("s02_ready")
      : fixCount === 1
        ? msg("s02_needs_one")
        : msg("s02_needs", String(fixCount));
  return (
    <Shell
      steps={railSteps(0, 0)}
      title={msg("s02_title")}
      subtitle={msg("s02_subtitle")}
      version={init.version}
      busy={checkShellBusy(running, busy)}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        ...checkPrimary({
          running,
          verdict,
          verdictLine,
          checkingLine: msg("s02_checking"),
          nextLabel: msg("btn_next"),
          checkAgainLabel: msg("btn_check_again"),
          busy,
        }),
        onClick: () => {
          if (verdict !== "ready") {
            setBusy(true);
            void client.helperRun("check").finally(() => {
              setBusy(false);
            });
            return;
          }
          go("s04");
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      {running ? (
        <Card>
          <CardBody>
            <p className="text-sm font-semibold">{msg("s02_checking")}</p>
            <ProgressView
              snapshot={{
                kind: "check",
                weights: "60",
                stages: stageList(msg("s02_stages")),
                stage: num(seed, "stage", 3),
                stageSeconds: 20,
                elapsed: num(seed, "elapsed", 41),
                keyDone: 12,
                keyTotal: 30,
                action: str(seed, "action", "Checking: Internet (12 of 30)."),
                slow: false,
              }}
            />
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardBody>
            <div className="flex flex-col gap-4">
              <p className="text-sm font-semibold">{verdictLine}</p>
              {needsRestart ? <Banner tone="info">{msg("s02_ready_restart")}</Banner> : null}
              {bool(seed, "welcomeBack", false) ? <Banner tone="info">{msg("s02_welcome_back")}</Banner> : null}
              {issues.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {issues.map((item) => (
                    <CheckRow key={item.code} item={item} />
                  ))}
                </ul>
              ) : null}
              {passed.length > 0 ? (
                showAll ? (
                  <ul className="flex flex-col gap-2">
                    {passed.map((item) => (
                      <CheckRow key={item.code} item={item} />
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
  const { seed, init, client } = useApp();
  const items = checks(seed);
  const [saving, setSaving] = useState(false);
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
          void client.helperRun("report-collect").finally(() => {
            setSaving(false);
          });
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
            <ul className="flex flex-col gap-2">
              {items.map((item) => (
                <CheckRow key={item.code} item={item} />
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">{msg("s03_wrong")}</p>
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function LicenseScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, lastCheck } = useApp();
  const [accepted, setAccepted] = useState(false);
  const cancel = useCancel();
  // S05 only when the last check result says C26 (VMP/WSL) is not ready;
  // the host's app.init.entry stays the resume source (resolveScreen).
  const c26 = lastCheck?.find((i) => i.code === "c26");
  const needsRestart = c26 !== undefined ? c26.cls !== "pass" : bool(seed, "needsRestart", true);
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
          <Well className="max-h-60 overflow-auto p-4 text-sm whitespace-pre-line">{licenseFor(seed)}</Well>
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
  const { seed, init, client } = useApp();
  const state = str(seed, "state", "restart");
  const [busy, setBusy] = useState(false);
  const [resumeFailed, setResumeFailed] = useState<string | null>(null);
  const cancel = useCancel();
  const resumeCode = str(seed, "resumeCode", "");
  const stepsText =
    resumeCode === "resume_other_user"
      ? msg("s05_steps_other_user", str(seed, "setupFile", "C:\\Setup.exe"))
      : resumeCode !== ""
        ? msg("s05_steps_unsafe", str(seed, "setupFile", "C:\\Setup.exe"))
        : msg("s05_steps");
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s05_title")}
      subtitle={state === "restart" ? msg("s05_done") : msg("s05_subtitle")}
      version={init.version}
      busy={state === "working"}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={
        state === "working"
          ? {
              label: "Preparing…",
              disabled: true,
              disabledReason: str(seed, "action", "Turning on Virtual Machine Platform."),
              onClick: () => undefined,
            }
          : {
              label: msg("s05_next"),
              pending: busy,
              onClick: () => {
                setBusy(true);
                setResumeFailed(null);
                // The PC restarts only after the resume entry is written: a
                // refused resume.register never restarts and never advances.
                void client.resumeRegister().then(
                  () =>
                    client.helperRun("restart").then(
                      () => {
                        setBusy(false);
                        go("s06");
                      },
                      (e: unknown) => {
                        setBusy(false);
                        setResumeFailed(
                          typeof (e as { code?: unknown } | null)?.code === "string"
                            ? (e as { code: string }).code
                            : "failed",
                        );
                      },
                    ),
                  (e: unknown) => {
                    setBusy(false);
                    setResumeFailed(
                      typeof (e as { code?: unknown } | null)?.code === "string"
                        ? (e as { code: string }).code
                        : "failed",
                    );
                  },
                );
              },
            }
      }
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      {state === "working" ? (
        <Card>
          <CardBody>
            <ProgressView
              snapshot={{
                kind: "prep",
                weights: "45|75|5|0|0",
                stages: stageList(msg("s05_stages")),
                stage: num(seed, "stage", 1),
                stageSeconds: 10,
                elapsed: 30,
                keyDone: 0,
                keyTotal: 0,
                action: str(seed, "action", "Turning on Virtual Machine Platform."),
                slow: false,
              }}
            />
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardBody>
            <div className="flex flex-col gap-4">
              <p className="whitespace-pre-line text-sm">{stepsText}</p>
              {resumeFailed !== null ? <Banner tone="danger">{resumeFailed}</Banner> : null}
              <details className="text-sm">
                <summary className="cursor-pointer font-semibold">{msg("btn_details")}</summary>
                <p className="mt-2 text-muted-foreground">{str(seed, "details", "")}</p>
              </details>
            </div>
          </CardBody>
        </Card>
      )}
    </Shell>
  );
}

function WelcomeBackScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init } = useApp();
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s06_title")}
      subtitle={msg("s06_continue")}
      version={init.version}
      primary={{
        label: msg("btn_continue"),
        onClick: () => {
          go("s07");
        },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-2">
            {bool(seed, "stoppedKey", false) ? <Banner tone="warning">{msg("s06_stopped_key")}</Banner> : null}
            <p className="text-sm">{bool(seed, "checking", false) ? msg("s06_checking") : msg("s06_still_ready")}</p>
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function DataScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client, setKeptInstall, pendingRoots, setPendingRoots } = useApp();
  const list = drives(seed);
  const [selected, setSelected] = useState(str(seed, "selected", list[0] !== undefined ? `${list[0].letter}\\SlateOps` : "E:\\SlateOps"));
  const [busy, setBusy] = useState(false);
  const error = str(seed, "error", "");
  const kept = (seed["kept"] ?? null) as null | { name: string; version: string; keptOn: string; newer?: boolean; older?: boolean; unreadable?: boolean; useKept?: boolean };
  const [useKept, setUseKept] = useState(kept?.useKept ?? true);
  const cancel = useCancel();
  const rows = list.map((d) => `${d.letter} (${d.label}) · ${String(d.freeGb)} GB free${d.letter === "E:" ? ` · ${msg("s07_most_space")}` : ""}`);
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
        disabled: error !== "" || busy,
        disabledReason: error !== "" ? error : undefined,
        pending: busy,
        onClick: () => {
          setBusy(true);
          setPendingRoots({ dataRoot: selected, backupDrive: pendingRoots?.backupDrive ?? "" });
          void client
            .helperRun("data-check", { path: selected })
            .catch(() => undefined)
            .finally(() => {
              setBusy(false);
              if (kept !== null && useKept) {
                setKeptInstall({ name: kept.name, version: kept.version, keptOn: kept.keptOn });
                go("s11");
              } else {
                setKeptInstall(null);
                go("s08");
              }
            });
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">{msg("s07_first")}</p>
            <RadioCard
              name="data-drive"
              options={list.map((d, i) => ({
                value: `${d.letter}\\SlateOps`,
                title: d.letter,
                description: rows[i] ?? "",
                checked: selected === `${d.letter}\\SlateOps`,
              }))}
              onChange={setSelected}
            />
            <Well className="p-3 text-sm">
              {msg("s07_folder", selected)}
            </Well>
            <p className="text-sm text-muted-foreground">{msg("s07_usb_note")}</p>
            {error !== "" ? <Banner tone="danger">{error}</Banner> : null}
            {str(seed, "useDefault", "") !== "" ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setSelected(str(seed, "useDefault", ""));
                }}
              >
                {msg("s07_use_default", str(seed, "useDefault", ""))}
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
              {kept.unreadable === true ? (
                <Banner tone="warning">{msg("s07_kept_unreadable")}</Banner>
              ) : (
                <p className="text-sm">{msg("s07_kept", kept.name, kept.version, kept.keptOn)}</p>
              )}
              {kept.newer === true ? <Banner tone="danger">{msg("s07_kept_newer", kept.version)}</Banner> : null}
              {kept.older === true ? <Banner tone="danger">{msg("s07_kept_older", kept.version)}</Banner> : null}
              {kept.unreadable !== true && kept.newer !== true && kept.older !== true ? (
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
  const { seed, init, client, setPendingPassword, setPendingOrg } = useApp();
  const [orgName, setOrgName] = useState(str(seed, "orgName", ""));
  const [yourName, setYourName] = useState(str(seed, "yourName", ""));
  const [email, setEmail] = useState(str(seed, "email", ""));
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [shortOpen, setShortOpen] = useState(bool(seed, "shortNameOpen", false));
  const [typedSlug, setTypedSlug] = useState<string | null>(null);
  const [checkingName, setCheckingName] = useState(false);
  const [nameInUse, setNameInUse] = useState(false);
  const [busy, setBusy] = useState(false);
  const showSeedErrors = bool(seed, "showErrors", false);
  const cancel = useCancel();
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const timer = checkTimer.current;
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  const shownSlug = typedSlug ?? labelFromName(orgName);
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
        .helperRun("name-check", { label: value })
        .then((r) => {
          const code: unknown = r["code"];
          setNameInUse(code === "in_use");
        })
        .catch(() => undefined)
        .finally(() => {
          setCheckingName(false);
        });
    }, 300);
  };

  const orgErr = showSeedErrors || orgName !== "" ? orgNameProblem(orgName) : "";
  const orgErrText = orgErr === "" ? "" : orgErr === "s08_err_name" ? msg("s08_err_name") : msg("s08_err_name_long");
  const yourErr = showSeedErrors && yourName === "" ? msg("s08_err_your_name") : "";
  const mailErr = showSeedErrors || email !== "" ? emailError(email) : "";
  const pwProblem = password === "" ? "" : passwordProblem(password);
  const pwErr =
    showSeedErrors && password === ""
      ? msg("s08_err_password")
      : pwProblem === ""
        ? ""
        : pwProblem === "s08_err_password_long"
          ? msg("s08_err_password_long")
          : pwProblem === "s08_err_password_chars"
            ? msg("s08_err_password_chars")
            : msg("s08_err_password");
  const confirmErr = (showSeedErrors || confirm !== "") && confirm !== password ? msg("s08_err_confirm") : "";
  const slugRuleErr = shortOpen && shownSlug !== "" && !validLabel(shownSlug) ? msg("s08_err_label") : "";

  const canNext =
    orgNameProblem(orgName) === "" &&
    yourName !== "" &&
    validEmail(email) &&
    passwordProblem(password) === "" &&
    confirm === password &&
    (!shortOpen || (!nameInUse && !checkingName && validLabel(shownSlug)));

  // Disabled reason names the first thing to fix (D6: always visible).
  // It reuses the pure validators, not the display errors (pristine fields
  // show no error yet, but the reason must still name them).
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

  // The admin name preview (AC-W5): derived, never typed twice.
  const adminPreview = userFromName(yourName, email);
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
          // The password lives only here until the Install click (PROTOCOL 4).
          setPendingPassword(password);
          setPendingOrg({ orgName, yourName, email });
          setPassword("");
          setConfirm("");
          setTimeout(() => {
            setBusy(false);
            go("s10");
          }, 50);
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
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
              error={yourErr}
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
            <p className="text-sm text-muted-foreground">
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
            {shortOpen ? (
              <div className="flex flex-col gap-4 rounded-lg border border-border p-4">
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
                <p className="text-sm text-muted-foreground">Sign-in name: {adminPreview}</p>
              </div>
            ) : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function BackupScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client, pendingRoots, setPendingRoots } = useApp();
  const list = drives(seed);
  const dataDrive = str(seed, "dataDrive", "D:");
  const [selected, setSelected] = useState(str(seed, "selected", "E:"));
  const [confirmed, setConfirmed] = useState(bool(seed, "confirmed", false));
  const [busy, setBusy] = useState(false);
  const error = str(seed, "error", "");
  const confirmNeeded = bool(seed, "confirmNeeded", selected === dataDrive);
  const cancel = useCancel();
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
        disabled: error !== "" || (confirmNeeded && !confirmed),
        disabledReason: error !== "" ? error : confirmNeeded && !confirmed ? msg("s10_confirm", dataDrive) : undefined,
        onClick: () => {
          setBusy(true);
          setPendingRoots({
            dataRoot: pendingRoots?.dataRoot ?? str(seed, "dataDrive", "D:\\SlateOps"),
            backupDrive: selected,
          });
          void client
            .helperRun("drive-check", { drive: selected })
            .catch(() => undefined)
            .finally(() => {
              setBusy(false);
              go("s11");
            });
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">{msg("s10_first")}</p>
            <RadioCard
              name="backup-drive"
              options={list.map((d) => ({
                value: d.letter,
                title: d.letter === dataDrive ? `${d.letter} (data)` : d.letter,
                description:
                  d.letter === dataDrive
                    ? msg("s10_data_drive", d.letter)
                    : `${d.label} · ${String(d.freeGb)} GB free`,
                checked: selected === d.letter,
              }))}
              onChange={setSelected}
            />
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
            {error !== "" ? <Banner tone="danger">{error}</Banner> : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function ReadyScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client, pendingPassword, setPendingPassword, pendingOrg, pendingRoots, keptInstall, installError, setInstallError } = useApp();
  const [busy, setBusy] = useState(false);
  const [startFailed, setStartFailed] = useState<string | null>(null);
  const cancel = useCancel();
  // Mock direct entry carries the kept card in the seed; the live flow sets
  // app state on the S07 Next click.
  const seedKept = seed["kept"];
  const kept =
    keptInstall ??
    (typeof seedKept === "object" && seedKept !== null
      ? (seedKept as { name: string; version: string; keptOn: string })
      : null);
  // The install input is the old wizard's request (Wizard.iss:5581-5586) from
  // the answers held since S07/S08/S10; the password travels only in secrets.
  const org = pendingOrg?.orgName ?? str(seed, "org", "Riverside Learning");
  const email = pendingOrg?.email ?? str(seed, "email", "maria@example.com");
  const yourName = pendingOrg?.yourName ?? "";
  const dataRoot = pendingRoots?.dataRoot ?? str(seed, "data", "E:\\SlateOps");
  const backupSeed = str(seed, "backups", "F:\\SlateOps-backups");
  const backupDrive = pendingRoots?.backupDrive ?? backupSeed.slice(0, 2);
  const slug = labelFromName(org);
  const publicHost = `${slug}.local`;
  const backupTarget = `${backupDrive}\\SlateOps-backups`;
  const driveLetter = dataRoot.slice(0, 2);
  const freeGb = drives(seed).find((d) => d.letter === driveLetter)?.freeGb ?? 100;
  const dataVhdMaxGb = Math.min(1024, Math.max(25, Math.floor(freeGb * 0.9)));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const installInput =
    kept !== null
      ? { run_id: init.runId, version: init.version }
      : buildInstallInput({
          runId: init.runId,
          version: init.version,
          businessName: org,
          slug,
          adminEmail: email,
          adminUsername: userFromName(yourName, email),
          publicHost,
          backupTarget,
          dataVhdMaxGb,
          timeZone,
        });
  const installSecrets: Array<"adminPassword"> = kept !== null || pendingPassword === null ? [] : ["adminPassword"];
  const fullRows: [string, string, string][] = [    [msg("s11_org", org), "s08", "Your organization"],
    [msg("s11_admin", email), "s08", "Your organization"],
    [msg("s11_data", dataRoot), "s07", "Where to keep your data"],
    [msg("s11_backups", backupTarget), "s10", "Where to keep backups"],
    [msg("s11_address", `https://${publicHost}`), "s08", "Your organization"],
  ];
  // Kept reinstall (S08/S10 skipped): only what kept-read returned.
  const keptRows: [string, string, string][] = [
    [msg("s11_address", str(seed, "address", "https://riverside-learning.local")), "s07", "Where to keep your data"],
    [msg("s11_data", str(seed, "data", "E:\\SlateOps")), "s07", "Where to keep your data"],
    [msg("s11_backups", str(seed, "backups", "F:\\SlateOps-backups")), "s10", "Where to keep backups"],
  ];
  const rows = kept === null ? fullRows : keptRows;
  return (
    <Shell
      steps={railSteps(1, 1)}
      title={msg("s11_title")}
      subtitle={msg("s11_subtitle")}
      version={init.version}
      back={{ label: msg("btn_go_back"), onClick: () => { go("s10"); } }}
      onCancel={() => {
        cancel.setOpen(true);
      }}
      primary={{
        label: msg("s11_next"),
        pending: busy,
        onClick: () => {
          setBusy(true);
          setStartFailed(null);
          setInstallError(null);
          // A refusal rejects: the screen shows the code and stays (never s12).
          void startInstallJob(client, installInput, installSecrets, kept === null ? pendingPassword : null).then(
            () => {
              // The password leaves memory here, right after the start.
              setPendingPassword(null);
              if (pendingPassword !== null) {
                void client.secretClear("adminPassword").catch(() => undefined);
              }
              setBusy(false);
              go("s12");
            },
            (e: unknown) => {
              const code =
                typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : "failed";
              setPendingPassword(null);
              if (pendingPassword !== null) {
                void client.secretClear("adminPassword").catch(() => undefined);
              }
              setBusy(false);
              // Never navigate forward on failure: stay and show the code.
              setStartFailed(code);
              setInstallError(code);
            },
          );
        },
      }}
    >
      {cancel.open ? <CancelDialog changed={false} onClose={() => { cancel.setOpen(false); }} /> : null}
      {startFailed !== null || installError !== null ? <Banner tone="danger">{startFailed ?? installError ?? "failed"}</Banner> : null}
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
          {kept !== null ? (
            <Banner tone="info">
              {msg("s07_kept", kept.name, kept.version, kept.keptOn)}
            </Banner>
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
            {kept === null ? (
              <li className="rounded-lg bg-muted px-3 py-2 text-sm shadow-well">{msg("s11_edition")}</li>
            ) : null}
          </ul>
          </div>
        </CardBody>
      </Card>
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

const INSTALL_STAGES = [
  "s12_stage_data",
  "bg_stage_service",
  "bg_stage_wslconfig",
  "bg_stage_import_distro",
  "bg_stage_start_boot",
  "bg_stage_receive",
  "bg_stage_prepare",
  "bg_stage_prefetch",
  "s12_stage1",
  "s12_stage2",
  "s12_stage3",
  "s12_stage4",
  "s12_stage5",
  "s12_stage6",
  "s12_stage7",
  "s12_stage8",
];

function InstallScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client, keptInstall, setInstallError } = useApp();
  const stages = seed["stages"] === undefined ? INSTALL_STAGES.map((k) => msg(k)) : stageList(str(seed, "stages", ""));
  const cancel = useCancel();
  const keptBg = keptInstall !== null || bool(seed, "keptBg", false);
  useEffect(() => {
    // A successful install writes the uninstall key and shortcuts
    // (A-HOST-5) before showing the recovery key.
    const detach = client.on("exec.done", (data) => {
      if (!data.ok) {
        go("s13");
        return;
      }
      void client.registrationApply("install").then(
        () => {
          setInstallError(null);
          go("s14");
        },
        (e: unknown) => {
          setInstallError(
            typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : "failed",
          );
          go("s13");
        },
      );
    });
    return detach;
  }, [client, go, setInstallError]);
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
          <MilestoneProgress
            jobId={str(seed, "jobId", "") === "" ? undefined : str(seed, "jobId", "")}
            stageMilestones={installStageMilestones(keptBg)}
            onProgress={(job, key) => {
              const copyKey = stepCopyKey(job, key);
              return {
                stage: 8 + installKeyStage(key),
                milestone: milestoneFor(job, key),
                line: hasCopy(copyKey) ? msg(copyKey) : `${job} ${key}`,
              };
            }}
            snapshot={{
              kind: str(seed, "kind", "install"),
              weights: str(seed, "weights", "120|30|10|60|60|60|540|30|330|60|15|10|120|30|15|180|120"),
              stages,
              stage: num(seed, "stage", 9),
              stageSeconds: num(seed, "stageSeconds", 40),
              elapsed: num(seed, "elapsed", 640),
              keyDone: num(seed, "keyDone", 8),
              keyTotal: num(seed, "keyTotal", 13),
              action: str(seed, "action", "Setting up the database."),
              slow: bool(seed, "slow", false),
            }}
          />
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

function StoppedScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client, installError } = useApp();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const code = installError ?? str(seed, "code", "provisioning_failed");
  return (
    <Shell
      steps={railSteps(2, 2)}
      title={msg("s13_title")}
      version={init.version}
      primary={{
        label: msg("btn_try_again"),
        pending: busy,
        onClick: () => {
          setBusy(true);
          setTimeout(() => {
            setBusy(false);
            go("s12");
          }, 100);
        },
      }}
    >
      <Banner tone="danger">{msg("s13_could_not", str(seed, "text", msg("s12_not_ready")))}</Banner>
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="whitespace-pre-line text-sm">{msg("s13_what")}</p>
            <Disclosure title={msg("s13_details")}>
              {str(seed, "detail", `Code: ${code}`)}
              {"\n"}
              {msg("m05_detail_code", code)}
            </Disclosure>
            <div className="flex flex-wrap gap-2">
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
              <Button
                variant="ghost"
                onClick={() => {
                  void client.close(1);
                }}
              >
                {stripAccessKey(msg("s13_remove"))}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{msg("s13_remove_what")}</p>
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}

function KeyScreen({ go }: { go: (s: string) => void }): ReactNode {
  const { seed, init, client } = useApp();
  const [key, setKey] = useState("");
  const [checked, setChecked] = useState(bool(seed, "checked", false));
  const [saving, setSaving] = useState(false);
  const [savedTo, setSavedTo] = useState(str(seed, "savedTo", ""));
  const [printed, setPrinted] = useState(false);
  const making = bool(seed, "making", key === "" && savedTo === "");
  const busyMaking = making && key === "";
  const usb = (seed["usb"] ?? []) as { letter: string; label: string }[];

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
              disabled: !checked || key === "",
              disabledReason: !checked ? "Confirm that you saved the key." : key === "" ? msg("s14_making") : undefined,
              onClick: () => {
                setKey("");
                go("s15");
              },
            }
      }
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <p className="text-sm">{msg("s14_text")}</p>
            {making && key === "" ? (
              <p className="text-sm font-semibold">{msg("s14_making")}</p>
            ) : (
              <Well className="p-4 text-center font-mono text-base tracking-widest" aria-label="Recovery key">
                {key === "" ? "···· ···· ···· ···· ···· ····" : key}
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
              {usb.length === 0 ? (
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
  const { seed, init, client } = useApp();
  const address = str(seed, "address", "riverside-learning.local");
  const email = str(seed, "email", "maria@example.com");
  return (
    <Shell
      steps={railSteps(3, 4)}
      title={msg("s15_title")}
      version={init.version}
      primary={{
        label: msg("s15_finish"),
        onClick: () => {
          void client.close(0);
        },
      }}
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            <StatusBadge variant="success">{msg("word_ready")}</StatusBadge>
            <p className="text-sm">{msg("s15_step1", address, email)}</p>
            <p className="text-sm">{msg("s15_step2")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  void client.openExternal(`https://${address}`);
                }}
              >
                {stripAccessKey(msg("s15_open"))}
              </Button>
            </div>
            <p className="text-sm">{msg("s15_step3")}</p>
            <div className="flex flex-col items-start gap-2">
              <QrCode text={`http://${address}/trust`} />
              <p className="text-sm">{msg("s15_security", str(seed, "code", "482 913"))}</p>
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
