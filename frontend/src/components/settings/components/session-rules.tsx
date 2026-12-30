"use client";

import { useQuery } from "@tanstack/react-query";

import type { SessionRules as SessionRuleValues } from "@/lib/auth-api";
import { getSessionRules } from "@/lib/auth-api";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { SkeletonText } from "@/components/ui/skeleton-parts";

/** The shortest readable unit: days, then hours, then minutes. */
export function sessionDurationWords(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** The plain read-only lines of the server's session rules. */
export function sessionRuleSentences(rules: SessionRuleValues): string[] {
  const sentences = [
    `You are signed out after ${sessionDurationWords(rules.quietMinutes)} without activity.`,
  ];
  if (rules.longestMinutes !== null)
    sentences.push(
      `A sign-in ends after ${sessionDurationWords(rules.longestMinutes)}.`,
    );
  if (rules.mostSessions !== null)
    sentences.push(
      `You can have ${rules.mostSessions} ${rules.mostSessions === 1 ? "sign-in" : "sign-ins"} at the same time.`,
    );
  return sentences;
}

/**
 * Session rules in Account settings (R16, A-3): cloud only, read-only lines
 * from the server's signed-in route. A failed read keeps its quiet Try again.
 */
export function SessionRules() {
  const rules = useQuery({
    queryKey: ["auth", "session-rules"],
    queryFn: ({ signal }) => getSessionRules(signal),
  });
  return (
    <LoadingRegion
      loading={rules.isPending}
      label="Loading session rules…"
      skeleton={
        <div aria-hidden="true" className="grid min-w-0 gap-2">
          <SkeletonText lines={2} seed={41} />
        </div>
      }
    >
      {rules.isError ? (
        <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-2 md:min-h-8">
          <span className="text-muted-foreground">
            Session rules could not be loaded.
          </span>
          <Button
            type="button"
            variant="ghost"
            aria-label="Try again: session rules"
            disabled={rules.isFetching}
            onClick={() => void rules.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : rules.data ? (
        <div className="grid min-w-0 gap-2">
          <ul className="grid min-w-0 gap-1">
            {sessionRuleSentences(rules.data).map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            These rules are the same for everyone.
          </p>
        </div>
      ) : null}
    </LoadingRegion>
  );
}
