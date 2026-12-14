"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelectOption } from "@/components/ui/native-select";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Choice, Toggle } from "../../shared/components/ui";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonText,
  SkeletonInput,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { DEFAULT_COMMS_PREFERENCES } from "../domain/configuration";
import type { Channel } from "../domain/view-model";
import type { Person } from "../../shared/data/sample-people";
import type { Message } from "../domain/view-model";

/**
 * Loading panels for the lazy Comms dialogs (tools, settings, editors).
 * Imported only from lazy chunks, never from the cold route. Every static
 * label, heading and description renders as the real string; controls render
 * real and disabled with the same initial values the live form starts from.
 * Skeleton bars appear only where fetched data (lists, values) will land.
 */

function DisabledField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      {children}
    </Field>
  );
}

export function CommsModerationSkeleton({
  channels,
  people,
  moderationChannel,
  restrictionHours,
}: {
  channels: Channel[];
  people: Person[];
  moderationChannel: string;
  restrictionHours: number;
}) {
  return (
    <>
      <h3 data-slot="section-title" className="font-medium">
        Message reports
      </h3>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="bg-popover rounded-concentric flex w-full flex-col gap-2 border p-4 shadow-xs"
        >
          <Skeleton
            className="h-4"
            width={skeletonWidth(11 + index, 0, 25, 45)}
          />
          <SkeletonText size="label" lines={1.6} seed={11 + index} />
        </div>
      ))}
      <h3 data-slot="section-title" className="font-medium">
        Recoverable messages
      </h3>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="bg-popover rounded-concentric flex w-full flex-col gap-2 border p-4 shadow-xs"
        >
          <Skeleton
            className="h-4"
            width={skeletonWidth(21 + index, 0, 30, 50)}
          />
          <SkeletonText size="label" lines={1.6} seed={21 + index} />
        </div>
      ))}
      <FieldSet
        disabled
        className="bg-popover rounded-container flex flex-col gap-3 border p-4 shadow-xs"
      >
        <FieldLegend className="px-1">Channel moderation</FieldLegend>
        <Choice
          label="Moderation channel"
          value={moderationChannel}
          onChange={() => undefined}
        >
          {channels.map((channel) => (
            <NativeSelectOption key={channel.id} value={channel.id}>
              #{channel.name}
            </NativeSelectOption>
          ))}
        </Choice>
        <Choice label="Restrict person" value="" onChange={() => undefined}>
          <NativeSelectOption value="">Select a person</NativeSelectOption>
          {people.map((person) => (
            <NativeSelectOption key={person.id} value={person.id}>
              {person.name}
            </NativeSelectOption>
          ))}
        </Choice>
        <DisabledField label="Restriction hours">
          <Input
            type="number"
            min={1}
            max={8760}
            value={restrictionHours}
            readOnly
          />
        </DisabledField>
        <DisabledField label="Slow mode (seconds)">
          <Input type="number" min={0} value={0} readOnly />
        </DisabledField>
        <Button type="button" variant="outline">
          Save slow mode
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline">
            Restrict posting
          </Button>
          <Button type="button" variant="outline">
            Clear restrictions
          </Button>
          <Button type="button" variant="outline">
            Lock channel
          </Button>
        </div>
      </FieldSet>
    </>
  );
}

export function CommsHistorySkeleton() {
  return (
    <>
      <Choice
        label="Change to restore"
        value=""
        disabled
        onChange={() => undefined}
      >
        <NativeSelectOption value="">Select a saved change</NativeSelectOption>
      </Choice>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="bg-popover rounded-concentric flex w-full flex-col gap-2 border p-4 shadow-xs"
        >
          <Skeleton
            className="h-4"
            width={skeletonWidth(31 + index, 0, 35, 60)}
          />
          <SkeletonText size="caption" lines={1.6} seed={31 + index} />
          <SkeletonText size="label" lines={2.4} seed={41 + index} />
        </div>
      ))}
      <Button type="button" variant="outline" disabled>
        Preview restoration
      </Button>
    </>
  );
}

export function CommsOutboxSkeleton() {
  return (
    <>
      <p className="text-muted-foreground text-sm">
        Scheduled messages send at their time. Send message now sends one at
        once.
      </p>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="bg-popover rounded-concentric flex w-full flex-col gap-2 border p-4 shadow-xs"
        >
          <p className="text-sm font-semibold">Scheduled message</p>
          <Skeleton
            className="h-3"
            width={skeletonWidth(51 + index, 0, 40, 65)}
          />
          <SkeletonText size="label" lines={1.6} seed={51 + index} />
        </div>
      ))}
    </>
  );
}

export function CommsMessageHistorySkeleton({
  currentMessage,
}: {
  currentMessage?: Message;
}) {
  return (
    <>
      {[0, 1].map((index) => (
        <div
          key={index}
          role="article"
          className="bg-popover rounded-concentric flex w-full flex-col gap-2 border p-4 shadow-xs"
        >
          <p className="text-sm font-semibold">Version {index + 1}</p>
          <Skeleton
            className="h-3"
            width={skeletonWidth(61 + index, 0, 30, 50)}
          />
          <SkeletonText size="label" lines={2.6} seed={61 + index} />
        </div>
      ))}
      {currentMessage && (
        <div
          role="article"
          className="bg-popover rounded-concentric flex w-full flex-col gap-2 border p-4 shadow-xs"
        >
          <p className="text-sm font-semibold">Current message</p>
          <p className="break-words whitespace-pre-wrap">
            {currentMessage.text}
          </p>
        </div>
      )}
    </>
  );
}

const APPEARANCE_CONTROLS = [
  {
    key: "density",
    label: "Message density",
    options: [
      ["comfortable", "Comfortable"],
      ["compact", "Compact"],
    ],
  },
  {
    key: "textSize",
    label: "Text size",
    options: [
      ["small", "Small"],
      ["medium", "Medium"],
      ["large", "Large"],
    ],
  },
  {
    key: "timestamps",
    label: "Timestamps",
    options: [
      ["time", "Time only"],
      ["full", "Date and time"],
      ["none", "Hidden"],
    ],
  },
] as const;

const APPEARANCE_TOGGLES = [
  { key: "groupMessages", label: "Group consecutive messages" },
  { key: "avatars", label: "Show avatars" },
  { key: "previews", label: "Show message previews" },
] as const;

export function CommsAppearanceSkeleton() {
  const defaults = DEFAULT_COMMS_PREFERENCES;
  return (
    <FieldSet disabled>
      {APPEARANCE_CONTROLS.map((control) => (
        <Choice
          key={control.key}
          label={control.label}
          value={String(defaults[control.key])}
          onChange={() => undefined}
        >
          {control.options.map(([id, label]) => (
            <NativeSelectOption key={id} value={id}>
              {label}
            </NativeSelectOption>
          ))}
        </Choice>
      ))}
      {APPEARANCE_TOGGLES.map((control) => (
        <Toggle
          key={control.key}
          control="switch"
          label={control.label}
          checked={Boolean(defaults[control.key])}
          onCheckedChange={() => undefined}
        />
      ))}
    </FieldSet>
  );
}

export function CommsAccessSkeleton() {
  return (
    <>
      <h3 className="text-sm font-semibold">Access</h3>
      <p className="text-muted-foreground mt-1 text-xs">
        See who can use it and what people can do.
      </p>
      {["Organization channels", "Department channels"].map((group, gi) => (
        <section key={group} aria-label={group} className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">{group}</h4>
          <div className="bg-muted shadow-well rounded-container flex flex-col gap-2 border p-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="flex min-h-11 flex-wrap items-center gap-3"
              >
                <Skeleton
                  className="h-4"
                  width={skeletonWidth(71 + gi * 3 + index, 0, 20, 35)}
                />
                <span className="ml-auto">
                  <Skeleton
                    className="h-4"
                    width={skeletonWidth(74 + gi * 3 + index, 0, 14, 24)}
                  />
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
      <Button type="button" variant="outline" disabled className="self-start">
        Check one person
      </Button>
    </>
  );
}

export function CommsEditorSkeleton({
  kind,
}: {
  kind: "channel" | "category";
}) {
  const nameLabel = kind === "channel" ? "Channel name" : "Category name";
  return (
    <FieldSet disabled className="flex flex-col gap-4">
      <DisabledField label={nameLabel}>
        <SkeletonInput width="55%" />
      </DisabledField>
      {kind === "channel" && (
        <DisabledField label="Department">
          <SkeletonInput width="40%" />
        </DisabledField>
      )}
      <DisabledField label="Category">
        <SkeletonInput width="45%" />
      </DisabledField>
      {kind === "channel" && (
        <DisabledField label="Channel topic">
          <Textarea
            disabled
            rows={3}
            aria-label="Channel topic"
            className="resize-y"
          />
        </DisabledField>
      )}
    </FieldSet>
  );
}
