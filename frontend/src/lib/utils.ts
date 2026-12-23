import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The look radius utilities in globals.css (rounded-container, rounded-overlay,
// rounded-concentric) belong to the radius group, so a call site's own
// rounded-* class replaces the base one instead of racing it in the cascade.
// The same goes for shadow-card and shadow-well beside the stock shadow sizes.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      rounded: [{ rounded: ["container", "overlay", "concentric"] }],
      shadow: [{ shadow: ["card", "well"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
