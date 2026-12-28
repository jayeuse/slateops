import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The look radius utilities in globals.css (rounded-container, rounded-overlay,
// rounded-concentric) belong to the radius group, so a call site's own
// rounded-* class replaces the base one instead of racing it in the cascade.
// The same goes for shadow-card and shadow-well beside the stock shadow sizes.
// control-height sets a height and a least height, so a call site's own h-* or
// size-* replaces both.
const twMerge = extendTailwindMerge<"control-height">({
  extend: {
    classGroups: {
      rounded: [{ rounded: ["container", "overlay", "concentric"] }],
      shadow: [{ shadow: ["card", "well"] }],
      "control-height": ["control-height"],
    },
    conflictingClassGroups: {
      h: ["control-height"],
      size: ["control-height"],
      "control-height": ["h"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
// Timing run for gate G1.
