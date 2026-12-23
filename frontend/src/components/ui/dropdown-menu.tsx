"use client";
import { Menu } from "@base-ui/react/menu";
import type { ComponentProps } from "react";
import { ChevronRight } from "lucide-react";
import { menuItemHeight } from "@/components/ui/menu-item";
import { cn } from "@/lib/utils";
export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuGroup = Menu.Group;
export const DropdownMenuLabel = Menu.GroupLabel;
/** A nested menu; its content is a DropdownMenuContent with side="right". */
export const DropdownMenuSub = Menu.SubmenuRoot;
export function DropdownMenuContent({
  className,
  side = "bottom",
  align = "start",
  sideOffset = 4,
  ...props
}: Omit<ComponentProps<typeof Menu.Popup>, "className"> & {
  className?: string;
  side?: ComponentProps<typeof Menu.Positioner>["side"];
  align?: ComponentProps<typeof Menu.Positioner>["align"];
  sideOffset?: number;
}) {
  return (
    <Menu.Portal>
      <Menu.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="z-50 outline-none"
      >
        <Menu.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "border-border bg-popover text-popover-foreground overlay-motion rounded-container min-w-40 border p-1 shadow-md outline-none",
            className,
          )}
          {...props}
        />
      </Menu.Positioner>
    </Menu.Portal>
  );
}
export function DropdownMenuItem({
  className,
  variant = "default",
  ...props
}: Omit<ComponentProps<typeof Menu.Item>, "className"> & {
  className?: string;
  variant?: "default" | "destructive";
}) {
  return (
    <Menu.Item
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground rounded-concentric flex cursor-default items-center gap-2 px-2 py-1 text-sm outline-none [--r-inset:4px] [--r-parent:var(--radius-container)] data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4",
        menuItemHeight,
        variant === "destructive" && "text-destructive",
        className,
      )}
      {...props}
    />
  );
}
export function DropdownMenuSeparator({
  className,
  ...props
}: Omit<ComponentProps<typeof Menu.Separator>, "className"> & {
  className?: string;
}) {
  return (
    <Menu.Separator
      className={cn("bg-border -mx-1 my-1 h-px", className)}
      {...props}
    />
  );
}

/** Opens a DropdownMenuSub on click, tap, or the Right arrow key. */
export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Menu.SubmenuTrigger>, "className"> & {
  className?: string;
}) {
  return (
    <Menu.SubmenuTrigger
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground data-popup-open:bg-accent rounded-concentric flex cursor-default items-center gap-2 px-2 py-1 text-sm outline-none [--r-inset:4px] [--r-parent:var(--radius-container)] data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4",
        menuItemHeight,
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden="true" className="ml-auto" />
    </Menu.SubmenuTrigger>
  );
}
