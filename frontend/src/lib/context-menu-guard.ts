// The browser's own menu stays for selected text and for links and fields
// that need Copy, Paste and their own actions (N17 decision 2).

const NATIVE_TARGETS =
  "a[href], input, textarea, select, [contenteditable='true']";

type TargetLike = {
  closest(selector: string): unknown;
  contains?(node: unknown): boolean;
};

type SelectionLike = {
  readonly rangeCount: number;
  readonly isCollapsed: boolean;
  readonly anchorNode: unknown;
  readonly focusNode: unknown;
  toString(): string;
  containsNode?(node: Node, partialContainment?: boolean): boolean;
};

function isTarget(value: unknown): value is TargetLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "closest" in value &&
    typeof (value as { closest?: unknown }).closest === "function"
  );
}

function currentSelection(): SelectionLike | null {
  if (typeof window === "undefined") return null;
  return window.getSelection();
}

/**
 * True when a right-click should keep the browser's own menu: a link, field
 * or editable text under the pointer, or a non-empty text selection inside
 * the clicked element. The caller stops the event from reaching the custom
 * menu and never calls preventDefault, so the browser's menu still opens.
 */
export function shouldUseNativeContextMenu(
  event: { target: unknown },
  selection: SelectionLike | null = currentSelection(),
): boolean {
  const target = event.target;
  if (isTarget(target) && target.closest(NATIVE_TARGETS)) return true;
  if (
    !isTarget(target) ||
    !selection ||
    selection.rangeCount === 0 ||
    selection.isCollapsed ||
    selection.toString().length === 0
  )
    return false;
  if (
    target.contains?.(selection.anchorNode) ||
    target.contains?.(selection.focusNode)
  )
    return true;
  return Boolean(selection.containsNode?.(target as unknown as Node, true));
}
