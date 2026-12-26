import { SANDBOX_DOCUMENT_LIMITS } from "./document-types";

export type SandboxValidationIssue = {
  code: string;
  severity: "error";
  message: string;
  targetId?: string;
  moduleId?: string;
};

/** The document's limits, with the name the design checks use for mappings. */
export const SANDBOX_LIMITS = {
  ...SANDBOX_DOCUMENT_LIMITS,
  relationshipMappings: SANDBOX_DOCUMENT_LIMITS.fieldMappings,
} as const;

export function issue(
  code: string,
  message: string,
  targetId?: string,
): SandboxValidationIssue {
  return { code, severity: "error", message, targetId };
}
