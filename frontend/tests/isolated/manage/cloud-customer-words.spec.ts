import { expect, test } from "@playwright/test";
import { createElement } from "react";

import { ApiError, type LifecycleErrorCode } from "../../../src/lib/api";
import { lifecycleErrorMessage } from "../../../src/lib/lifecycle";
import {
  referenceViewer,
  setReferenceViewer,
} from "../../../src/lib/reference-viewer";
import { previewBoardPurge } from "../../../src/components/systems/boards/adapters/board-management-api";
import { CloudSystemHealthView } from "../../../src/components/systems/manage/components/system-health";
import { pageGuideForNavigation } from "../../../src/components/help/page-guides";
import {
  editionBannerCopy,
  type EditionBannerCopy,
} from "../../../src/components/systems/shared/components/edition-banner";
import { editionPreviewCopy } from "../../../src/components/systems/shared/components/edition-preview";
import type { LicenseStatus } from "../../../src/components/systems/shared/adapters/license-api";
import {
  systemHeadline,
  type SystemPart,
} from "../../../src/components/systems/manage/domain/health-rules";
import type { SystemStatus } from "../../../src/components/systems/manage/adapters/system-status-api";
import { deskLicense, officeLicense } from "../../http/helpers/license";
import { installFetch } from "../helpers/fake-fetch";
import { staticMarkup } from "../sandbox/static-markup";

// Cloud customer words (docs/specs/cloud-permissions.md R16 to R18, PC-12
// and PC-16): one short health sentence, a cloud plan banner without a
// license file, a preview without a link, and neutral delete-forever advice.

type PartStatus = SystemPart["status"];

function parts(
  data: PartStatus,
  signingIn: PartStatus,
  files: PartStatus,
  email: PartStatus,
): SystemPart[] {
  return [
    { key: "data", status: data },
    { key: "signing_in", status: signingIn },
    { key: "files", status: files },
    { key: "email", status: email },
  ];
}

const WORKING = "working";
const NOT_WORKING = "not_working";
const NOT_SET_UP = "not_set_up";
const SET_UP = "set_up";
const SLOW = "slow";
const UNKNOWN = "unknown";

test("cloud customers read one health sentence and treat an unset-up email as working", () => {
  for (const [name, input, sentence, tone] of [
    [
      "all parts work",
      parts(WORKING, WORKING, WORKING, SET_UP),
      "Slate Operations works.",
      "working",
    ],
    [
      "email is not set up",
      parts(WORKING, WORKING, WORKING, NOT_SET_UP),
      "Slate Operations works.",
      "working",
    ],
    [
      "one part does not work",
      parts(WORKING, NOT_WORKING, WORKING, NOT_SET_UP),
      "Something does not work. We know about it.",
      "not_working",
    ],
    [
      "one part is slow",
      parts(SLOW, WORKING, WORKING, SET_UP),
      "Something does not work. We know about it.",
      "not_working",
    ],
    [
      "a non-email part is not set up",
      parts(WORKING, WORKING, NOT_SET_UP, SET_UP),
      "Something does not work. We know about it.",
      "not_working",
    ],
    [
      "a part has an unknown word",
      parts(WORKING, UNKNOWN, WORKING, SET_UP),
      "Something does not work. We know about it.",
      "not_working",
    ],
  ] as const)
    expect(systemHeadline(input, true), name).toEqual({ sentence, tone });
});

const cloudFree = (values: Record<string, unknown> = {}) =>
  deskLicense({
    edition_name: "Free",
    can_import: false,
    ...values,
  }) as LicenseStatus;
const cloudOffice = (values: Record<string, unknown> = {}) =>
  officeLicense({
    edition_name: "Office",
    can_import: false,
    customer: null,
    ...values,
  }) as LicenseStatus;

test("a cloud plan banner names the plan and the owner, never a license file", () => {
  const readOnly = cloudFree({ read_only: true, ends: null, phase: "none" });
  expect(editionBannerCopy(readOnly, { admin: true, cloud: true })).toEqual({
    tone: "destructive",
    text: "This organization uses more than its plan allows. Only administrators can change data until it uses less or its owner changes the plan.",
  });
  expect(editionBannerCopy(readOnly, { admin: false, cloud: true })).toEqual({
    tone: "destructive",
    text: "This organization is read-only for now. Your administrator can help.",
  });

  const warning = cloudOffice({
    phase: "warning",
    ends: "2026-12-31",
    warning_ends: "2027-02-13",
  });
  expect(editionBannerCopy(warning, { admin: true, cloud: true })).toEqual({
    tone: "destructive",
    text: "The plan ended on Dec 31, 2026. On Feb 13, 2027 this organization becomes Free.",
  });
  expect(editionBannerCopy(warning, { admin: false, cloud: true })?.text).toBe(
    "The plan ended on Dec 31, 2026. On Feb 13, 2027 this organization becomes Free.",
  );

  const grace = cloudOffice({
    phase: "grace",
    ends: "2026-12-31",
    grace_ends: "2027-01-14",
  });
  expect(editionBannerCopy(grace, { admin: true, cloud: true })).toEqual({
    tone: "default",
    text: "The plan ended on Dec 31, 2026. The owner can renew it until Jan 14, 2027.",
  });
  expect(editionBannerCopy(grace, { admin: false, cloud: true })).toBeNull();

  const near = cloudFree({
    phase: "none",
    read_only: false,
    limits: [
      { limit: "seats", allowed: 2, used: 2 },
      { limit: "records", allowed: 1000, used: 12 },
    ],
  });
  expect(editionBannerCopy(near, { admin: true, cloud: true })).toEqual({
    tone: "default",
    text: "People (administrators and members): 2 of 2 used on Free. The owner of this organization can change the plan.",
  });
  expect(editionBannerCopy(near, { admin: false, cloud: true })).toBeNull();
});

test("the on-premise banner keeps its license and installation words", () => {
  const ended = deskLicense({
    read_only: true,
    ends: "2026-12-31",
  }) as LicenseStatus;
  const admin = editionBannerCopy(ended, {
    admin: true,
    cloud: false,
  }) as EditionBannerCopy;
  expect(admin.text).toContain("import a new license file");
  expect(admin.text).not.toContain("plan");
  const warning = officeLicense({
    phase: "warning",
    ends: "2026-12-31",
    warning_ends: "2027-02-13",
  }) as LicenseStatus;
  expect(editionBannerCopy(warning, { admin: true, cloud: false })?.text).toBe(
    "The license ended on Dec 31, 2026. On Feb 13, 2027 this installation becomes Desk.",
  );
});

test("a cloud feature preview names the organization's plan and its owner, with no link", () => {
  for (const admin of [true, false])
    expect(
      editionPreviewCopy("opencomms", {
        editionName: "Free",
        canImport: true,
        admin,
        cloud: true,
        owner: false,
      }),
    ).toEqual({
      title: "OpenComms: available in Office",
      description:
        "Channels, direct messages and threads for your whole organization. This organization is on Free.",
      action: { kind: "note", text: "Ask the owner of this organization." },
    });
});

test("the owner of a cloud organization reaches their own plan from a feature preview", () => {
  expect(
    editionPreviewCopy("opencomms", {
      editionName: "Free",
      canImport: false,
      admin: true,
      cloud: true,
      owner: true,
    }).action,
  ).toEqual({ kind: "link", label: "See your plan", href: "/settings#plan" });
  expect(
    editionPreviewCopy("opencomms", {
      editionName: "Desk",
      canImport: true,
      admin: true,
      cloud: false,
      owner: true,
    }).action,
  ).toEqual({
    kind: "link",
    label: "See editions and prices",
    href: "/manage?view=updates",
  });
});

test("cloud customers read the neutral delete-forever refusal in lifecycle and Boards", async () => {
  setReferenceViewer("member", { cloud: false });
  try {
    setReferenceViewer("admin", { cloud: true });
    expect(referenceViewer()).toBe("cloud-admin");
    expect(
      lifecycleErrorMessage(
        new ApiError(
          403,
          "Private server detail",
          undefined,
          "purge_disabled" satisfies LifecycleErrorCode,
        ),
        "Unable to delete.",
      ),
    ).toBe("Delete forever is turned off.");

    const mock = installFetch(() =>
      Response.json(
        { detail: { code: "purge_disabled", message: "untrusted detail" } },
        { status: 403 },
      ),
    );
    try {
      await expect(
        previewBoardPurge("00000000-0000-4000-8000-000000000015"),
      ).rejects.toMatchObject({
        status: 403,
        code: "purge_disabled",
        message: "Delete forever is turned off.",
      });
    } finally {
      mock.restore();
    }
  } finally {
    setReferenceViewer("member", { cloud: false });
  }
});

const cloudStatus: SystemStatus = {
  parts: parts(WORKING, WORKING, WORKING, NOT_SET_UP),
  version: "1.4.0",
  checked_at: "2026-12-30T07:00:00Z",
  organization: {
    since: "2026-12-20T07:00:00Z",
    backups: {
      state: "late",
      last_success_at: "2026-12-29T06:00:00Z",
      last_result: "failed",
    },
    failed_jobs: 2,
    failed_sign_ins: 1,
    lockouts: 2,
    storage_used_bytes: 1_234_000_000,
  },
  installation: null,
};

function cloudHealthView(
  state: Parameters<typeof CloudSystemHealthView>[0]["state"],
  viewer: "member" | "cloud-admin",
  organization: Parameters<
    typeof CloudSystemHealthView
  >[0]["organization"] = null,
): string {
  return staticMarkup(CloudSystemHealthView, {
    state,
    busy: false,
    onCheckAgain: () => {},
    announcement: "",
    viewer,
    organization,
    linkTo: (href: string, label: string) =>
      createElement("a", { href }, label),
  }).replace(/ class="[^"]*"/g, "");
}

test("the cloud System health view has one line, Check again, admin details and support advice", () => {
  const admin = cloudHealthView(
    {
      kind: "result",
      status: cloudStatus,
      checkLine: "Checked at 7:00 AM",
      failure: null,
    },
    "cloud-admin",
    {
      failedJobs: "2 jobs failed in the last 7 days",
      storage: "Files use 1.2 GB",
    },
  );
  for (const expected of [
    ">Slate Operations works.</h2>",
    ">Checked at 7:00 AM<",
    "Check again</button>",
    ">Your organization</h2>",
    ">Failed jobs</dt>",
    ">2 jobs failed in the last 7 days<",
    ">Open Jobs</a>",
    ">File storage</dt>",
    ">Files use 1.2 GB<",
    ">Storage limit: not set yet<",
    "Send it to Slate Operations support.",
    "If it still does not load, tell Slate Operations support.",
  ])
    expect(admin, expected).toContain(expected);
  expect(admin).not.toMatch(
    /Parts of Slate Operations|Last 30 days|>Version<|>Installation<|Download support file|>Backups<|the person who runs your server|server PC|license file/i,
  );

  const member = cloudHealthView(
    {
      kind: "result",
      status: { ...cloudStatus, organization: null },
      checkLine: "Checked at 7:00 AM",
      failure: null,
    },
    "member",
  );
  expect(member).toContain(">Slate Operations works.</h2>");
  expect(member).not.toContain("Your organization");
  expect(member).not.toContain("Slate Operations support");
  expect(member).toContain("Send it to your administrator.");
  expect(member).toContain(
    "If it still does not load, tell your administrator.",
  );
});

test("a failed cloud status keeps the present failed state and error code", () => {
  const markup = cloudHealthView(
    {
      kind: "unavailable",
      failure: {
        message: "The status could not be loaded. Try Check again in a minute.",
        reference: "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c",
      },
    },
    "cloud-admin",
    "pending",
  );
  for (const expected of [
    ">The status cannot be checked now.</h2>",
    ">The status could not be loaded. Try Check again in a minute.<",
    "<code>2e1a0b2c</code>",
    "Check again</button>",
    ">Failed jobs</dt>",
    ">File storage</dt>",
    ">—<",
  ])
    expect(markup, expected).toContain(expected);
  expect(markup).not.toContain("Slate Operations works.");
  expect(markup).not.toMatch(
    /Parts of Slate Operations|Last 30 days|>Version<|>Installation<|Download support file/i,
  );
});

test("cloud help guides omit hidden sections and server words while on-premise keeps them", () => {
  const manage = pageGuideForNavigation("manage:organization", true);
  const manageWords = manage?.entries.join(" ") ?? "";
  expect(manageWords).toContain("Slate Operations works now");
  expect(manageWords).toContain("failed jobs and file storage");
  expect(manageWords).toContain("reference");
  expect(manageWords).not.toMatch(
    /Backup:|Email:|Updates & licensing:|Parts of Slate Operations|server|installation/i,
  );
  const comms = pageGuideForNavigation("comms", true)?.entries.join(" ") ?? "";
  expect(comms).toContain("OpenComms reads conversations");
  expect(comms).not.toMatch(/server/i);
  const onPrem = pageGuideForNavigation("manage:organization")?.entries.join(
    " ",
  );
  expect(onPrem).toContain("Backup:");
  expect(onPrem).toContain("Updates & licensing:");
  expect(onPrem).toContain("server PC");
});
