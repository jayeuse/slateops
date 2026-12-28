import type { LibraryFile } from "../adapters/library-files-api";

type UploadOutcomeFields = { label: string; canArchive: boolean };

export type UploadOutcome =
  | ({ kind: "release"; message: string } & UploadOutcomeFields)
  | ({ kind: "ready" } & UploadOutcomeFields)
  | ({
      kind: "pending";
      checkedState: "awaiting_upload" | "uploading";
      message: string;
    } & UploadOutcomeFields);

/** Maps a checked library file to its upload outcome and unfinished-row controls. */
export function uploadOutcome(file: {
  state: LibraryFile["state"];
  isDeleted: boolean;
}): UploadOutcome {
  const unavailable = ["purged", "deleting"].includes(file.state);
  const label =
    file.state === "rejected"
      ? "Upload rejected."
      : unavailable
        ? "File unavailable."
        : "Upload pending.";
  const canArchive = !unavailable;
  if (file.isDeleted || file.state === "rejected" || unavailable)
    return {
      kind: "release",
      message:
        file.state === "rejected"
          ? "This upload was rejected. Check the file and try again."
          : "This upload is no longer available. Choose the file again.",
      label,
      canArchive,
    };
  if (file.state === "ready") return { kind: "ready", label, canArchive };
  return {
    kind: "pending",
    checkedState:
      file.state === "awaiting_upload" ? "awaiting_upload" : "uploading",
    message:
      file.state === "awaiting_upload"
        ? "The upload did not finish."
        : "The upload outcome is not confirmed. Check status before trying again.",
    label,
    canArchive,
  };
}
