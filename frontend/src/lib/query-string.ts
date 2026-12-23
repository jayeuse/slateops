type QueryStringValue =
  string | number | boolean | readonly string[] | undefined;

export function queryString(values: Record<string, QueryStringValue>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (typeof value === "object") {
      for (const item of value) query.append(key, item);
    } else {
      query.set(key, String(value));
    }
  }
  return query.toString();
}
