"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { useCopyText } from "@/lib/copy-text";
import { saveFile } from "@/lib/save-file";
import {
  RECOVERY_CODES_FILENAME,
  recoveryCodesFileText,
} from "./recovery-rules";

/**
 * One-time recovery codes card shown after the first verified device or after
 * generating new codes in Account settings. Codes live only in memory and are
 * marked `data-mfa-credential` so focus-loss concealment covers them like the
 * authenticator setup key.
 */
export function RecoveryCodesCard({
  codes,
  onDone,
}: {
  codes: readonly string[];
  onDone: () => void;
}) {
  const headingId = useId();
  const checkboxId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [saved, setSaved] = useState(false);
  const [copy, copyText] = useCopyText();

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  function downloadCodes() {
    saveFile(
      new Blob([recoveryCodesFileText(codes)], {
        type: "text/plain;charset=utf-8",
      }),
      RECOVERY_CODES_FILENAME,
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="space-y-1">
        <h3
          ref={headingRef}
          id={headingId}
          tabIndex={-1}
          className="text-base font-semibold outline-none"
        >
          Save your recovery codes
        </h3>
        <p className="text-muted-foreground text-sm">
          Each code works one time. Use one when you lose your device.
        </p>
      </div>

      <ul
        data-mfa-credential
        aria-label="Recovery codes"
        className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2"
      >
        {codes.map((code) => (
          <li
            key={code}
            className="border-border bg-muted/40 rounded-md border px-3 py-2 text-center"
          >
            <code className="font-mono text-sm tracking-wider tabular-nums select-all">
              {code}
            </code>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => copyText(codes.join("\n"))}
        >
          {copy === "copied" ? (
            <Check aria-hidden="true" />
          ) : (
            <Copy aria-hidden="true" />
          )}
          {copy === "copied" ? "Copied" : "Copy"}
        </Button>
        <Button type="button" variant="outline" onClick={downloadCodes}>
          <Download aria-hidden="true" />
          Download
        </Button>
      </div>
      <span role="status" className="sr-only">
        {copy === "copied" ? "Copied." : ""}
      </span>
      {copy === "failed" ? (
        <p role="alert" className="text-danger-text text-sm">
          Copy did not work. Select the codes and copy them yourself.
        </p>
      ) : null}

      <label
        htmlFor={checkboxId}
        className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
      >
        <Checkbox
          id={checkboxId}
          checked={saved}
          onCheckedChange={(checked) => setSaved(checked === true)}
        />
        <span>I saved these codes</span>
      </label>

      <DisabledReason
        stable
        reason={saved ? null : "Confirm that you saved these codes first."}
      >
        <Button
          type="button"
          disabled={!saved}
          onClick={() => {
            setSaved(false);
            onDone();
          }}
        >
          Continue
        </Button>
      </DisabledReason>
    </section>
  );
}
