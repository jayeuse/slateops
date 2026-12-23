import { Children, type ReactNode } from "react";

/**
 * The words of one option in a pill rail. The chosen option is bolder than
 * the others, and bolder words are wider, so each label keeps the room of its
 * bold form (`pill-label` in globals.css): the pill moves and the rail does
 * not. Tabs and the segmented ToggleGroup wrap their own words; a rail built
 * from `pill.ts` or `link-tabs.ts` wraps each label itself.
 */
export function PillLabel({ children }: { children: string | number }) {
  return (
    <span className="pill-label" data-label={children}>
      {children}
    </span>
  );
}

/** Wraps an option's plain words, and leaves its icons and counts alone. */
export function pillLabels(children: ReactNode): ReactNode {
  return Children.map(children, (child) =>
    (typeof child === "string" && child.trim()) || typeof child === "number" ? (
      <PillLabel>{child}</PillLabel>
    ) : (
      child
    ),
  );
}
