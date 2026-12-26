/** The server's rule for the value of a link field (`_valid_url` in
 * `sandbox/fields/validation.py`). */
export function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s/$.?#][^\s]*$/.test(value);
}
