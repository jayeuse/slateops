// The host never sends the license text; the UI carries the shipped LICENSE.txt
// (the one the Pascal wizard showed) and a seed value only overrides it in mocks.
import licenseRaw from "../../../LICENSE.txt?raw";

export const LICENSE_TEXT: string = licenseRaw;

export function licenseFor(seed: Record<string, unknown>): string {
  const own = seed["license"];
  return typeof own === "string" && own !== "" ? own : LICENSE_TEXT;
}
