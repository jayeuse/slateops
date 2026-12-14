import type { AppInit } from "./client";

const MODES = ["setup", "update", "maintenance", "uninstall"];

/** The host owns every init value; a payload without them must fail loudly, not render blank. */
export function isUsableInit(value: unknown): value is AppInit {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const entry = v["entry"];
  return (
    typeof v["mode"] === "string" &&
    MODES.includes(v["mode"]) &&
    typeof v["version"] === "string" &&
    v["version"] !== "" &&
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as Record<string, unknown>)["screen"] === "string"
  );
}
