import type { AccountPlan } from "@/components/systems/platform/adapters/plan-api";

/** What follows the name of the level; null for Free without a license. */
export function planStateWords(
  plan: Pick<
    AccountPlan,
    "phase" | "starts" | "ends" | "grace_ends" | "warning_ends"
  >,
  day: (value: string) => string,
): string | null {
  const { starts, ends, grace_ends: grace, warning_ends: warning } = plan;
  switch (plan.phase) {
    case "none":
      return starts ? `your license starts ${day(starts)}` : null;
    case "active":
      return ends ? `until ${day(ends)}` : null;
    case "grace":
      return ends && grace
        ? `ended ${day(ends)}, renew by ${day(grace)}`
        : null;
    case "warning":
      return ends && warning
        ? `ended ${day(ends)}, becomes Free on ${day(warning)}`
        : null;
    case "ended":
      return ends ? `your license ended ${day(ends)}` : null;
  }
}
