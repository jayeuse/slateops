"use client";

import type { Route } from "next";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { isCloud } from "@/lib/auth-api";
import {
  LICENSING_PAGE,
  PLAN_PAGE,
  useLicense,
  type EditionFeature,
} from "../adapters/license-api";

const FEATURE_WORDS: Record<EditionFeature, { name: string; does: string }> = {
  opencomms: {
    name: "OpenComms",
    does: "Channels, direct messages and threads for your whole organization.",
  },
  dashboards: {
    name: "Dashboards",
    does: "Charts of your records on one page that stays current.",
  },
  reports: {
    name: "Reports",
    does: "Record summaries that run on a schedule and arrive by notification.",
  },
  automations: {
    name: "Automations",
    does: "Workflows that change records when something happens or on a schedule.",
  },
  gantt: {
    name: "Gantt view",
    does: "Cards on a timeline by their start and due dates.",
  },
  audit_viewer: {
    name: "Audit viewer",
    does: "Search and export every change in the organization.",
  },
};

export type EditionPreviewCopy = {
  title: string;
  description: string;
  action:
    | { kind: "link"; label: string; href: Route }
    | { kind: "note"; text: string };
};

/** The preview's words for the feature, edition, viewer and deployment mode. */
export function editionPreviewCopy(
  feature: EditionFeature,
  {
    editionName,
    canImport,
    admin,
    cloud,
    owner,
  }: {
    editionName: string;
    canImport: boolean;
    admin: boolean;
    cloud: boolean;
    /** Cloud: the plan of this organization is the viewer's own. */
    owner: boolean;
  },
): EditionPreviewCopy {
  const words = FEATURE_WORDS[feature];
  return {
    title: `${words.name}: available in Office`,
    description: cloud
      ? `${words.does} This organization is on ${editionName}.`
      : `${words.does} Your installation runs the ${editionName} edition.`,
    action: cloud
      ? owner
        ? { kind: "link", label: "See your plan", href: PLAN_PAGE }
        : { kind: "note", text: "Ask the owner of this organization." }
      : canImport
        ? {
            kind: "link",
            label: "See editions and prices",
            href: LICENSING_PAGE,
          }
        : {
            kind: "note",
            text: admin
              ? "Ask the installation owner to upgrade to Office."
              : "Ask your administrator to upgrade to Office.",
          },
  };
}

/**
 * What a Desk installation shows in place of an Office feature (spec
 * editions.md ED-11): the feature, what it does, and the way to get it.
 */
export function EditionPreview({
  feature,
  className,
}: {
  feature: EditionFeature;
  className?: string;
}) {
  const license = useLicense();
  const identity = useQuery(authMeOptions());
  if (identity.data === undefined && !identity.isError) return null;
  const cloud = isCloud(identity.data);
  const copy = editionPreviewCopy(feature, {
    editionName: license?.edition_name ?? (cloud ? "Free" : "Desk"),
    canImport: license?.can_import ?? false,
    admin: license?.limits.some((item) => item.used !== null) ?? false,
    cloud,
    owner: identity.data?.organizationOwner ?? false,
  });
  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Lock aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle role="heading" aria-level={2}>
          {copy.title}
        </EmptyTitle>
        <EmptyDescription>{copy.description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {copy.action.kind === "link" ? (
          <Button asChild>
            <Link href={copy.action.href}>{copy.action.label}</Link>
          </Button>
        ) : (
          <p className="text-muted-foreground text-sm">{copy.action.text}</p>
        )}
      </EmptyContent>
    </Empty>
  );
}
