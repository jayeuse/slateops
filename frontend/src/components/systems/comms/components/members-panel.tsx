import type { Role } from "../../shared/data/sample-people";
import { useState } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import {
  presenceLabel,
  type PersonView,
  type Presence,
} from "../domain/view-model";
import { Avatar } from "./floating";
import { PersonLink } from "./person-link";
import { Action } from "../../shared/components/ui";
import type { Member } from "../contract/types";
import { LevelBadge } from "./member-level";

export function MembersPanel({
  members,
  roles,
  levels,
  presence,
  showAvatars = true,
  onClose,
  onDirect,
}: {
  members: PersonView[];
  roles: Role[];
  /** A channel's level per reader; direct and group messages have none to show. */
  levels?: Record<string, Member["level"]>;
  viewerId: string;
  viewerPresence: string;
  presence: Presence;
  /** The personal Show avatars preference hides member faces too. */
  showAvatars?: boolean;
  onClose: () => void;
  onDirect: (name: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [personCard, setPersonCard] = useState<string | null>(null);
  const filtered = members.filter((person) =>
    person.name.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <section
      role="region"
      aria-label="Members with access"
      className="flex flex-col"
    >
      <div className="flex h-14 shrink-0 items-center justify-between border-b px-3 sm:h-12">
        <h3 data-slot="section-title" className="text-sm font-semibold">
          Members{" "}
          <span className="text-muted-foreground font-normal">
            {members.length}
          </span>
        </h3>
        <Action
          size="icon"
          variant="ghost"
          aria-label="Close members"
          onClick={onClose}
        >
          <X className="size-4" />
        </Action>
      </div>
      <div className="flex flex-col gap-3 p-3">
        <Input
          aria-label="Search members"
          placeholder="Find a member"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {(["Online", "Away", "Offline"] as const).map((status) => {
          const group = filtered.filter(
            (person) => presenceLabel(presence, person.id) === status,
          );
          if (!group.length) return null;
          return (
            <section key={status} aria-label={`${status} members`}>
              <h4 className="text-muted-foreground mb-1 text-xs font-semibold">
                {status}
                <span aria-hidden="true"> — {group.length}</span>
              </h4>
              <div className="flex flex-col">
                {group.map((person) => (
                  <div
                    key={person.id}
                    className="hover:bg-tint-hover flex min-h-11 items-center gap-2 rounded-[var(--radius)] px-2 xl:min-h-8"
                  >
                    <PersonLink
                      person={person}
                      open={personCard === person.id}
                      onOpenChange={(open) =>
                        setPersonCard(open ? person.id : null)
                      }
                      roleName={
                        roles.find((role) => role.id === person.role)?.name ??
                        "Unassigned"
                      }
                      presence={presenceLabel(presence, person.id)}
                      onMessage={onDirect}
                      showAvatar={showAvatars}
                      className={cn(
                        "text-foreground min-h-11 min-w-0 flex-1 gap-2 px-0 text-sm font-medium xl:min-h-8 [&>span:last-child]:truncate",
                        status === "Offline" && "text-muted-foreground",
                      )}
                    >
                      {showAvatars ? (
                        <Avatar
                          id={person.id}
                          avatarUrl={person.avatarUrl}
                          size={24}
                          name={person.name}
                          presence={presenceLabel(presence, person.id)}
                        />
                      ) : null}
                      <span className="min-w-0 truncate">
                        <bdi>{person.name}</bdi>
                      </span>
                    </PersonLink>
                    {levels?.[person.id] && (
                      <LevelBadge level={levels[person.id]} />
                    )}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
        {!filtered.length && (
          <Empty className="p-3">
            <EmptyDescription>No members match.</EmptyDescription>
          </Empty>
        )}
      </div>
    </section>
  );
}
