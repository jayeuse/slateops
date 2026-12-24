"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SampleRecord } from "../../shared/data/sample-data";
import { recordContext } from "../domain/records";

export type RecordMention = {
  messageId: string;
  conversationName: string;
  author: string;
  text: string;
};

/** A linked record beside the conversation: its details, and where people
 *  talk about it. The record itself lives in OpenView. */
export function RecordPanel({
  record,
  mentions,
  onJump,
  onClose,
}: {
  record: SampleRecord;
  mentions: RecordMention[];
  onJump: (messageId: string) => void;
  onClose: () => void;
}) {
  const { module } = recordContext(record);
  const fields = (record.fields ?? []).filter((field) =>
    field.displayValue.trim(),
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:h-12">
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="text-muted-foreground size-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
        >
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <path d="M2 6.5h12M6.5 6.5v7" />
        </svg>
        <span className="text-sm font-semibold">Record</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto"
          aria-label="Close record"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 *:shrink-0">
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-xs">{module}</p>
          <h3 className="text-base leading-6 font-semibold">{record.title}</h3>
        </div>
        {fields.length ? (
          <dl className="bg-muted shadow-well border-card-edge rounded-container overflow-hidden border text-sm">
            {fields.map((field) => (
              <div
                key={field.id}
                className="grid grid-cols-[112px_minmax(0,1fr)] items-baseline gap-x-3 border-b px-3 py-1 last:border-b-0 xl:min-h-8"
              >
                <dt className="text-muted-foreground text-xs">{field.label}</dt>
                <dd
                  className="min-w-0 text-left text-sm break-words whitespace-pre-wrap"
                  dir="auto"
                >
                  {field.displayValue}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <section className="flex flex-col gap-1">
          <h4 className="text-muted-foreground text-xs font-semibold">
            Mentioned in
          </h4>
          {mentions.length ? (
            <ul aria-label="Mentioned in" className="flex flex-col">
              {mentions.map((mention) => (
                <li
                  key={mention.messageId}
                  className="border-b last:border-b-0"
                >
                  <button
                    type="button"
                    onClick={() => onJump(mention.messageId)}
                    className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11 w-full flex-col justify-center gap-0 px-2 py-1 text-left outline-none focus-visible:outline-2 xl:min-h-10"
                  >
                    <span className="truncate text-xs font-semibold">
                      {mention.conversationName} · {mention.author}
                    </span>
                    <span className="text-muted-foreground line-clamp-1 text-xs">
                      {mention.text}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-xs">
              No conversation links this record yet.
            </p>
          )}
        </section>
        <Button asChild className="self-start">
          <Link href={`/openview?record=${encodeURIComponent(record.id)}`}>
            Open in OpenView
          </Link>
        </Button>
      </div>
    </div>
  );
}
