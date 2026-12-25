"use client";

import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarImage,
  type AvatarSize,
  type AvatarStatus,
} from "@/components/ui/avatar";
import { personColorIndex } from "@/lib/person-color";
import { cn } from "@/lib/utils";
import { currentOrganizationId } from "@/lib/organization-context";

const AVATAR_PATH = /^\/api\/users\/[0-9a-f-]{36}\/avatar$/i;

/** Words shown where a name is missing: they give no letters and no color. */
const PLACEHOLDER_NAMES = new Set([
  "Author unavailable",
  "Former member",
  "Loading author…",
  "Person unavailable",
  "Unavailable person",
  "Unknown person",
]);

/** Up to two initials from a display name or username; "?" when none. */
export function personInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s._-]+/u)
    .filter(Boolean);
  const letters = (
    words.length > 1 ? [words[0], words[words.length - 1]] : [words[0] ?? ""]
  ).map((word) => Array.from(word)[0] ?? "");
  return letters.join("").toLocaleUpperCase() || "?";
}

/** A thumbnail (64 or 256 pixels) of an account avatar URL the server returned. */
export function avatarThumbnailUrl(
  avatarUrl: string | null | undefined,
  size: 64 | 256 = 64,
): string | undefined {
  if (!avatarUrl || !AVATAR_PATH.test(avatarUrl)) return undefined;
  const orgId = currentOrganizationId();
  return `${avatarUrl}?size=${size}${orgId ? `&org=${encodeURIComponent(orgId)}` : ""}`;
}

export function statusFromPresence(
  presence: string | undefined,
): AvatarStatus | undefined {
  if (presence === "Online") return "online";
  if (presence === "Away") return "away";
  if (presence === "Offline") return "offline";
  return undefined;
}

type PersonAvatarProps = {
  /** Account ID for the deterministic person color; null/undefined draws a neutral circle. */
  id: string | null | undefined;
  name: string;
  /** The account's `/api/users/{id}/avatar` URL, or null when it has none. */
  avatarUrl: string | null | undefined;
  /** An already-loaded private blob URL (for example on the person card or Account settings). */
  imageSrc?: string | null;
  /** Accessible description for `imageSrc`; omit for decorative avatars beside a name. */
  imageAlt?: string;
  size?: AvatarSize;
  /** Decorative status dot tone when the label is already shown nearby. */
  status?: AvatarStatus;
  /** Announced status label ("Online", "Away", "Offline") on the dot. */
  presence?: string;
  className?: string;
};

/**
 * The one component that draws a person: a circle colored by account ID with
 * first-and-last-word initials (or neutral "?" when ID or name is missing),
 * optional photo (256px from size 40 up), and optional status dot.
 */
export function PersonAvatar({
  id,
  name,
  avatarUrl,
  imageSrc,
  imageAlt,
  size = 24,
  status,
  presence,
  className,
}: PersonAvatarProps) {
  const accountId = id?.trim();
  const hasIdentity =
    Boolean(accountId) &&
    Boolean(name.trim()) &&
    !PLACEHOLDER_NAMES.has(name.trim());
  const color = hasIdentity && accountId ? personColorIndex(accountId) : null;
  const src =
    imageSrc !== undefined
      ? (imageSrc ?? undefined)
      : avatarThumbnailUrl(avatarUrl, size >= 40 ? 256 : 64);
  const dotStatus = status ?? statusFromPresence(presence);
  const hasAccessibleImage = Boolean(src && imageAlt);
  const announcePresence = Boolean(presence && dotStatus);

  return (
    <Avatar
      size={size}
      data-person-color={color ?? "neutral"}
      aria-hidden={hasAccessibleImage || announcePresence ? undefined : true}
      className={cn("shrink-0", className)}
    >
      {src ? <AvatarImage src={src} alt={imageAlt ?? ""} /> : null}
      <AvatarFallback
        aria-hidden={hasAccessibleImage || announcePresence ? true : undefined}
        style={
          color
            ? {
                backgroundColor: `var(--person-${color})`,
                color: `var(--person-${color}-ink)`,
              }
            : undefined
        }
      >
        {hasIdentity ? personInitials(name) : "?"}
      </AvatarFallback>
      {dotStatus ? (
        <AvatarBadge
          status={dotStatus}
          role={announcePresence ? "img" : undefined}
          aria-label={announcePresence ? presence : undefined}
          title={announcePresence ? presence : undefined}
          aria-hidden={announcePresence ? undefined : true}
        />
      ) : null}
    </Avatar>
  );
}
