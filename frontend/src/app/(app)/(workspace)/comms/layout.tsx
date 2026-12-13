import type { ReactNode } from "react";
import { CommsClientProvider } from "@/components/systems/comms/state/client-context";
import { CommsSkeleton } from "@/components/systems/comms/components/comms-layout";
import { EditionGate } from "@/components/systems/shared/components/edition-gate";

export default function CommsLayout({ children }: { children: ReactNode }) {
  // OpenComms is an Office feature (spec docs/specs/editions.md ED-11).
  return (
    <EditionGate
      feature="opencomms"
      className="h-full"
      pending={<CommsSkeleton />}
      pendingLabel="Loading OpenComms…"
    >
      <CommsClientProvider>{children}</CommsClientProvider>
    </EditionGate>
  );
}
