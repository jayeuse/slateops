import Papa from "papaparse";
import { FORMULA_LIKE } from "@/lib/spreadsheet-text";

export type CsvValue = string | number | boolean | null | undefined;

const FORMULA_START = new RegExp(`^${FORMULA_LIKE}`);

/** Keep exported text inert when opened by spreadsheet applications. */
export function serializeCsv(rows: readonly (readonly CsvValue[])[]): string {
  return Papa.unparse(
    rows.map((row) => row.map((value) => String(value ?? ""))),
    {
      quotes: true,
      newline: "\r\n",
      escapeFormulae: FORMULA_START,
    },
  );
}
