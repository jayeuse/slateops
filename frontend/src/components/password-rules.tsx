"use client";

import { useEffect, useState } from "react";

import type { PasswordRules as PasswordRuleValues } from "@/lib/auth-api";
import { getPasswordRules } from "@/lib/auth-api";
import { passwordRuleStates, ruleStateText } from "@/lib/password-rules";

/**
 * Reads the public password rules once when enabled. A 404 or failed read
 * leaves null, so the page keeps its present text and behavior (A-2).
 */
export function usePasswordRules(enabled: boolean): PasswordRuleValues | null {
  const [rules, setRules] = useState<PasswordRuleValues | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let active = true;
    void getPasswordRules(controller.signal)
      .then((loaded) => {
        if (active) setRules(loaded);
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled]);
  return rules;
}

/**
 * The server's active password rules while the person types (A-1): one line
 * per rule with its state as text, never by color alone.
 */
export function PasswordRulesList({
  id,
  rules,
  password,
}: {
  id: string;
  rules: PasswordRuleValues;
  password: string;
}) {
  return (
    <ul id={id} className="text-muted-foreground grid min-w-0 gap-1 text-sm">
      {passwordRuleStates(rules, password).map((state) => (
        <li
          key={state.id}
          className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
        >
          <span>{state.label}</span>
          <span
            className={
              state.met
                ? "text-foreground text-xs"
                : "text-muted-foreground text-xs"
            }
          >
            <span className="sr-only">: </span>
            {ruleStateText(state.met)}
          </span>
        </li>
      ))}
    </ul>
  );
}
