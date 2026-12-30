"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { Skeleton } from "@/components/ui/skeleton";

import { ServerAccounts } from "./server-accounts";
import { ServerBackups } from "./server-backups";
import { ServerEmail } from "./server-email";
import { ServerErrors } from "./server-errors";
import { ServerJobs } from "./server-jobs";
import { ServerLicenses } from "./server-licenses";
import { ServerLive } from "./server-live";
import { ServerOrganizations } from "./server-organizations";
import { ServerRegistration } from "./server-registration";
import { ServerSecurity } from "./server-security";
import { ServerStatus } from "./server-status";
import { ServerUpdates } from "./server-updates";
import { parseServerView } from "./server-view";

export default function ServerConsole() {
  return (
    <Suspense
      fallback={
        <div role="status" className="flex min-w-0 flex-col gap-4">
          <span className="sr-only">Opening server view…</span>
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-48 w-full" />
        </div>
      }
    >
      <ServerConsoleContent />
    </Suspense>
  );
}

function ServerConsoleContent() {
  const searchParams = useSearchParams();
  const view = parseServerView(searchParams.get("view"));

  switch (view) {
    case "status":
      return <ServerStatus />;
    case "live":
      return <ServerLive />;
    case "errors":
      return <ServerErrors />;
    case "jobs":
      return <ServerJobs />;
    case "accounts":
      return <ServerAccounts />;
    case "registration":
      return <ServerRegistration />;
    case "organizations":
      return <ServerOrganizations />;
    case "licenses":
      return <ServerLicenses />;
    case "backups":
      return <ServerBackups />;
    case "security":
      return <ServerSecurity />;
    case "email":
      return <ServerEmail />;
    case "updates":
      return <ServerUpdates />;
  }
}
