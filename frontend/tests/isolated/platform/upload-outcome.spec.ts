import { expect, test } from "@playwright/test";

import { uploadOutcome } from "../../../src/components/systems/platform/helpers/upload-outcome";

// The Files screen releases a known reservation when the checked file is
// rejected, purged, deleting or archived. Purged and deleting also hide the
// Archive control. The http journey "Library files: a purged upload outcome
// releases the known reservation without an unsafe download" keeps one
// rendered example.

const outcomes = [
  {
    name: "rejected",
    state: "rejected",
    isDeleted: false,
    message: "This upload was rejected. Check the file and try again.",
    label: "Upload rejected.",
    canArchive: true,
  },
  {
    name: "purged",
    state: "purged",
    isDeleted: false,
    message: "This upload is no longer available. Choose the file again.",
    label: "File unavailable.",
    canArchive: false,
  },
  {
    name: "deleting",
    state: "deleting",
    isDeleted: false,
    message: "This upload is no longer available. Choose the file again.",
    label: "File unavailable.",
    canArchive: false,
  },
  {
    name: "archived",
    state: "awaiting_upload",
    isDeleted: true,
    message: "This upload is no longer available. Choose the file again.",
    label: "Upload pending.",
    canArchive: true,
  },
] as const;

for (const row of outcomes)
  test(`upload outcome ${row.name} maps to its release message, row label and Archive control`, () => {
    expect(
      uploadOutcome({ state: row.state, isDeleted: row.isDeleted }),
    ).toEqual({
      kind: "release",
      message: row.message,
      label: row.label,
      canArchive: row.canArchive,
    });
  });
