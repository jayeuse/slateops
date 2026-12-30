import { expect, test } from "@playwright/test";

import { ApiError } from "../../../src/lib/api";
import {
  defaultDirectoryFilters,
  directoryFilterChips,
  directoryFilterKeys,
  directoryFiltersFromParams,
  directoryParams,
  directoryRequest,
  draftFromUser,
  peopleErrorMessage,
  personPatch,
  visibleDirectoryColumns,
  type DirectoryFilters,
} from "../../../src/components/systems/access/helpers/people";
import {
  accountActionCopy,
  endSignInsCopy,
} from "../../../src/components/systems/access/helpers/person-actions";
import { attentionItems } from "../../../src/components/systems/access/helpers/overview-dashboard";
import { INVITATION_LINK_FALLBACK } from "../../../src/components/systems/access/helpers/invitation-message";
import {
  CLOUD_POLICY_LINE,
  advancedPolicySetCount,
  policySummaryParts,
} from "../../../src/components/systems/access/helpers/security-policy";
import {
  securitySettingsFormErrors,
  securitySettingsPatch,
  type AccessSecurityPolicy,
  type SecuritySettingsFormFields,
} from "../../../src/components/systems/access/adapters/security-api";
import { personSecurityFailure } from "../../../src/components/systems/access/helpers/person-security-outcome";
import type { AccessUser } from "../../../src/components/systems/access/state/api";
import { ids, user } from "./fixtures";

// The cloud organization sees and acts only on its own part of a person
// (docs/specs/cloud-permissions.md, R11 and R12). These tables own the pure
// rules: columns, filters, request parameters, and words. On premise every
// helper keeps its present answer.

const member: AccessUser = {
  ...(user as AccessUser),
  id: ids.admin,
  email: "ben@example.com",
  username: "ben",
  role: "member",
  display_name: "Ben Cruz",
  job_title: "Clerk",
  sponsor_user_id: null,
  expires_at: null,
};

const zero = {
  administrators: 2,
  adminsWithoutTwoStep: 0,
  adminsTwoStepUnknown: 0,
  pendingInvitations: 0,
  withoutGroup: 0,
  groupsWithoutAccess: 0,
  groupsWithoutMembers: 0,
  guestsEndingSoon: 0,
};

test("cloud hides the two-step and recorded-activity columns and balances the rest", () => {
  expect(
    visibleDirectoryColumns(true, true, true).map((column) => column.id),
  ).toEqual(["person", "role", "status", "groups", "departments"]);
  // The person and groups columns share the freed width; the small ones stay fixed.
  expect(
    visibleDirectoryColumns(true, true, true).map((column) => [
      column.id,
      column.width,
    ]),
  ).toEqual([
    ["person", undefined],
    ["role", "w-36"],
    ["status", "w-36"],
    ["groups", undefined],
    ["departments", "w-40"],
  ]);
  // On premise the two columns stay, in the same order.
  expect(
    visibleDirectoryColumns(false, true, true).map((column) => column.id),
  ).toEqual([
    "person",
    "role",
    "status",
    "groups",
    "departments",
    "mfa",
    "last-active",
  ]);
  expect(
    visibleDirectoryColumns(true, false, false).map((column) => column.id),
  ).toEqual(["person", "role", "status"]);
  expect(
    visibleDirectoryColumns(false, false, false).map((column) => column.id),
  ).toEqual(["person", "role", "status", "last-active"]);
});

test("cloud People filters drop two-step and activity, including from an address", () => {
  expect(directoryFilterKeys(true)).toEqual({
    pinned: ["status", "role", "group"],
    extra: ["department"],
  });
  expect(directoryFilterKeys(false)).toEqual({
    pinned: ["status", "role", "group"],
    extra: ["department", "mfa", "history"],
  });

  const address = new URLSearchParams(
    "view=people&mfa=without&history=inactive&inactive_days=45&role=member&status=active",
  );
  expect(directoryFiltersFromParams(address, true)).toEqual({
    ...defaultDirectoryFilters,
    role: "member",
    status: "active",
  });
  expect(directoryFiltersFromParams(address, false)).toMatchObject({
    role: "member",
    status: "active",
    mfa: "without",
    history: "inactive",
    inactiveDays: 45,
  });

  const hiddenFilters: DirectoryFilters = {
    ...defaultDirectoryFilters,
    mfa: "without",
    history: "inactive",
    inactiveDays: 45,
  };
  expect(directoryParams({ ...hiddenFilters, role: "member" }, true)).toEqual([
    ["role", "member"],
  ]);
  expect(directoryParams({ ...hiddenFilters, role: "member" }, false)).toEqual([
    ["role", "member"],
    ["mfa", "without"],
    ["history", "inactive"],
    ["inactive_days", "45"],
  ]);
  expect(directoryFilterChips(hiddenFilters, {}, true)).toEqual([]);
  expect(
    directoryFilterChips(hiddenFilters, {}, false).map((chip) => chip.key),
  ).toEqual(["mfa", "history"]);
});

test("cloud directory reads never ask for hidden filters or inactivity days", () => {
  const filters: DirectoryFilters = {
    ...defaultDirectoryFilters,
    query: "  ben ",
    role: "member",
    status: "active",
    groupId: "none",
    departmentId: ids.department,
    sort: "email",
    mfa: "without",
    history: "inactive",
    inactiveDays: 45,
  };
  const cloud = directoryRequest(filters, 50, 0, true);
  expect(cloud).toMatchObject({
    limit: 50,
    offset: 0,
    search: "ben",
    role: "member",
    status: "active",
    group_id: "none",
    department_id: ids.department,
    deleted: "exclude",
    sort_by: "email",
    sort_order: "asc",
  });
  expect(cloud.mfa).toBeUndefined();
  expect(cloud.history).toBeUndefined();
  expect(cloud.inactive_days).toBeUndefined();

  const onPremise = directoryRequest(filters, 50, 0, false);
  expect(onPremise.mfa).toBe("without");
  expect(onPremise.history).toBe("inactive");
  expect(onPremise.inactive_days).toBe(45);
});

test("cloud person saves send only membership fields, never account details", () => {
  const baseline = draftFromUser(member);
  const edited = {
    ...baseline,
    username: "ben_two",
    display_name: "Ben Two",
    job_title: "Lead",
    role: "admin" as const,
  };
  expect(personPatch(baseline, edited, true)).toEqual({ role: "admin" });
  expect(personPatch(baseline, edited, false)).toEqual({
    username: "ben_two",
    display_name: "Ben Two",
    job_title: "Lead",
    role: "admin",
  });

  const guestBaseline = draftFromUser(user as AccessUser);
  const guestEdited = {
    ...guestBaseline,
    display_name: "Ana Two",
    job_title: "Auditor Two",
    expires_on: "2026-12-31",
  };
  expect(Object.keys(personPatch(guestBaseline, guestEdited, true))).toEqual([
    "expires_at",
  ]);
  // Sponsors and the guest end date stay editable.
  expect(
    personPatch(
      guestBaseline,
      {
        ...guestBaseline,
        sponsor_user_id: "00000000-0000-4000-8000-000000000011",
      },
      true,
    ),
  ).toEqual({
    sponsor_user_id: "00000000-0000-4000-8000-000000000011",
  });
});

test("cloud people errors never send the customer to the server PC", () => {
  const error = new ApiError(
    503,
    "Email is not set up yet. Set it up in Slate Operations settings on the server PC.",
    {
      code: "email_not_configured",
      message:
        "Email is not set up yet. Set it up in Slate Operations settings on the server PC.",
    },
    "email_not_configured" as never,
  );
  expect(
    peopleErrorMessage(
      error,
      "The invitation could not be sent. Try again.",
      true,
    ),
  ).toBe("The invitation could not be sent. Try again.");
  expect(peopleErrorMessage(error, "fallback", false)).toContain("server PC");
});

const policy: AccessSecurityPolicy = {
  revision: 1,
  session_timeout_minutes: 60,
  session_absolute_lifetime_minutes: null,
  session_concurrent_limit: null,
  session_retention_days: 365,
  security_event_retention_days: 365,
  password_min_length: 12,
  password_require_mixed_case: true,
  password_require_number: false,
  mfa_require_admin: false,
  mfa_require_member: false,
  mfa_require_guest: false,
  mfa_grace_days: 0,
  login_failed_attempt_threshold: 5,
  login_window_minutes: 15,
  login_cooldown_minutes: 15,
  ip_allow_list: [],
};

const fields: SecuritySettingsFormFields = {
  minimumLength: "12",
  requireMixedCase: true,
  requireNumber: false,
  timeout: "60 minutes",
  absoluteLifetime: "Off",
  concurrentLimit: "Off",
  sessionRetention: "365",
  eventRetention: "365",
  requireMfaAdmin: false,
  requireMfaMember: false,
  requireMfaGuest: false,
  mfaGrace: "0",
  loginThreshold: "5",
  loginWindow: "15",
  loginCooldown: "15",
  ips: [],
  ipEntry: "",
};

test("cloud security rules show and save only the organization's own rules", () => {
  expect(CLOUD_POLICY_LINE).toBe(
    "Password and session rules are the same for everyone. You find them in Account settings.",
  );
  expect(policySummaryParts(fields, true)).toEqual(["Two-step optional"]);
  expect(policySummaryParts(fields, false)).toEqual([
    "12-character passwords",
    "Two-step optional",
    "60-minute timeout",
  ]);
  expect(
    advancedPolicySetCount(
      {
        ...fields,
        minimumLength: "16",
        sessionRetention: "90",
        ips: ["192.0.2.0/24"],
      },
      true,
    ),
  ).toBe(1);
  expect(
    advancedPolicySetCount(
      {
        ...fields,
        minimumLength: "16",
        sessionRetention: "90",
        ips: ["192.0.2.0/24"],
      },
      false,
    ),
  ).toBe(3);

  // Hidden fields are never validated or sent in the cloud.
  expect(
    securitySettingsFormErrors(
      {
        ...fields,
        minimumLength: "not-a-number",
        sessionRetention: "0",
        mfaGrace: "0",
      },
      true,
    ),
  ).toEqual({});
  expect(
    securitySettingsFormErrors({ ...fields, mfaGrace: "-1" }, true),
  ).toEqual({
    mfaGrace: "Days to set up two-step must be a whole number from 0 to 30.",
  });
  expect(
    securitySettingsPatch(
      policy,
      {
        minimumLength: "20",
        timeout: "8 hours",
        sessionRetention: "90",
        loginThreshold: "3",
        requireMfaMember: true,
        mfaGrace: "7",
        ips: ["192.0.2.0/24"],
      },
      true,
    ),
  ).toEqual({
    revision: 1,
    mfa_require_member: true,
    mfa_grace_days: 7,
    ip_allow_list: ["192.0.2.0/24"],
  });
  // On premise every edited key still travels.
  expect(
    securitySettingsPatch(
      policy,
      { minimumLength: "20", timeout: "8 hours", requireMfaMember: true },
      false,
    ),
  ).toEqual({
    revision: 1,
    password_min_length: 20,
    mfa_require_member: true,
    session_timeout_minutes: 480,
  });
});

test("cloud Needs attention leaves out the two-step counts and their All clear words", () => {
  const quiet = attentionItems(
    { ...zero, adminsWithoutTwoStep: 2, adminsTwoStepUnknown: 1 },
    {},
    [],
    true,
  );
  expect(quiet.items).toEqual([]);
  expect(quiet.clear).not.toContain("administrators without two-step");
  const cloud = attentionItems(
    {
      ...zero,
      administrators: 1,
      adminsWithoutTwoStep: 2,
      pendingInvitations: 1,
    },
    {},
    [],
    true,
  );
  expect(cloud.items.map((item) => item.id)).toEqual([
    "administrators",
    "pendingInvitations",
  ]);
  expect(cloud.clear).toEqual([
    "people in no group",
    "groups without access",
    "groups without members",
    "guest access ending soon",
    "departments without a manager",
  ]);
  expect(
    attentionItems(
      { ...zero, adminsWithoutTwoStep: 2 },
      {},
      [],
      false,
    ).items.map((item) => item.id),
  ).toEqual(["adminsWithoutTwoStep"]);
});

test("cloud membership actions say they concern this organization", () => {
  expect(accountActionCopy("delete", member, true)).toMatchObject({
    button: "Remove",
    title: "Remove from organization?",
    description: "They lose access to this organization. Their account stays.",
    confirm: "Remove",
    destructive: true,
  });
  expect(accountActionCopy("disable", member, true)).toMatchObject({
    button: "Pause",
    title: "Pause access?",
    description:
      "They cannot open this organization until you activate them again.",
    confirm: "Pause access",
    destructive: true,
  });
  expect(accountActionCopy("enable", member, true)).toMatchObject({
    button: "Activate",
    title: "Activate access?",
    description: "Ben Cruz can open this organization again.",
    confirm: "Activate access",
    destructive: false,
  });
  expect(accountActionCopy("restore", member, true)).toMatchObject({
    button: "Restore",
    title: "Restore access?",
    confirm: "Restore access",
  });
  // On premise the account wording stays.
  expect(accountActionCopy("delete", member, false)).toMatchObject({
    button: "Delete",
    title: "Delete account?",
    confirm: "Delete account",
  });
  expect(accountActionCopy("disable", member, false).button).toBe("Disable");
});

test("cloud ending sign-ins says they are signed out of this organization", () => {
  expect(
    endSignInsCopy({ cloud: true, self: false, name: "Ben Cruz" }),
  ).toEqual({
    button: "End sign-ins",
    title: "End sign-ins?",
    description: "They are signed out of this organization.",
    confirm: "End sign-ins",
  });
  expect(
    endSignInsCopy({ cloud: false, self: false, name: "Ben Cruz" }),
  ).toEqual({
    button: "Sign out everywhere",
    title: "Sign out everywhere?",
    description: "Every device of Ben Cruz will need to sign in again.",
    confirm: "Sign out everywhere",
  });
  expect(endSignInsCopy({ cloud: true, self: true, name: "Ben Cruz" })).toEqual(
    {
      button: "Sign out other sessions",
      title: "Sign out other sessions?",
      description:
        "Your other devices are signed out of this organization. This session stays signed in.",
      confirm: "Sign out other sessions",
    },
  );
  expect(
    endSignInsCopy({ cloud: false, self: true, name: "Ben Cruz" }).description,
  ).toBe(
    "Your other devices will need to sign in again. This session stays signed in.",
  );
});

test("the cloud invitation fallback line is exact", () => {
  expect(INVITATION_LINK_FALLBACK).toBe(
    "We could not send the email. Copy the link and send it yourself.",
  );
});

test("a cloud refusal to restore an account says who can, and names no other organization", () => {
  const refusal = new ApiError(
    409,
    "This person restores the account without an administrator.",
    {
      code: "security_target_unavailable",
      message: "This person restores the account without an administrator.",
    },
    "security_target_unavailable",
  );
  const words = personSecurityFailure(refusal);
  expect(words).toBe(
    "You cannot do this for this person. Only they can restore their account.",
  );
  expect(words).not.toContain("another organization");
});

test("a restore refusal for a person who left says to invite them again", () => {
  const refusal = new ApiError(
    409,
    "This person left the organization. Invite them again.",
    {
      code: "person_left",
      message: "This person left the organization. Invite them again.",
    },
    "person_left",
  );
  expect(
    peopleErrorMessage(refusal, "Could not restore this person.", true),
  ).toBe("This person left the organization. Invite them again.");
});
