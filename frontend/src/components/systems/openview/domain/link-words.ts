import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import type { SentencePart } from "./guard-words";

const plain = (text: string): SentencePart => ({ text, kind: "plain" });
const namePart = (text: string): SentencePart => ({ text, kind: "name" });
const missingPart = (text: string): SentencePart => ({ text, kind: "missing" });

/** Pluralizes a module display name for plain-language link sentences. */
export function pluralModuleName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  if (/(?:s|x|z|ch|sh)$/i.test(trimmed)) {
    if (/s$/i.test(trimmed) && !/ss$/i.test(trimmed)) return trimmed;
    return `${trimmed}es`;
  }
  if (/[^aeiou]y$/i.test(trimmed)) {
    return `${trimmed.slice(0, -1)}ies`;
  }
  return `${trimmed}s`;
}

export type LinkSentenceInput = {
  sourceModuleName: string;
  targetModuleName?: string | null;
  multipleTargets: boolean;
  multipleSources: boolean;
};

/** Plain-language description of a link's cardinality in parts. */
export function linkSentenceParts({
  sourceModuleName,
  targetModuleName,
  multipleTargets,
  multipleSources,
}: LinkSentenceInput): SentencePart[] {
  const sourceTrimmed = sourceModuleName.trim();
  const sourceSingular = sourceTrimmed
    ? namePart(sourceTrimmed)
    : missingPart("a module");
  const sourcePlural = sourceTrimmed
    ? namePart(pluralModuleName(sourceTrimmed))
    : missingPart("modules");

  const targetTrimmed = targetModuleName?.trim() ?? "";
  const targetSingular = targetTrimmed
    ? namePart(targetTrimmed)
    : missingPart("target module");
  const targetPlural = targetTrimmed
    ? namePart(pluralModuleName(targetTrimmed))
    : missingPart("target modules");

  return [
    plain("Each "),
    sourceSingular,
    plain(multipleTargets ? " picks several " : " picks one "),
    multipleTargets ? targetPlural : targetSingular,
    plain(". A "),
    targetSingular,
    plain(multipleSources ? " can have many " : " can have one "),
    multipleSources ? sourcePlural : sourceSingular,
    plain("."),
  ];
}

/** Plain-language description of what a link allows on both modules. */
export function linkSentence(input: LinkSentenceInput): string {
  return linkSentenceParts(input)
    .map((part) => part.text)
    .join("");
}

/** Live sentence describing where a new link picker appears for users. */
export function linkWhereItShowsParts(
  linkName: string,
  sourceModuleName: string,
): SentencePart[] {
  const trimmedLink = linkName.trim();
  const trimmedSource = sourceModuleName.trim();
  return [
    plain("Where it shows: a "),
    trimmedLink ? namePart(trimmedLink) : missingPart("link name"),
    plain(" picker on every "),
    trimmedSource ? namePart(trimmedSource) : missingPart("module"),
    plain(" record"),
  ];
}

/** Plain string form of `linkWhereItShowsParts`. */
export function linkWhereItShows(
  linkName: string,
  sourceModuleName: string,
): string {
  return linkWhereItShowsParts(linkName, sourceModuleName)
    .map((part) => part.text)
    .join("");
}

export type CalculatedFieldCandidate = Pick<
  OpenViewDataSourceField,
  "id" | "name" | "type" | "config"
> & { isDeleted?: boolean };

/**
 * Returns loaded calculated field names whose stored expression references
 * `linkId`, deduplicated by field id. Returns `[]` when nothing loaded matches.
 */
export function linkUsedByCalculatedFields(
  linkId: string,
  candidateFields: readonly CalculatedFieldCandidate[],
): string[] {
  const needle = linkId.trim().toLowerCase();
  if (!needle) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const field of candidateFields) {
    if (field.type !== "calculated" || field.isDeleted === true) continue;
    const key = field.id.toLowerCase();
    if (seen.has(key)) continue;
    const expression =
      typeof field.config.expression === "string"
        ? field.config.expression.toLowerCase()
        : "";
    if (!expression.includes(needle)) continue;
    seen.add(key);
    names.push(field.name);
  }
  return names;
}
