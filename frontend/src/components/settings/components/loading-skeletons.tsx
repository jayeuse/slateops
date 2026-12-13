"use client";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonInput,
  SkeletonText,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { Textarea } from "@/components/ui/textarea";
import { SettingsRow } from "./rows";

/**
 * Shared loading silhouettes for Account settings. Every skeleton mirrors
 * the real row's shell classes and responsive geometry, with deterministic
 * width variety by seed — never Math.random, never animate-pulse.
 *
 * References read: ui-design-best-practices, react-best-practices.
 */

/**
 * The Identity fields while the profile loads: the real row labels stay
 * (chrome), each value is a real disabled field shell with a short line
 * inside (a data-filled field is a real labelled disabled shell via
 * SkeletonInput), and the Bio is a real disabled textarea with overlaid
 * lines. The photo keeps the real 40px avatar shell.
 */
export function IdentityFieldsSkeleton({ seed = 11 }: { seed?: number }) {
  void seed;
  return (
    <div aria-hidden="true" className="grid min-w-0 gap-2">
      <SettingsRow label="Photo" htmlFor="profile-photo">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SkeletonAvatar size={40} />
          <Button
            type="button"
            variant="outline"
            className="min-h-11 xl:min-h-8"
            disabled
            tabIndex={-1}
          >
            Choose photo
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">
          PNG or JPEG, up to 2 MB.
        </p>
      </SettingsRow>
      <SettingsRow label="Display name" htmlFor="profile-display_name">
        <SkeletonInput width="45%" />
      </SettingsRow>
      <SettingsRow label="Job title" htmlFor="profile-job_title">
        <SkeletonInput width="35%" />
      </SettingsRow>
      <SettingsRow label="Phone" htmlFor="profile-phone">
        <SkeletonInput width="30%" className="md:max-w-70" />
      </SettingsRow>
      <SettingsRow label="Bio" htmlFor="profile-bio">
        <div className="relative min-w-0">
          <Textarea
            disabled
            aria-hidden="true"
            tabIndex={-1}
            rows={2}
            className="min-h-11"
            data-skeleton-field
          />
          <div className="pointer-events-none absolute inset-0 px-3 py-2">
            <SkeletonText size="label" lines={1.6} seed={13} />
          </div>
        </div>
      </SettingsRow>
      <SettingsRow label="Email">
        <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 xl:min-h-8">
          <span className="min-w-0 flex-1">
            <SkeletonText size="label" width={skeletonWidth(15, 0, 120, 200)} />
          </span>
          <Button
            type="button"
            variant="outline"
            aria-label="Change email"
            className="min-h-11 xl:min-h-8"
            disabled
            tabIndex={-1}
          >
            Change…
          </Button>
        </div>
      </SettingsRow>
    </div>
  );
}

/**
 * The "How others see you" card while the profile loads: the real card shell
 * with a skeleton avatar and name lines, so the Preview never shows the
 * empty "?" avatar. The phone row stays hidden until known (its existence
 * depends on fetched data).
 */
export function PreviewPersonSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="border-border bg-popover rounded-concentric grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border p-3 shadow-xs [--r-inset:16px] [--r-parent:var(--radius-container)]"
    >
      <SkeletonAvatar size={40} className="row-span-2" />
      <SkeletonText size="label" width={120} />
      <SkeletonText size="caption" width={88} seed={2} />
    </div>
  );
}

/**
 * Active device sessions while the list loads: 40px rows on desktop (56px
 * stacked on phones) with the device icon, the device name + badge, the
 * address + last-active line, and a hollow ⋯ menu. Mirrors SessionRow's
 * `min-h-14 md:min-h-10` geometry and the popover list shell.
 */
export function SessionsListSkeleton({
  rows = 2,
  seed = 21,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ul
      aria-hidden="true"
      aria-label="Active sessions"
      className="border-border bg-popover rounded-concentric @container min-w-0 border shadow-xs [--r-inset:24px] [--r-parent:var(--radius-container)]"
    >
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="border-border flex min-h-14 min-w-0 items-center gap-2 border-b py-2 pr-2 pl-3 last:border-b-0 md:min-h-10 md:py-0"
        >
          <Skeleton className="size-4 shrink-0 rounded" />
          <span className="flex min-w-0 flex-1 flex-col gap-1 md:flex-row md:items-center md:gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <SkeletonText
                size="label"
                seed={seed}
                width={skeletonWidth(seed, row, 90, 150)}
              />
              {row === 0 ? <SkeletonBadge shape="tag" width={72} /> : null}
            </span>
            <span className="text-muted-foreground min-w-0 text-[0.8125rem] tabular-nums md:ml-auto">
              <SkeletonText
                size="caption"
                seed={seed + 1}
                width={skeletonWidth(seed + 1, row, 140, 220)}
              />
            </span>
          </span>
          <span
            aria-hidden="true"
            className="border-border block size-11 shrink-0 rounded-[var(--radius)] border xl:size-7"
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * Sign-in history while the first page loads: icon + sentence + device ·
 * address · time at the real `min-h-14 md:min-h-10` history-row geometry.
 */
export function SignInHistorySkeleton({
  rows = 3,
  seed = 31,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ol
      aria-hidden="true"
      aria-label="Your sign-in history"
      className="border-border bg-popover rounded-concentric @container min-w-0 border shadow-xs [--r-inset:24px] [--r-parent:var(--radius-container)]"
    >
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="border-border flex min-h-14 min-w-0 items-start gap-2 border-b px-3 py-2 last:border-b-0 md:min-h-10 md:items-center md:py-1"
        >
          <Skeleton className="mt-1 size-4 shrink-0 rounded md:mt-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-1 md:flex-row md:items-center md:gap-2">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, row, 80, 140)}
              className="md:shrink-0"
            />
            <SkeletonText
              size="caption"
              seed={seed + 1}
              width={skeletonWidth(seed + 1, row, 160, 260)}
              className="md:ml-auto"
            />
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The Two-step status word while its read loads: the status dot plus the
 * word, mirroring StatusWord's dot + text shape. The quiet Manage… stays
 * real in the row.
 */
export function TwoStepStatusSkeleton() {
  return (
    <span aria-hidden="true" className="flex min-w-0 items-center gap-2">
      <Skeleton circle className="size-2 shrink-0" />
      <SkeletonText size="label" width={64} />
    </span>
  );
}
