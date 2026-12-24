"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelectOption } from "@/components/ui/native-select";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Choice, Toggle } from "../../shared/components/ui";
import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonText, skeletonWidth } from "@/components/ui/skeleton-parts";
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
    <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
      <section
        aria-label="Reports and removed messages"
        data-slot="tool-pane"
        className="xl:border-border flex min-w-0 flex-col gap-4 p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
      >
        <div className="flex flex-col">
          <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
            Message reports
          </h3>
          {[0, 1].map((index) => (
            <div
              key={index}
              className="border-border flex min-h-11 w-full flex-col justify-center gap-1 border-b py-2 xl:min-h-10"
            >
              <Skeleton
                className="h-4"
                width={skeletonWidth(11 + index, 0, 25, 45)}
              />
              <SkeletonText size="label" lines={1.6} seed={11 + index} />
            </div>
          ))}
        </div>
        <div className="flex flex-col">
          <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
            Recoverable messages
          </h3>
          {[0, 1].map((index) => (
            <div
              key={index}
              className="border-border flex min-h-11 w-full flex-col justify-center gap-1 border-b py-2 xl:min-h-10"
            >
              <Skeleton
                className="h-4"
                width={skeletonWidth(21 + index, 0, 30, 50)}
              />
              <SkeletonText size="label" lines={1.6} seed={21 + index} />
            </div>
          ))}
        </div>
      </section>
      <section
        aria-label="Posting and channel controls"
        data-slot="tool-pane"
        className="border-border flex min-w-0 flex-col gap-5 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
      >
        <FieldSet disabled className="flex flex-col gap-3">
          <FieldLegend className="text-sm font-semibold">
            Limit posting
          </FieldLegend>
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
              className="max-w-[120px]"
              value={restrictionHours}
              readOnly
            />
          </DisabledField>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline">
              Restrict posting
            </Button>
            <Button type="button" variant="outline">
              Clear restrictions
            </Button>
          </div>
        </FieldSet>
        <FieldSet disabled className="flex flex-col gap-3">
          <FieldLegend className="text-sm font-semibold">Channel</FieldLegend>
          <DisabledField label="Slow mode (seconds)">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="number"
                min={0}
                className="max-w-[120px]"
                value={0}
                readOnly
              />
              <Button type="button" variant="outline">
                Save slow mode
              </Button>
            </div>
          </DisabledField>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline">
              Lock channel
            </Button>
          </div>
        </FieldSet>
      </section>
    </div>
  );
}

export function CommsHistorySkeleton() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
      <section
        aria-label="Saved changes"
        data-slot="tool-pane"
        className="xl:border-border flex min-w-0 flex-col p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
      >
        <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
          Saved changes
        </h3>
        {[0, 1].map((index) => (
          <div
            key={index}
            className="border-border flex min-h-11 w-full items-center gap-3 border-b px-3 py-2 xl:min-h-10"
          >
            <Skeleton
              className="h-4"
              width={skeletonWidth(31 + index, 0, 35, 60)}
            />
            <SkeletonText size="caption" lines={1} seed={31 + index} />
          </div>
        ))}
      </section>
      <section
        aria-label="Change details"
        data-slot="tool-pane"
        className="border-border flex min-w-0 flex-col gap-4 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
      >
        <Skeleton className="h-4" width={skeletonWidth(41, 0, 30, 50)} />
        <SkeletonText size="label" lines={2.4} seed={42} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled>
            Preview restoration
          </Button>
        </div>
      </section>
    </div>
  );
}

export function CommsOutboxSkeleton() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
      <section
        aria-label="Waiting to send"
        data-slot="tool-pane"
        className="xl:border-border flex min-w-0 flex-col p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
      >
        <h3 data-slot="section-title" className="pb-2 text-sm font-semibold">
          Waiting to send
        </h3>
        {[0, 1].map((index) => (
          <div
            key={index}
            className="border-border flex min-h-11 w-full items-center gap-3 border-b px-3 py-2 xl:min-h-10"
          >
            <Skeleton
              className="h-4"
              width={skeletonWidth(51 + index, 0, 25, 40)}
            />
            <SkeletonText size="label" lines={1} seed={51 + index} />
          </div>
        ))}
      </section>
      <section
        aria-label="Scheduled message details"
        data-slot="tool-pane"
        className="border-border flex min-w-0 flex-col gap-4 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
      >
        <Skeleton className="h-4" width={skeletonWidth(55, 0, 20, 35)} />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-8 max-w-[220px]" />
      </section>
    </div>
  );
}

export function CommsMessageHistorySkeleton({
  currentMessage,
}: {
  currentMessage?: Message;
}) {
  return (
    <div className="flex flex-col">
      {[0, 1].map((index) => (
        <article
          key={index}
          className="border-border flex min-h-11 w-full flex-col justify-center gap-1 border-b py-2 xl:min-h-10"
        >
          <p className="text-sm font-semibold">Version {index + 1}</p>
          <Skeleton
            className="h-3"
            width={skeletonWidth(61 + index, 0, 30, 50)}
          />
          <SkeletonText size="label" lines={2.6} seed={61 + index} />
        </article>
      ))}
      {currentMessage && (
        <article className="border-border flex min-h-11 w-full flex-col justify-center gap-1 border-b py-2 xl:min-h-10">
          <p className="text-sm font-semibold">Current message</p>
          <p className="text-sm break-words whitespace-pre-wrap">
            {currentMessage.text}
          </p>
        </article>
      )}
    </div>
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
          <div className="bg-muted shadow-well rounded-container flex flex-col gap-1 border px-3 py-2">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="flex min-h-11 flex-wrap items-center gap-3 xl:min-h-8"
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
