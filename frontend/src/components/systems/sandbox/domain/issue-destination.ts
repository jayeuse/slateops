import { canvasFieldId } from "../helpers/bridge";
import type { SandboxValidationIssue } from "./validation-types";

/**
 * The page's parameters for an issue link, without the section filter: the
 * link opens Build with the entity selected.
 */
function linkParams(current: URLSearchParams): URLSearchParams {
  const params = new URLSearchParams(current.toString());
  params.delete("status");
  return params;
}

/** Where the Sandbox screen opens a validation issue: Build, always. */
export type SandboxIssueDestination =
  | { kind: "section"; section: "Build" }
  | { kind: "query"; params: URLSearchParams };

/**
 * Routes a validation issue to the Build section that can fix it, with the
 * entity selected.
 */
export function sandboxIssueDestination(
  issue: SandboxValidationIssue,
  _triggerIds: ReadonlySet<string>,
  current: URLSearchParams,
): SandboxIssueDestination {
  if (!issue.targetId) return { kind: "section", section: "Build" };
  const params = linkParams(current);
  params.set(
    "inspect",
    issue.moduleId
      ? canvasFieldId(issue.moduleId, issue.targetId)
      : issue.targetId,
  );
  params.set("section", "build");
  return { kind: "query", params };
}
