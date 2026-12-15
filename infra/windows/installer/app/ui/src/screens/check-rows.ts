import { hasCopy, msg } from "../copy";
import type { OpenSettingsPage } from "../ipc/client";
import type { CheckRowData } from "../app-context";

/** Row display names come from Copy.iss (cNN_name); unknown ids show the id. */
export function rowNumber(row: CheckRowData): string {
  const raw = row.id.replace(/^c/i, "");
  return raw.padStart(2, "0");
}

export function rowName(row: CheckRowData): string {
  const key = `c${rowNumber(row).toLowerCase()}_name`;
  return hasCopy(key) ? msg(key) : row.id;
}

/** Row message for non-ok rows. Codes map to cNN_code copy; C26 prepare picks the restart line. */
export function rowMessage(row: CheckRowData): string | null {
  if (row.class === "pass" || row.class === "log") return null;
  if (row.id.toUpperCase() === "C26" && row.code === "prepare") {
    return row.values["wsl_install_needed"] === true ? msg("s02_ready_prep_both") : msg("s02_ready_prep_vmp");
  }
  const key = `c${rowNumber(row).toLowerCase()}_${row.code.toLowerCase().replace(/-/g, "_")}`;
  return hasCopy(key) ? msg(key) : null;
}

export type FixKind =
  | { kind: "flow"; action: string }
  | { kind: "settings"; page: OpenSettingsPage }
  | { kind: "restart" }
  | null;

/** Fix action per INTEGRATION-SPEC 5.1. C22 has no host surface in the fixtures. */
export function fixFor(row: CheckRowData): FixKind {
  if (row.class !== "fix") return null;
  const id = row.id.toUpperCase();
  if (id === "C10") return { kind: "flow", action: "fix-network-private" };
  if (id === "C17") return { kind: "flow", action: "fix-mdns" };
  if (id === "C29") return { kind: "flow", action: row.code === "uninstall_leftovers" ? "remove-windows" : "remove-kit" };
  if (id === "C04") return { kind: "restart" };
  if (id === "C01") return { kind: "settings", page: "windowsupdate" };
  if (id === "C07") return { kind: "settings", page: "storagesense" };
  if (id === "C13") return { kind: "settings", page: "dateandtime" };
  if (id === "C24") return { kind: "settings", page: "bitlocker" };
  return null;
}

export function fixLabel(row: CheckRowData, fix: Exclude<FixKind, null>): string {
  const id = row.id.toUpperCase();
  if (fix.kind === "settings") {
    if (id === "C01") return msg("c01_btn");
    if (id === "C07") return msg("c07_btn");
    if (id === "C13") return msg("c13_btn");
    return msg("c24_btn");
  }
  if (fix.kind === "restart") return msg("c04_btn_firmware");
  if (id === "C10") return msg("c10_btn");
  if (id === "C17") return msg("c17_btn");
  return msg("c29_btn");
}

export function asCheckRows(values: unknown): CheckRowData[] {
  if (!Array.isArray(values)) return [];
  const out: CheckRowData[] = [];
  for (const item of values) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row["id"] !== "string" || typeof row["class"] !== "string" || typeof row["code"] !== "string") continue;
    const rowValues: unknown = row["values"];
    out.push({
      id: row["id"],
      class: row["class"],
      code: row["code"],
      values: typeof rowValues === "object" && rowValues !== null && !Array.isArray(rowValues) ? (rowValues as Record<string, unknown>) : {},
    });
  }
  return out;
}

/**
 * True when the check flow ended without a check result: the helper timed out,
 * was refused, or crashed. The screen then says so instead of "Fix 0 things".
 */
export function checkCouldNotRun(failed: boolean, verdict: string): boolean {
  return failed && verdict !== "needs_fixes" && verdict !== "not_suitable" && verdict !== "ready";
}

/**
 * The folder setup offers when it cannot protect a folder above the chosen one:
 * <drive of the chosen folder>\SlateOps when that drive is listed, else the
 * first listed drive (the old wizard's DefaultFolderFor).
 */
export function defaultFolderFor(root: string, driveLetters: readonly string[]): string {
  const letter = root.slice(0, 2);
  const own = driveLetters.find((d) => d.toUpperCase() === letter.toUpperCase());
  const first = driveLetters[0];
  return `${own ?? first ?? letter}\\SlateOps`;
}
