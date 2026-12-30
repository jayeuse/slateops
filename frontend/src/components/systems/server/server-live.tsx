"use client";

import { useState } from "react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LiveUsage } from "@/components/systems/manage/components/live-usage";

import { serverLiveUsageSource } from "./adapters/server-queries";
import { ServerPage } from "./server-page";

/** Server admin Live view: reuses LiveUsage with /api/server/usage and /server?view=jobs links. */
export function ServerLive() {
  const [liveView, setLiveView] = useState<"graphs" | "logs">("graphs");
  return (
    <ServerPage
      title="Live"
      actions={
        <ToggleGroup
          aria-label="Live view"
          variant="segmented"
          multiple={false}
          value={[liveView]}
          className="w-fit flex-nowrap"
          onValueChange={(selection) => {
            const next = selection[0];
            if (next === "graphs" || next === "logs") setLiveView(next);
          }}
        >
          <ToggleGroupItem value="graphs" className="flex-none">
            Graphs
          </ToggleGroupItem>
          <ToggleGroupItem value="logs" className="flex-none">
            Logs &amp; details
          </ToggleGroupItem>
        </ToggleGroup>
      }
    >
      <LiveUsage view={liveView} source={serverLiveUsageSource} />
    </ServerPage>
  );
}
