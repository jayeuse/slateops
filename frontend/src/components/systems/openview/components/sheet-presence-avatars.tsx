"use client";

import { PersonAvatar } from "@/components/person-avatar";
import { AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { personLineColor } from "@/lib/person-color";

import type { PresencePeer } from "../domain/sheet-presence";

// The sheet header's "who is here" (docs/specs/sheets.md PR1): an avatar for
// each other person with the sheet open now, ringed in their colour, the
// name on hover or focus. More than four collapse into "+N". Names and
// photos come from the person cards the page reads, never from the channel.

const SHOWN = 4;

export type PresencePerson = { name: string; avatarUrl: string | null };

// A 44px target below 1280px (D9, F9-N5).
const opener =
  "focus-visible:outline-ring relative inline-flex shrink-0 items-center justify-center rounded-full outline-offset-2 hover:z-10 focus-visible:z-10 focus-visible:outline-2 max-xl:min-h-11 max-xl:min-w-11 xl:size-6";

/** One avatar, ringed in the person's line color with a surface separation ring. */
function Ringed({
  peer,
  person,
}: {
  peer: PresencePeer;
  person: PresencePerson | undefined;
}) {
  return (
    <span
      className="relative inline-flex rounded-full"
      style={{
        boxShadow: "0 0 0 2px var(--background)",
      }}
    >
      <PersonAvatar
        id={peer.userId}
        name={person?.name ?? ""}
        avatarUrl={person?.avatarUrl ?? null}
        size={24}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          boxShadow: `inset 0 0 0 2px ${personLineColor(peer.userId)}`,
        }}
      />
    </span>
  );
}

export function SheetPresenceAvatars({
  peers,
  people,
}: {
  peers: PresencePeer[];
  /** Each peer's card, by id; a card not read yet reads as a person. */
  people: ReadonlyMap<string, PresencePerson>;
}) {
  if (peers.length === 0) return null;
  const names = peers.map(
    (peer) => people.get(peer.userId)?.name ?? "Someone on this sheet",
  );
  const rest = names.slice(SHOWN);
  return (
    <AvatarGroup
      size={24}
      interactive
      role="group"
      aria-label="On this sheet now"
      className="[--avatar-ring:var(--background)]"
    >
      {peers.slice(0, SHOWN).map((peer, index) => (
        <Tooltip key={peer.userId}>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={names[index]}
                className={opener}
              />
            }
          >
            <Ringed peer={peer} person={people.get(peer.userId)} />
          </TooltipTrigger>
          <TooltipContent>{names[index]}</TooltipContent>
        </Tooltip>
      ))}
      {rest.length > 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={`${rest.length} more: ${rest.join(", ")}`}
                className={opener}
              />
            }
          >
            <AvatarGroupCount size={24}>+{rest.length}</AvatarGroupCount>
          </TooltipTrigger>
          <TooltipContent>{rest.join(", ")}</TooltipContent>
        </Tooltip>
      ) : null}
    </AvatarGroup>
  );
}
