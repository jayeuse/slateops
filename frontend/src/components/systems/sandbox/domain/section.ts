export const SANDBOX_SECTIONS = {
  build: "Build",
  history: "History",
} as const;

export type SandboxSection =
  (typeof SANDBOX_SECTIONS)[keyof typeof SANDBOX_SECTIONS];

const LEGACY_SECTION_ALIASES: Readonly<Record<string, SandboxSection>> = {
  designer: "Build",
  trigger: "Build",
  triggers: "Build",
  simulation: "Build",
  preview: "Build",
  test: "Build",
  versions: "History",
};

export function sectionFromSearch(
  requestedSection: string | null,
): SandboxSection {
  if (requestedSection === null) return "Build";
  const normalized = requestedSection.toLowerCase();
  return Object.hasOwn(SANDBOX_SECTIONS, normalized)
    ? SANDBOX_SECTIONS[normalized as keyof typeof SANDBOX_SECTIONS]
    : (LEGACY_SECTION_ALIASES[normalized] ?? "Build");
}
