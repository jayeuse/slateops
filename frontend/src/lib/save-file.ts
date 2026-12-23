/** Saves bytes that the page already holds as a file, under `filename`. */
export function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.hidden = true;
  // Firefox ignores a click on a link outside the document.
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // The browser reads the URL after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
