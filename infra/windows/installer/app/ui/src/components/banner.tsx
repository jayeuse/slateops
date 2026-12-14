import type { ReactNode } from "react";

export type BannerTone = "warning" | "danger" | "success" | "info";

const TONES: Record<BannerTone, string> = {
  warning: "bg-warn-tint text-foreground",
  danger: "bg-danger-tint text-foreground",
  success: "bg-flow-tint text-foreground",
  info: "bg-muted text-foreground",
};

/** Inline notice (R3 alert): tint fill, 8px radius, 16px padding. */
export function Banner({
  tone,
  title,
  children,
}: {
  tone: BannerTone;
  title?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`rounded-lg p-4 text-sm ${TONES[tone]}`}>
      {title !== undefined ? <p className="font-semibold">{title}</p> : null}
      <div className="whitespace-pre-line">{children}</div>
    </div>
  );
}
