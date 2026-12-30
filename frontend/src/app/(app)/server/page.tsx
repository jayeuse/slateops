import type { Metadata } from "next";
import ServerConsole from "@/components/systems/server/page";

export const metadata: Metadata = { title: "Server" };

export default function ServerPage() {
  return <ServerConsole />;
}
