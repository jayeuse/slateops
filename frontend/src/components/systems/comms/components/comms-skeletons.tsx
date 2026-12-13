import { Hash, Paperclip, Send, Table, Clock } from "lucide-react";

import { cn } from "@/lib/utils";

import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonFileCard,
  SkeletonText,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { EmojiPicker } from "./floating";

/**
 * Lean Comms skeleton parts (cold-chunk safe: only skeleton-parts, button,
 * input and icons that the route already ships). Every bar stands in for
 * fetched data (names, message text, timestamps, badges, rows); all chrome
 * (buttons, inputs, triggers, tabs, labels) renders as the real component,
 * inert while loading. Widths vary by seed, never at random.
 */

export function CommsMessageRowSkeleton({
  seed = 0,
  attachment = false,
  lines = 2.6,
}: {
  seed?: number;
  attachment?: boolean;
  lines?: number;
}) {
  return (
    <div className="flex items-center gap-3 px-3">
      <SkeletonAvatar size={32} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-center gap-2">
          <Skeleton className="h-4" width={skeletonWidth(seed, 0, 20, 36)} />
          <Skeleton className="h-3" width={skeletonWidth(seed, 1, 12, 20)} />
        </div>
        <SkeletonText size="label" lines={lines} seed={seed + 2} />
        {attachment ? (
          <SkeletonFileCard seed={seed + 5} className="mt-1 max-w-md" />
        ) : null}
      </div>
    </div>
  );
}

export function CommsTimelineSkeleton({
  rows = 6,
  seed = 0,
  className,
}: {
  rows?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-5 py-4", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <CommsMessageRowSkeleton
          key={index}
          seed={seed + index * 3}
          lines={index % 3 === 0 ? 1.6 : index % 3 === 1 ? 2.6 : 2.2}
          attachment={(seed + index) % 5 === 3}
        />
      ))}
    </div>
  );
}

function ChannelRowSkeleton({ seed }: { seed: number }) {
  return (
    <div className="flex min-h-11 items-center gap-2 py-2 pr-12 pl-3 sm:pr-10">
      <Hash
        aria-hidden="true"
        className="text-muted-foreground size-4 shrink-0"
      />
      <Skeleton className="h-4" width={skeletonWidth(seed, 0, 28, 62)} />
      {seed % 4 === 1 ? (
        <SkeletonBadge shape="pill" width={28} className="ml-auto" />
      ) : null}
    </div>
  );
}

function DirectRowSkeleton({ seed }: { seed: number }) {
  return (
    <div className="flex min-h-11 items-center gap-2 py-2 pr-12 pl-3 sm:pr-10">
      <SkeletonAvatar size={24} />
      <Skeleton className="h-4" width={skeletonWidth(seed, 0, 24, 56)} />
    </div>
  );
}

export function CommsConversationListSkeleton({
  seed = 0,
  className,
}: {
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col px-2", className)}>
      {[0, 1].map((group) => (
        <div key={group} className="mb-4">
          <div className="flex min-h-11 items-center px-1 py-2">
            <Skeleton
              className="h-4"
              width={skeletonWidth(seed + group, 0, 18, 30)}
            />
          </div>
          {Array.from({ length: 4 }, (_, index) => (
            <ChannelRowSkeleton key={index} seed={seed + group * 5 + index} />
          ))}
        </div>
      ))}
      <div className="mt-2 mb-4">
        <h2 className="text-muted-foreground px-2 py-2 text-xs font-semibold">
          Direct messages
        </h2>
        {Array.from({ length: 3 }, (_, index) => (
          <DirectRowSkeleton key={index} seed={seed + 20 + index} />
        ))}
      </div>
    </div>
  );
}

export function CommsMembersSkeleton({
  rows = 5,
  seed = 0,
  className,
}: {
  rows?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex min-h-12 items-center gap-3 px-2 py-1">
          <SkeletonAvatar size={32} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Skeleton
              className="h-4"
              width={skeletonWidth(seed + index, 0, 28, 58)}
            />
            <Skeleton
              className="h-3"
              width={skeletonWidth(seed + index, 1, 36, 68)}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function CommsSearchSkeleton({
  rows = 4,
  seed = 0,
  className,
}: {
  rows?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="flex min-w-0 flex-col gap-2 border-b px-3 py-3 last:border-b-0"
        >
          <div className="flex items-center justify-between gap-3">
            <SkeletonBadge width={skeletonWidth(seed + index, 0, 72, 128)} />
            <Skeleton
              className="h-3"
              width={skeletonWidth(seed + index, 1, 14, 24)}
            />
          </div>
          <SkeletonText size="label" lines={2.4} seed={seed + index * 2} />
        </div>
      ))}
    </div>
  );
}

export function CommsThreadRowsSkeleton({
  rows = 4,
  seed = 0,
  className,
}: {
  rows?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="flex min-h-11 w-full flex-col items-start justify-center gap-1 p-3"
        >
          <Skeleton
            className="h-4"
            width={skeletonWidth(seed + index, 0, 55, 92)}
          />
          <Skeleton
            className="h-3"
            width={skeletonWidth(seed + index, 1, 30, 55)}
          />
        </div>
      ))}
    </div>
  );
}

export function CommsExportJobsSkeleton({
  rows = 2,
  seed = 0,
  className,
}: {
  rows?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="flex min-h-11 flex-wrap items-center gap-3 border-t py-3"
        >
          <Skeleton
            className="h-4"
            width={skeletonWidth(seed + index, 0, 30, 55)}
          />
          <Button
            type="button"
            variant="outline"
            disabled
            className="ml-auto shrink-0"
          >
            Download export
          </Button>
        </div>
      ))}
    </div>
  );
}

/**
 * The composer frame while its data (settings, people, records) loads: the
 * real composer chrome — textarea, toolbar buttons, hint and send — all
 * disabled. Icons and labels are static, so hollow frames would fake them.
 */
export function CommsComposerFrame({ className }: { className?: string }) {
  const buttonClassName =
    "rounded-concentric [--r-inset:8px] [--r-parent:var(--radius-container)]";
  return (
    <InputGroup
      className={cn(
        "bg-muted shadow-well has-disabled:bg-muted dark:has-disabled:bg-muted rounded-container has-disabled:opacity-100",
        className,
      )}
    >
      <InputGroupTextarea
        disabled
        aria-label="Message"
        placeholder="Message…"
        rows={2}
        value=""
        onChange={() => undefined}
      />
      <InputGroupAddon
        align="block-end"
        className="flex-wrap gap-1 [&_button]:min-h-11 [&_button]:min-w-11 sm:[&_button]:min-h-8 sm:[&_button]:min-w-8"
      >
        <InputGroupButton
          type="button"
          size="icon-sm"
          variant="ghost"
          className={buttonClassName}
          aria-label="Choose files"
          disabled
        >
          <Paperclip aria-hidden="true" className="size-4" />
        </InputGroupButton>
        <EmojiPicker disabled onSelect={() => undefined} />
        <InputGroupButton
          type="button"
          size="icon-sm"
          variant="ghost"
          className={buttonClassName}
          aria-label="Attach record"
          disabled
        >
          <Table aria-hidden="true" className="size-4" />
        </InputGroupButton>
        <InputGroupButton
          type="button"
          size="icon-sm"
          variant="ghost"
          className={buttonClassName}
          aria-label="Schedule send"
          disabled
        >
          <Clock aria-hidden="true" className="size-4" />
        </InputGroupButton>
        <span className="text-muted-foreground ml-auto text-xs">
          Enter to send
        </span>
        <InputGroupButton
          type="submit"
          size="icon-sm"
          variant="default"
          className={buttonClassName}
          aria-label="Send message"
          disabled
        >
          <Send aria-hidden="true" className="size-4" />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
