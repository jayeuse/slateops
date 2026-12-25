"use client";

import * as React from "react";
import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar";
import { cn } from "@/lib/utils";

export type AvatarSize = 24 | 32 | 40 | 64;
export type AvatarGroupSize = 24 | 32 | 40;
export type AvatarShape = "circle" | "square";
export type AvatarStatus = "online" | "away" | "offline";

const ROOT_SIZE: Record<AvatarSize, string> = {
  24: "size-6",
  32: "size-8",
  40: "size-10",
  64: "size-16",
};

const GROUP_OVERLAP: Record<AvatarGroupSize, string> = {
  // eslint-disable-next-line slateops/spacing-scale -- Measured stack overlap (~15%, N23 D8).
  24: "[&>*+*]:-ml-[3px]",
  // eslint-disable-next-line slateops/spacing-scale -- Measured stack overlap (~15%, N23 D8).
  32: "[&>*+*]:-ml-[5px]",
  // eslint-disable-next-line slateops/spacing-scale -- Measured stack overlap (~15%, N23 D8).
  40: "[&>*+*]:-ml-[6px]",
};

const GROUP_OVERLAP_XL: Record<AvatarGroupSize, string> = {
  // eslint-disable-next-line slateops/spacing-scale -- Measured stack overlap (~15%, N23 D8).
  24: "xl:[&>*+*]:-ml-[3px]",
  // eslint-disable-next-line slateops/spacing-scale -- Measured stack overlap (~15%, N23 D8).
  32: "xl:[&>*+*]:-ml-[5px]",
  // eslint-disable-next-line slateops/spacing-scale -- Measured stack overlap (~15%, N23 D8).
  40: "xl:[&>*+*]:-ml-[6px]",
};

const GROUP_COUNT_SIZE: Record<AvatarGroupSize, string> = {
  24: "size-6 text-[11px]",
  32: "size-8 text-[11.52px]",
  40: "size-10 text-[14.4px]",
};

const STATUS_DOT: Record<AvatarStatus, string> = {
  online: "bg-flow",
  away: "bg-warn",
  offline: "bg-muted-foreground",
};

function Avatar({
  className,
  size = 32,
  shape = "circle",
  ...props
}: AvatarPrimitive.Root.Props & {
  size?: AvatarSize;
  shape?: AvatarShape;
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      data-avatar-shape={shape}
      className={cn(
        "group/avatar after:border-border relative flex shrink-0 select-none after:absolute after:inset-0 after:border after:mix-blend-darken data-[person-color]:after:hidden dark:after:mix-blend-lighten",
        ROOT_SIZE[size],
        shape === "square"
          ? "rounded-[22%] after:rounded-[22%]"
          : "rounded-full after:rounded-full",
        className,
      )}
      {...props}
    />
  );
}

/** Retries a failed photo once after 500 ms before the fallback stays (PD67). */
function AvatarImage({
  className,
  onLoadingStatusChange,
  ...props
}: AvatarPrimitive.Image.Props) {
  const [retried, setRetried] = React.useState<unknown>();
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => {
    const queued = timer;
    return () => clearTimeout(queued.current);
  }, []);
  return (
    <AvatarPrimitive.Image
      key={retried === props.src ? 1 : 0}
      onLoadingStatusChange={(status) => {
        onLoadingStatusChange?.(status);
        if (status === "error" && retried !== props.src && !timer.current)
          timer.current = setTimeout(() => {
            timer.current = undefined;
            setRetried(props.src);
          }, 500);
      }}
      data-slot="avatar-image"
      className={cn(
        "aspect-square size-full rounded-[inherit] object-cover",
        className,
      )}
      {...props}
    />
  );
}

function AvatarFallback({
  className,
  ...props
}: AvatarPrimitive.Fallback.Props) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "bg-secondary text-foreground flex size-full items-center justify-center rounded-[inherit] leading-none font-semibold tracking-normal",
        "group-data-[size=24]/avatar:text-[11px]",
        "group-data-[size=32]/avatar:text-[12.8px]",
        "group-data-[size=40]/avatar:text-[16px]",
        "group-data-[size=64]/avatar:text-[25.6px]",
        className,
      )}
      {...props}
    />
  );
}

function AvatarBadge({
  className,
  status,
  ...props
}: React.ComponentProps<"span"> & {
  status?: AvatarStatus;
}) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute z-10 inline-flex items-center justify-center rounded-full ring-2 ring-(--avatar-ring,var(--card)) select-none",
        status ? STATUS_DOT[status] : "bg-primary text-primary-foreground",
        "group-data-[size=24]/avatar:-right-0.5 group-data-[size=24]/avatar:-bottom-0.5 group-data-[size=24]/avatar:size-2 group-data-[size=24]/avatar:[&>svg]:hidden",
        "group-data-[size=32]/avatar:-right-px group-data-[size=32]/avatar:-bottom-px group-data-[size=32]/avatar:size-2 group-data-[size=32]/avatar:[&>svg]:hidden",
        "group-data-[size=40]/avatar:right-0 group-data-[size=40]/avatar:bottom-0 group-data-[size=40]/avatar:size-2.5 group-data-[size=40]/avatar:[&>svg]:size-2",
        "group-data-[size=64]/avatar:right-0.5 group-data-[size=64]/avatar:bottom-0.5 group-data-[size=64]/avatar:size-4 group-data-[size=64]/avatar:[&>svg]:size-2.5",
        className,
      )}
      {...props}
    />
  );
}

function AvatarGroup({
  className,
  size = 32,
  interactive = false,
  ...props
}: React.ComponentProps<"div"> & {
  size?: AvatarGroupSize;
  /** Overlapping interactive buttons separate into 44px targets below 1280px. */
  interactive?: boolean;
}) {
  return (
    <div
      data-slot="avatar-group"
      data-size={size}
      className={cn(
        "group/avatar-group flex items-center",
        interactive ? GROUP_OVERLAP_XL[size] : GROUP_OVERLAP[size],
        !interactive &&
          "*:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-(--avatar-ring,var(--card))",
        className,
      )}
      {...props}
    />
  );
}

function AvatarGroupCount({
  className,
  size,
  ...props
}: React.ComponentProps<"div"> & {
  size?: AvatarGroupSize;
}) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "bg-secondary text-foreground relative flex shrink-0 items-center justify-center rounded-full leading-none font-semibold tabular-nums ring-2 ring-(--avatar-ring,var(--card))",
        size
          ? GROUP_COUNT_SIZE[size]
          : "size-8 text-[11.52px] group-data-[size=24]/avatar-group:size-6 group-data-[size=24]/avatar-group:text-[11px] group-data-[size=40]/avatar-group:size-10 group-data-[size=40]/avatar-group:text-[14.4px]",
        className,
      )}
      {...props}
    />
  );
}

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
};
