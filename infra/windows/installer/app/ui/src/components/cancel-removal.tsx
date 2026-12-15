import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "./banner";
import { Button } from "./button";
import { label as stripAccessKey, msg } from "../copy";
import { useFlowRun } from "../ipc/use-flow";
import { Reading } from "./reading";

/** The 5 removal phases from flow.removal events. onDone fires on flow.done. */
export function RemovalPhases({
  flowId,
  onDone,
}: {
  flowId: string | null;
  onDone?: (ok: boolean, code: string) => void;
}): ReactNode {
  const savedOnDone = useRef(onDone);
  useEffect(() => {
    savedOnDone.current = onDone;
  }, [onDone]);
  const run = useFlowRun("setup.removal", flowId, (data) => {
    savedOnDone.current?.(data.outcome === "ok", data.code);
  });
  const titles = msg("remove_stages").split("|");
  const lastRemoval = run.removals.length > 0 ? run.removals[run.removals.length - 1] : null;
  const position = lastRemoval === null || lastRemoval === undefined ? 0 : lastRemoval.n;
  const finished = run.done !== null;
  const succeeded = run.done?.outcome === "ok";
  if (position === 0 && run.steps.length === 0 && !finished) return <Reading />;
  return (
    <ol className="flex flex-col gap-1" aria-label="Removal">
      {titles.map((name, index) => {
        const number = index + 1;
        const state =
          number < position || (finished && succeeded)
            ? "done"
            : number === position
              ? finished
                ? "stopped"
                : "now"
              : "next";
        return (
          <li key={name} className="flex items-center gap-2 text-sm">
            <span aria-hidden className="flex size-4 items-center justify-center text-xs font-semibold">
              {state === "done" ? (
                <span className="text-flow-text">✓</span>
              ) : state === "stopped" ? (
                <span className="text-danger-text">✕</span>
              ) : state === "now" ? (
                "●"
              ) : (
                "○"
              )}
            </span>
            <span className={state === "now" ? "font-semibold" : state === "next" ? "text-muted-foreground" : ""}>
              {state === "done"
                ? msg("s12_done_word")
                : state === "stopped"
                  ? msg("remove_stopped_word")
                  : state === "now"
                    ? msg("s12_now_word")
                    : msg("wait_next_word")}
              : {name}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Cancel after a PC change: starts flow setup.removal {after:"close"}, shows
 * its 5 phases, and blocks close until flow.removal ends (INTEGRATION-SPEC
 * 5.3/5.8, AC-W3). The window is held busy while the removal runs.
 */
export function CancelRemovalDialog({ onClose }: { onClose: () => void }): ReactNode {
  const { client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.setBusy(true).catch(() => undefined);
    void client.flowStart("setup.removal", { after: "close" }).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
      },
      (error: unknown) => {
        setFailed(typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed");
        void client.setBusy(false).catch(() => undefined);
      },
    );
  }, [client]);

  return (
    <div className="flex flex-col gap-4" role="dialog" aria-label={msg("remove_title")}>
      <p className="text-sm font-semibold">{msg("remove_title")}</p>
      <p className="text-sm text-muted-foreground">{msg("cancel_remove_all")}</p>
      {failed !== null ? (
        <>
          <Banner tone="danger">{failed}</Banner>
          <div>
            <Button
              variant="secondary"
              onClick={() => {
                onClose();
              }}
            >
              {stripAccessKey(msg("btn_go_back"))}
            </Button>
          </div>
        </>
      ) : (
        <RemovalPhases
          flowId={flowId}
          onDone={() => {
            void client.setBusy(false).catch(() => undefined);
            void client.close(1).catch(() => undefined);
          }}
        />
      )}
    </div>
  );
}
