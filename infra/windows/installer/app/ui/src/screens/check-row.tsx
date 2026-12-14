import { useState, type ReactNode } from "react";
import { useApp, type CheckRowData } from "../app-context";
import { Button } from "../components/button";
import { Dialog } from "../components/dialog";
import { label as stripAccessKey, msg } from "../copy";
import { StatusBadge } from "../components/badge";
import { fixFor, fixLabel, rowMessage, rowName } from "./check-rows";

function badgeFor(row: CheckRowData): ReactNode {
  if (row.class === "pass") return <StatusBadge variant="success">{msg("word_ready")}</StatusBadge>;
  if (row.class === "fix") return <StatusBadge variant="warning">{msg("word_fix")}</StatusBadge>;
  if (row.class === "stop") return <StatusBadge variant="destructive">{msg("word_stop")}</StatusBadge>;
  if (row.class === "auto") return <StatusBadge variant="secondary">{msg("word_advice")}</StatusBadge>;
  return <StatusBadge variant="outline">{rowName(row)}</StatusBadge>;
}

/** One check row with its fix button (INTEGRATION-SPEC 5.1). onFixed re-runs the check. */
export function CheckRow({ row, onFixed }: { row: CheckRowData; onFixed: () => void }): ReactNode {
  const { client } = useApp();
  const [fixing, setFixing] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const fix = fixFor(row);
  const message = rowMessage(row);
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">{rowName(row)}</span>
        {badgeFor(row)}
      </div>
      {message !== null ? <p className="text-sm text-muted-foreground">{message}</p> : null}
      {fix !== null ? (
        <div>
          <Button
            variant="secondary"
            size="sm"
            pending={fixing}
            onClick={() => {
              if (fix.kind === "settings") {
                void client.openSettings(fix.page).catch(() => undefined);
                return;
              }
              if (fix.kind === "restart") {
                setConfirmRestart(true);
                return;
              }
              setFixing(true);
              void client
                .flowStart("setup.fix", { item: row.id.toUpperCase(), action: fix.action })
                .catch(() => undefined)
                .finally(() => {
                  setFixing(false);
                  onFixed();
                });
            }}
          >
            {stripAccessKey(fixLabel(row, fix))}
          </Button>
        </div>
      ) : null}
      {confirmRestart ? (
        <Dialog
          title={msg("c04_how_title")}
          onClose={() => {
            setConfirmRestart(false);
          }}
          footer={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setConfirmRestart(false);
                }}
              >
                {stripAccessKey(msg("btn_go_back"))}
              </Button>
              <Button
                variant="primary"
                pending={fixing}
                onClick={() => {
                  setFixing(true);
                  void client
                    .flowStart("setup.restart", { kind: "check", firmware: true })
                    .catch(() => undefined)
                    .finally(() => {
                      setFixing(false);
                      setConfirmRestart(false);
                      onFixed();
                    });
                }}
              >
                {stripAccessKey(msg("c04_btn_firmware"))}
              </Button>
            </>
          }
        >
          <p className="text-sm">{msg("c04_restart_confirm")}</p>
        </Dialog>
      ) : null}
    </li>
  );
}
