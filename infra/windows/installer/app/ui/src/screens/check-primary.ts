// S02 check screen: the primary button and the shell busy flag while the
// check job runs. Kept pure (labels in, props out) so the ordering rule is
// unit-testable: while running, the reason is the checking line, never the
// verdict line.

export interface CheckPrimaryInput {
  running: boolean;
  verdict: string;
  verdictLine: string;
  checkingLine: string;
  nextLabel: string;
  checkAgainLabel: string;
  busy: boolean;
}

export interface CheckPrimary {
  label: string;
  disabled: boolean;
  disabledReason: string | undefined;
  pending: boolean;
}

export function checkPrimary(input: CheckPrimaryInput): CheckPrimary {
  const { running, verdict, verdictLine, checkingLine, nextLabel, checkAgainLabel, busy } = input;
  return {
    label: verdict === "ready" ? nextLabel : checkAgainLabel,
    disabled: verdict !== "ready" || running,
    disabledReason: running ? checkingLine : verdict !== "ready" ? verdictLine : undefined,
    pending: busy,
  };
}

/** The busy-screen rule applies for the whole check job window. */
export function checkShellBusy(running: boolean, busy: boolean): boolean {
  return running || busy;
}
