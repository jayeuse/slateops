"use client";

import { useState } from "react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { useWorkspaceInteractionSuspended } from "../shared/runtime/workspace-identity";
import { ServerPage } from "./server-page";
import { ServerSecurityChanges } from "./server-security-changes";
import { ServerSecurityEvents } from "./server-security-events";
import { ServerSecurityRules } from "./server-security-rules";

type SecurityTab = "rules" | "events" | "changes";

export function ServerSecurity() {
  const [tab, setTab] = useState<SecurityTab>("rules");
  const suspended = useWorkspaceInteractionSuspended();

  return (
    <ServerPage title="Security" fill>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === "rules" || value === "events" || value === "changes")
            setTab(value);
        }}
        className="flex min-w-0 flex-1 flex-col gap-4 xl:min-h-0"
      >
        <TabsList aria-label="Security sections" className="max-w-full">
          <TabsTrigger value="rules">Rules</TabsTrigger>
          <TabsTrigger value="events">Security events</TabsTrigger>
          <TabsTrigger value="changes">Changes</TabsTrigger>
        </TabsList>
        <TabsContent value="rules" className="manage-scroll min-w-0">
          <ServerSecurityRules active={tab === "rules" && !suspended} />
        </TabsContent>
        <TabsContent
          value="events"
          className="flex min-w-0 flex-1 flex-col xl:min-h-0"
        >
          <ServerSecurityEvents active={tab === "events" && !suspended} />
        </TabsContent>
        <TabsContent
          value="changes"
          className="flex min-w-0 flex-1 flex-col xl:min-h-0"
        >
          <ServerSecurityChanges active={tab === "changes" && !suspended} />
        </TabsContent>
      </Tabs>
    </ServerPage>
  );
}
