import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import type { SentencePart } from "./guard-words";

const plain = (text: string): SentencePart => ({ text, kind: "plain" });
const namePart = (text: string): SentencePart => ({ text, kind: "name" });
const missingPart = (text: string): SentencePart => ({ text, kind: "missing" });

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
  const sourceName = sourceTrimmed
    ? namePart(sourceTrimmed)
    : missingPart("module");

  const targetTrimmed = targetModuleName?.trim() ?? "";
  const targetName = targetTrimmed
    ? namePart(targetTrimmed)
    : missingPart("target module");

  return [
    plain("Each "),
    sourceName,
    plain(multipleTargets ? " record picks several " : " record picks one "),
    targetName,
    plain(multipleTargets ? " records. A " : " record. A "),
    targetName,
    plain(multipleSources ? " record can have many " : " record can have one "),
    sourceName,
    plain(multipleSources ? " records." : " record."),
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
