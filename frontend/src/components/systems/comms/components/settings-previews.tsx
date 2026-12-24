"use client";
import { useId, useState } from "react";
import { ReadError } from "@/components/ui/read-error";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { SettingsRow } from "@/components/ui/settings-row";
import type { Channel } from "../domain/view-model";
import { LevelBadge } from "./member-level";
import { DepartmentList } from "./channel-scope";
import type { CommsSettings } from "../domain/configuration";
import { useCommsRead } from "../state/runtime";
import { complete } from "../state/workspace-view";

/**
 * A channel's readers with their level. Manager rows are the only rows with a
 * role to change: a reader can become a manager, a manager row can go back to
 * the reader's own level. Admins, department managers and the creator manage
 * by their role, so they have no action here.
 */
export function MembershipPreview({
  channel,
  saved,
  roles,
  onRoleChange,
}: {
  channel: Channel;
  saved: boolean;
  roles: Record<string, "member" | "manager">;
  onRoleChange: (userId: string, role: "member" | "manager") => void;
}) {
  const members = useCommsRead(
    `members:${saved ? channel.id : "new"}`,
    async (client, signal) =>
      saved
        ? {
            members: await complete((offset) =>
              client.listMembers(
                channel.id,
                { limit: 100, offset },
                { signal },
              ),
            ),
            viewer: await client.getCapabilities(channel.id, { signal }),
          }
        : null,
  );
  const [personId, setPersonId] = useState("");
  const personFieldId = useId();
  const roleFieldId = useId();
  const chosen =
    members.data?.members.find((member) => member.user_id === personId) ??
    members.data?.members[0];
  const person = useCommsRead(
    `membership:${saved ? channel.id : "new"}:${chosen?.user_id ?? ""}`,
    async (client, signal) =>
      saved && chosen && members.data?.viewer.capabilities.manageChannel.allowed
        ? client.checkPerson(channel.id, chosen.user_id, { signal })
        : null,
  );
  if (!saved)
    return (
      <p className="text-muted-foreground text-sm">
        Save this channel to see who can use it.
      </p>
    );
  const check = person.data;
  const source = check?.manager_source ?? null;
  const roleNote = !check
    ? ""
    : check.access_source.kind === "admin"
      ? "Admins manage every channel."
      : source === "creator"
        ? "Created this channel, so manages it."
        : source === "department_manager"
          ? "Manages this channel through a department role."
          : check.membership_role === "guest"
            ? "Guests can only read."
            : "";
  const roleChangeable =
    !!check &&
    !roleNote &&
    (source === "membership_manager" || check.conversation_level !== "manage");
  return (
    <section aria-label="Channel members" className="flex flex-col gap-4">
      {members.error && (
        <ReadError
          message="Members could not be loaded."
          reference={members.reference}
          onRetry={members.reload}
        />
      )}
      {members.status === "loading" && !members.data && (
        <p role="status" className="text-muted-foreground text-sm">
          Loading members…
        </p>
      )}
      {members.data?.members.length === 0 && (
        <p className="text-muted-foreground text-sm">
          No one can use this channel yet.
        </p>
      )}
      {!!members.data?.members.length && (
        <ul
          aria-label="People who can use this channel"
          className="bg-popover border-card-edge rounded-container divide-y overflow-hidden border shadow-xs"
        >
          {members.data.members.map((member) => (
            <li
              key={member.user_id}
              className="flex min-h-11 items-center gap-3 px-3 py-2 xl:min-h-8 xl:py-1"
            >
              <div className="flex min-w-0 flex-1 flex-col xl:flex-row xl:items-center xl:gap-3">
                <bdi className="min-w-0 truncate text-sm font-medium xl:w-[160px] xl:shrink-0">
                  {member.display_name}
                </bdi>
                <span className="text-muted-foreground min-w-0 flex-1 text-xs">
                  <DepartmentList
                    names={member.departments.map((item) => item.name)}
                  />
                </span>
              </div>
              <LevelBadge level={member.level} />
            </li>
          ))}
        </ul>
      )}
      {members.data?.viewer.capabilities.manageChannel.allowed &&
        members.data.members.length > 0 && (
          <Card
            aria-label="Channel managers"
            className="bg-popover w-full shadow-xs"
          >
            <CardHeader className="px-3 py-2">
              <CardTitle className="text-sm">Channel managers</CardTitle>
              <CardDescription className="text-xs">
                A manager can change this channel and its settings. Role changes
                save with this dialog.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 px-3 pt-0 pb-3">
              <SettingsRow label="Person" htmlFor={personFieldId}>
                <NativeSelect
                  id={personFieldId}
                  className="w-full"
                  value={chosen?.user_id ?? ""}
                  onChange={(event) => setPersonId(event.target.value)}
                >
                  {members.data.members.map((member) => (
                    <NativeSelectOption
                      key={member.user_id}
                      value={member.user_id}
                    >
                      {member.display_name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </SettingsRow>
              {person.error && (
                <ReadError
                  message="This person could not be checked."
                  reference={person.reference}
                  onRetry={person.reload}
                />
              )}
              {roleNote && (
                <p className="text-muted-foreground text-xs md:pl-[calc(var(--row-label,10rem)+1rem)]">
                  {roleNote}
                </p>
              )}
              {roleChangeable && chosen && (
                <SettingsRow label="Channel role" htmlFor={roleFieldId}>
                  <NativeSelect
                    id={roleFieldId}
                    className="w-full"
                    value={
                      roles[chosen.user_id] ??
                      (source === "membership_manager" ? "manager" : "member")
                    }
                    onChange={(event) =>
                      onRoleChange(
                        chosen.user_id,
                        event.target.value === "manager" ? "manager" : "member",
                      )
                    }
                  >
                    <NativeSelectOption value="member">
                      Not a manager
                    </NativeSelectOption>
                    <NativeSelectOption value="manager">
                      Manager
                    </NativeSelectOption>
                  </NativeSelect>
                </SettingsRow>
              )}
            </CardContent>
          </Card>
        )}
    </section>
  );
}

export function NotificationPreview({ settings }: { settings: CommsSettings }) {
  return (
    <Card
      aria-label="Notification preview"
      className="bg-popover w-full shadow-xs"
    >
      <CardHeader className="px-3 py-2">
        <CardTitle className="text-sm">Notification preview</CardTitle>
        <CardDescription className="text-xs">
          Desktop alerts show the kind of activity and, for channels, the
          channel name. They never show message text.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 px-3 pt-0 pb-3">
        <Alert className="py-2">
          {settings.notificationPreview
            ? "Mention in operations"
            : "New activity in OpenComms"}
        </Alert>
        <p className="text-muted-foreground text-xs">
          {settings.notificationSound
            ? "Sound preference on"
            : "Sound preference off"}{" "}
          ·{" "}
          {settings.notificationBadges
            ? "Badge preference on"
            : "Badge preference off"}{" "}
          · {settings.notificationMode}
        </p>
        {settings.quietHoursStart && (
          <p className="text-muted-foreground text-xs">
            Quiet hours: {settings.quietHoursStart}–{settings.quietHoursEnd}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
