import { useMemo, type ReactNode } from "react";
import qrcode from "qrcode-generator";

/**
 * Offline QR code (bundled qrcode-generator, no network). Renders the trust
 * URL as a table so forced-colors keeps its contrast.
 */
export function QrCode({ text, size = 128 }: { text: string; size?: number }): ReactNode {
  const rows: boolean[][] = useMemo(() => {
    const code = qrcode(0, "M");
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    const grid: boolean[][] = [];
    for (let r = 0; r < count; r += 1) {
      const row: boolean[] = [];
      for (let c = 0; c < count; c += 1) row.push(code.isDark(r, c));
      grid.push(row);
    }
    return grid;
  }, [text]);

  const count = rows.length;
  // Keep every cell on the 4-point grid so the spacing audit stays green.
  const cell = Math.max(4, Math.floor(size / count / 4) * 4);
  return (
    <div role="img" aria-label={`QR code for ${text}`} className="inline-block rounded-lg border border-border bg-card p-2">
      <table style={{ borderCollapse: "collapse" }} aria-hidden>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((dark, c) => (
                <td
                  key={c}
                  style={{
                    width: cell,
                    height: cell,
                    padding: 0,
                    backgroundColor: dark ? "var(--ink)" : "var(--surface)",
                  }}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
