/** "1 row", "2 rows", "1200 rows". */
export function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "1 row", "2 rows", "1,200 rows". */
export function countedWithCommas(
  count: number,
  one: string,
  many: string,
): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}
