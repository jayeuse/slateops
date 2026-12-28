import { expect, test } from "@playwright/test";

import { exportFailureMessage } from "../../../src/components/systems/openview/components/export-dialog";
import { ApiError } from "../../../src/lib/api";

const reference = "a3f9c2d4e5b60718293a4b5c6d7e8f90";
const failed = "The export could not be downloaded. Try again.";

// The server's own words stay private: each failure reads fixed text, and only an
// unexpected failure or one that support can trace carries the reference.
for (const failure of [
  {
    status: 403,
    code: "mfa_required",
    message: "Session access needs to be checked before continuing.",
  },
  {
    status: 403,
    code: "forbidden",
    message: "You no longer have permission to export this data.",
  },
  {
    status: 404,
    code: "not_found",
    message:
      "This data source or view is no longer available. Choose another view.",
    reference,
  },
  {
    status: 422,
    code: "export_limit_exceeded",
    message:
      "Export exceeds 10,000 rows or 8 MB. Narrow your query and try again.",
    reference,
  },
  {
    status: 422,
    code: "export_no_columns",
    message: "Choose at least one column or include Record ID.",
  },
  { status: 503, code: "private_failure", message: failed, reference },
]) {
  test(`an export that fails with ${failure.status} ${failure.code} reads its safe words`, () => {
    const error = new ApiError(
      failure.status,
      "PRIVATE_EXPORT_SENTINEL",
      undefined,
      failure.code as ApiError["code"],
      undefined,
      reference,
    );
    expect(exportFailureMessage(error)).toEqual({
      message: failure.message,
      reference: failure.reference,
    });
  });
}

test("an export that fails without an answer reads the general words", () => {
  expect(
    exportFailureMessage(new TypeError("PRIVATE_EXPORT_SENTINEL")),
  ).toEqual({ message: failed, reference: undefined });
});
