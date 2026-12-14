import type { HTMLAttributes, ReactNode } from "react";

interface CardProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
}

/** Slate card (R3): 12px radius, card fill, resting lift, rule edge. */
export function Card({ children, className = "", ...rest }: CardProps): ReactNode {
  return (
    <section
      data-card
      className={`rounded-container border border-card-edge bg-card text-card-foreground shadow-card ${className}`}
      {...rest}
    >
      {children}
    </section>
  );
}

export function CardHeader({ children, className = "", ...rest }: CardProps): ReactNode {
  return (
    <div data-slot="card-header" className={`flex flex-col gap-2 border-b p-5 ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function CardTitle({ children, className = "" }: { children: ReactNode; className?: string }): ReactNode {
  return (
    <h2 data-slot="card-title" className={`text-base font-semibold ${className}`}>
      {children}
    </h2>
  );
}

export function CardBody({ children, className = "", ...rest }: CardProps): ReactNode {
  return (
    <div className={`p-5 ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function CardFooter({ children, className = "", ...rest }: CardProps): ReactNode {
  return (
    <div className={`flex gap-2 border-t p-5 ${className}`} {...rest}>
      {children}
    </div>
  );
}

/**
 * Recessed well (R3): the sunken step with an inner shadow. Holds path
 * selectors, logs, the recovery key and summary blocks.
 */
export function Well({ children, className = "", ...rest }: CardProps): ReactNode {
  return (
    <div className={`rounded-lg bg-muted shadow-well ${className}`} {...rest}>
      {children}
    </div>
  );
}
