/** The window size the layout is drawn for (WebHost.DefaultWidth x DefaultHeight). */
const BASE_WIDTH = 1040;
const BASE_HEIGHT = 720;
const MAX_SCALE = 2.5;

/**
 * How much bigger than the drawn size the UI shows in a window of this size.
 * Never below 1 (the minimum window already fits), never above MAX_SCALE,
 * in steps of 0.05 so text stays sharp. Width and height both limit it, so
 * the content never needs more room than the window has.
 */
export function uiScale(width: number, height: number): number {
  const raw = Math.min(width / BASE_WIDTH, height / BASE_HEIGHT);
  if (!Number.isFinite(raw)) return 1;
  const stepped = Math.floor(raw * 20) / 20;
  return Math.min(MAX_SCALE, Math.max(1, stepped));
}

/** Sets the root font size; every size in the UI is in rem, so all of it scales. */
export function applyUiScale(root: HTMLElement, width: number, height: number): void {
  root.style.fontSize = `${String(16 * uiScale(width, height))}px`;
}
