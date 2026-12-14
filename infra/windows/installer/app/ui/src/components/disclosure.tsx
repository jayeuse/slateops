import { useState, type ReactNode } from "react";
import { Well } from "./card";

/** Collapsible technical log in a recessed well. Closed by default. */
export function Disclosure({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
        }}
        className="flex h-8 w-full items-center justify-between gap-2 px-3 text-sm font-semibold hover:bg-tint-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {title}
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <div className="px-3 pb-3">
          <Well className="max-h-40 overflow-auto p-3 font-mono text-xs whitespace-pre-wrap">{children}</Well>
        </div>
      ) : null}
    </div>
  );
}
