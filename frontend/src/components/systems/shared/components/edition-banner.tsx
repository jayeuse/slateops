"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { Alert } from "@/components/ui/alert";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { isCloud } from "@/lib/auth-api";
import {
  LICENSING_PAGE,
  PLAN_PAGE,
  useLicense,
  type LicenseStatus,
} from "../adapters/license-api";
import { nearestLimit } from "../../manage/domain/license-rules";

function day(value: string | null): string {
  if (!value) return "";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

export type EditionBannerCopy = {
  text: string;
  tone: "default" | "destructive";
};

/** The banner words for the present license, role and deployment mode (ED-12). */
export function editionBannerCopy(
  license: LicenseStatus,
  { admin, cloud }: { admin: boolean; cloud: boolean },
): EditionBannerCopy | null {
  let text: string | null = null;
  let tone: "default" | "destructive" = "default";
  if (cloud) {
    if (license.read_only) {
      tone = "destructive";
      text = admin
        ? "This organization uses more than its plan allows. Only administrators can change data until it uses less or its owner changes the plan."
        : "This organization is read-only for now. Your administrator can help.";
    } else if (license.phase === "warning") {
      tone = "destructive";
      text = `The plan ended on ${day(license.ends)}. On ${day(license.warning_ends)} this organization becomes Free.`;
    } else if (license.phase === "grace" && admin) {
      text = `The plan ended on ${day(license.ends)}. The owner can renew it until ${day(license.grace_ends)}.`;
    } else if (admin) {
      const near = nearestLimit(license);
      if (near)
        text = `${near.label}: ${near.used} of ${near.allowed} used on ${license.edition_name}. The owner of this organization can change the plan.`;
    }
  } else if (license.read_only) {
    tone = "destructive";
    text = admin
      ? `The license ended on ${day(license.ends)}. Only administrators can change data until you import a new license file or reduce use to the Desk limits.`
      : `Slate Operations is read-only. The license ended on ${day(license.ends)}; your administrator can renew it.`;
  } else if (license.phase === "warning") {
    tone = "destructive";
    text = `The license ended on ${day(license.ends)}. On ${day(license.warning_ends)} this installation becomes Desk.`;
  } else if (license.phase === "grace" && admin) {
    text = `The license ended on ${day(license.ends)}. Renew it by ${day(license.grace_ends)}.`;
  } else if (admin) {
    const near = nearestLimit(license);
    if (near)
      text = `${near.label}: ${near.used} of ${near.allowed} used on ${license.edition_name}.${license.can_import ? "" : " The installation owner can upgrade."}`;
  }
  if (!text) return null;
  return { text, tone };
}

/**
 * The edition banner (spec editions.md ED-12). Everyone sees the warning and
 * the read-only state; administrators also see the grace period and a limit
 * at 80% or more. On premise it links to Updates & licensing; the cloud names
 * the plan and waits for the Plan page in a later slice.
 */
export function EditionBanner() {
  const license = useLicense();
  const pathname = usePathname();
  const identity = useQuery(authMeOptions());
  if (!license || (identity.data === undefined && !identity.isError))
    return null;
  const cloud = isCloud(identity.data);
  // Usage counts reach administrators only.
  const admin = license.limits.some((item) => item.used !== null);
  const onLicensingPage = pathname === "/manage";
  const copy = editionBannerCopy(license, { admin, cloud });
  if (!copy) return null;
  return (
    <Alert
      role={copy.tone === "destructive" ? "alert" : "status"}
      variant={copy.tone}
      className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
    >
      <p className="min-w-0">{copy.text}</p>
      {cloud && identity.data?.organizationOwner && pathname !== "/settings" ? (
        <Link
          href={PLAN_PAGE}
          className="text-action-text inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          See your plan
        </Link>
      ) : null}
      {!cloud && license.can_import && !onLicensingPage ? (
        <Link
          href={LICENSING_PAGE}
          className="text-action-text inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          Upgrade or renew
        </Link>
      ) : null}
    </Alert>
  );
}
