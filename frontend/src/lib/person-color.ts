export type PersonColorIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** Maps an account ID to one of the eight person colors (1 to 8). */
export function personColorIndex(id: string): PersonColorIndex {
  const value = id.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (((hash >>> 0) % 8) + 1) as PersonColorIndex;
}

/** The contrast-checked ring and cell outline color for an account ID. */
export function personLineColor(id: string): string {
  return `var(--person-${personColorIndex(id)}-line)`;
}
