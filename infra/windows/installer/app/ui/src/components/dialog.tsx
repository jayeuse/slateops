import { useEffect, useRef, type ReactNode } from "react";

export interface DialogProps {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}

/**
 * Confirmation dialog: scrim veil, overlay surface, overlay lift, 16px
 * radius, 20px padding. Focus moves to the dialog and returns on close.
 */
export function Dialog({ title, description, onClose, children, footer }: DialogProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<Element | null>(null);

  useEffect(() => {
    previous.current = document.activeElement;
    ref.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previous.current instanceof HTMLElement) previous.current.focus();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div aria-hidden className="slate-scrim absolute inset-0 bg-scrim" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="slate-overlay-motion relative max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-overlay border border-border bg-card p-5 shadow-lg focus-visible:outline-2 focus-visible:outline-ring"
      >
        <h2 className="text-base font-semibold">{title}</h2>
        {description !== undefined ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
        <div className="mt-4">{children}</div>
        <div className="mt-5 flex flex-col-reverse justify-end gap-2 sm:flex-row">{footer}</div>
      </div>
    </div>
  );
}
