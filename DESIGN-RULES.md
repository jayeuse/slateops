# Design rules

Rules for user experience, layout, visual design, the design system, UI copy, and graphics.

- **Design truth** lives in `frontend/src/app/globals.css` (the tokens), `DESIGN.md` (the design system), and `PRODUCT.md`. On a token difference, `globals.css` wins; then update `DESIGN.md`. Point to these files; never copy token values into other documents.
- `DESIGN.md` is about 23,000 words. Read its front matter and only the section that the task needs, for example `## Components`.
- **Layout wins over visuals.** Settle layout, flow, usability, and accessibility first, then choose type, color, spacing, and motion inside that structure. If your machine has the `ui-ux-pro-max` and `impeccable` skills, use those two and no other design skill: the first owns layout and wins conflicts; the second owns visuals and `DESIGN.md`.
- **Graphics are code-led:** SVG for marks, icons, and illustrations; CSS and canvas for texture and motion. If a flow needs a raster asset, say so; never fake one.

Correct: `Settled the /boards filter layout and keyboard flow, then chose type, color, and spacing within that layout.`
Wrong: `Moved the /boards filters into a side panel for visual balance, against the agreed layout.`
