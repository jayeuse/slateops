"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Alert } from "@/components/ui/alert";
import { Field, FieldLabel } from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelectOption } from "@/components/ui/native-select";
import { Choice, Toggle } from "../../shared/components/ui";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsClient } from "../state/client-context";
import { complete } from "../state/workspace-view";
import {
  messageFromCommsError,
  useCommsCommands,
  useCommsRead,
} from "../state/runtime";
import { ConfigurationFrame } from "./configuration-frame";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ToolAdvanced } from "./tool-advanced";
import { CommsExportJobsSkeleton } from "./comms-skeletons";
import { TextField } from "./message-shared";
import type { CommsToolsDialogProps } from "./tools-dialog";
import { useErrorText } from "@/lib/use-error-text";
import { saveFile } from "@/lib/save-file";

export function ExportTools({
  embedded,
  channelId,
  opener,
  onClose,
}: CommsToolsDialogProps) {
  const { client, managedDepartmentIds } = useCommsClient();
  const [password, setPassword] = useState("");
  useEffect(() => setPassword(""), [client]);
  const { bootstrap } = useCommsWorkspaceView();
  const { run, isPending } = useCommsCommands();
  const rooms = bootstrap?.conversations.map((row) => row.conversation) ?? [];
  const privateRoom = (id: string) =>
    rooms.some((room) => room.id === id && room.kind !== "channel");
  const [selected, setSelected] = useState<string[]>(
    channelId && !privateRoom(channelId) ? [channelId] : [],
  );
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [after, setAfter] = useState("");
  const [before, setBefore] = useState("");
  // The export download that waits for file capacity on the server.
  const [waitingExport, setWaitingExport] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  // Only an organization admin manages the workspace.
  const allowed = managedDepartmentIds === "all";
  const protectedSelection = selected.some(privateRoom);
  const resource = useCommsRead("exports", (client, signal) =>
    complete((offset) =>
      client.listExports({ limit: 100, offset }, { signal }),
    ),
  );
  async function start() {
    setError("");
    try {
      await run("export-start", (client, signal) =>
        client.startExport(
          {
            conversation_ids: selected,
            format,
            ...(after ? { after } : {}),
            ...(before ? { before } : {}),
            ...(protectedSelection ? { reason: reason.trim() } : {}),
          },
          {
            signal,
            ...(protectedSelection && confirmed ? { password } : {}),
          },
        ),
      );
      resource.reload();
    } catch (failure) {
      setError(
        messageFromCommsError(
          failure,
          "The export could not be started. Your choices are still here.",
        ),
        failure,
      );
    } finally {
      setPassword("");
    }
  }
  async function download(id: string) {
    setError("");
    try {
      const file = await run(`export-download:${id}`, (client, signal) =>
        client.downloadExport(id, {
          signal,
          on_waiting: (waiting) => {
            if (!signal.aborted) setWaitingExport(waiting ? id : null);
          },
        }),
      );
      saveFile(file.bytes, file.filename);
    } catch (failure) {
      setError(
        messageFromCommsError(
          failure,
          "The export is unavailable. Start a new export.",
        ),
        failure,
      );
    } finally {
      setWaitingExport(null);
    }
  }
  function choices(privateSources: boolean) {
    return rooms
      .filter((room) => privateRoom(room.id) === privateSources)
      .map((room) => (
        <Field
          key={room.id}
          className="min-h-11 flex-row items-center gap-3 xl:min-h-8"
        >
          <Checkbox
            id={`export-source-${room.id}`}
            checked={selected.includes(room.id)}
            disabled={!allowed || isPending()}
            onCheckedChange={(checked) => {
              setSelected((ids) =>
                checked
                  ? [...ids, room.id]
                  : ids.filter((id) => id !== room.id),
              );
              setConfirmed(false);
            }}
          />
          <FieldLabel
            htmlFor={`export-source-${room.id}`}
            className="flex min-h-11 flex-1 items-center font-normal xl:min-h-8"
          >
            {room.kind === "channel"
              ? `#${room.name}`
              : room.kind === "group"
                ? room.name
                : "Direct conversation"}
          </FieldLabel>
        </Field>
      ));
  }
  return (
    <ConfigurationFrame
      embedded={embedded}
      scroll={false}
      className="max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      title="Export messages"
      opener={opener}
      onClose={onClose}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain xl:overflow-hidden">
        {(error || resource.error || !allowed) && (
          <div className="flex shrink-0 flex-col gap-3 px-5 pt-4 sm:px-6">
            <Alert
              role="alert"
              variant="destructive"
              reference={
                error
                  ? errorFailure?.reference
                  : allowed
                    ? resource.reference
                    : null
              }
            >
              {error ||
                (allowed
                  ? "Exports could not be loaded."
                  : "Only organization administrators can export.")}
              {resource.error && (
                <Button variant="outline" onClick={resource.reload}>
                  Try again
                </Button>
              )}
            </Alert>
          </div>
        )}
        <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
          <section
            aria-label="Export options"
            data-slot="tool-pane"
            className="xl:border-border flex min-w-0 flex-col gap-4 p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
          >
            <p className="text-muted-foreground text-sm">
              Export the selected messages as CSV or XLSX. Private sources
              require a recorded reason and your current password. Oversized
              exports fail rather than returning a partial file.
            </p>
            <fieldset>
              <legend className="mb-2 text-sm font-semibold">Channels</legend>
              {choices(false)}
            </fieldset>
            <Choice
              label="Export format"
              value={format}
              onChange={(event) =>
                setFormat(event.target.value === "xlsx" ? "xlsx" : "csv")
              }
            >
              <NativeSelectOption value="csv">CSV</NativeSelectOption>
              <NativeSelectOption value="xlsx">XLSX</NativeSelectOption>
            </Choice>
            <TextField
              label="From date"
              type="date"
              className="max-w-[220px]"
              value={after}
              onChange={(event) => setAfter(event.target.value)}
            />
            <TextField
              label="Before date"
              type="date"
              className="max-w-[220px]"
              value={before}
              onChange={(event) => setBefore(event.target.value)}
            />
            {protectedSelection && (
              <p role="status" className="text-sm">
                Private sources selected. An administrator reason, confirmation
                and current password are required.
              </p>
            )}
            {/* TASK-0061 rules 4 and 6: the start request is its busy state;
                what is still missing is its reason. */}
            <div className="flex flex-wrap gap-2">
              <DisabledReason
                stable
                reason={
                  isPending("export-start")
                    ? null
                    : !allowed
                      ? "Only an organization administrator can export."
                      : isPending()
                        ? "Finish the current change first."
                        : !selected.length
                          ? "Choose at least one channel to export."
                          : protectedSelection && !reason.trim()
                            ? "Enter a reason for the private sources."
                            : protectedSelection && !confirmed
                              ? "Check the private sources confirmation first."
                              : protectedSelection && !password
                                ? "Enter your current password to export."
                                : null
                }
              >
                <Button
                  onClick={() => void start()}
                  pending={isPending("export-start")}
                  pendingLabel="Starting…"
                  disabled={
                    !allowed ||
                    isPending() ||
                    !selected.length ||
                    (protectedSelection &&
                      (!reason.trim() || !confirmed || !password))
                  }
                >
                  Start export
                </Button>
              </DisabledReason>
            </div>
            <ToolAdvanced
              tool="export"
              count={selected.filter(privateRoom).length}
            >
              <fieldset>
                <legend className="mb-2 text-sm font-semibold">
                  Private channels and direct messages
                </legend>
                {choices(true)}
              </fieldset>
              <TextField
                label="Recorded reason"
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setConfirmed(false);
                }}
              />
              <Toggle
                label="I confirm these private sources are needed for the recorded reason."
                checked={confirmed}
                onCheckedChange={setConfirmed}
                disabled={!allowed}
              />
              {protectedSelection && (
                <TextField
                  label="Current password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={isPending()}
                />
              )}
            </ToolAdvanced>
          </section>
          <section
            aria-label="Your export"
            data-slot="tool-pane"
            className="border-border flex min-w-0 flex-col gap-3 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
          >
            <h3 data-slot="section-title" className="text-sm font-semibold">
              Your export
            </h3>
            <LoadingRegion
              loading={
                resource.status === "loading" &&
                !resource.data &&
                !resource.error
              }
              label="Loading exports…"
              skeleton={<CommsExportJobsSkeleton seed={91} />}
            >
              {allowed &&
                !error &&
                !resource.error &&
                !resource.data?.length && (
                  <p className="text-muted-foreground text-sm">
                    The file shows here when it is ready.
                  </p>
                )}
              {resource.data?.map((job) => (
                <section
                  key={job.id}
                  aria-label="Export job"
                  className="border-border flex min-h-11 flex-wrap items-center gap-3 border-b py-2 xl:min-h-10"
                >
                  <p className="min-w-0 flex-1 text-sm">
                    Requested {job.request.format.toUpperCase()} · {job.status}
                  </p>
                  {job.status === "succeeded" && (
                    <Button
                      variant="outline"
                      disabled={isPending()}
                      onClick={() => void download(job.id)}
                    >
                      Download export
                    </Button>
                  )}
                  {waitingExport === job.id && (
                    <p role="status" className="text-muted-foreground text-sm">
                      Waiting for the server…
                    </p>
                  )}
                </section>
              ))}
            </LoadingRegion>
          </section>
        </div>
      </div>
    </ConfigurationFrame>
  );
}
