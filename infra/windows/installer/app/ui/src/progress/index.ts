// Progress-model ports from Wizard.iss (Bar* family, 1133-1362) and
// Maintenance.iss (WaitStage, key stages, BgWeight, BarWeights). Pure
// functions only; the ticking/monotonic state (BarHigh, BarLeftShown) lives
// in the useProgress hook next to the component.

import { msg } from "../copy";

/** SecondsText (Wizard.iss:1146-1151): m:ss. */
export function secondsText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = Math.floor(s / 60);
  const ss = String(s % 60).padStart(2, "0");
  return `${String(mm)}:${ss}`;
}

export function weightAt(weights: string, index: number): number {
  const parts = weights === "" ? [] : weights.split("|");
  const raw = parts[index - 1];
  const n = Number.parseInt(typeof raw === "string" ? raw : "", 10);
  return Number.isFinite(n) ? n : 0;
}

export function weightCount(weights: string): number {
  if (weights === "") return 0;
  return weights.split("|").length;
}

export function weightSum(weights: string, first: number, last: number): number {
  let total = 0;
  for (let i = first; i <= last; i += 1) total += weightAt(weights, i);
  return total;
}

/**
 * BarPosition (Wizard.iss:1204-1237): 0..999 while running (1000 only at the
 * end, set by the caller). The running stage's fill is the largest of its
 * time, key and byte shares, at most 0.9.
 */
export function barPosition(
  weights: string,
  stage: number,
  stageSeconds: number,
  keyDone: number,
  keyTotal: number,
  mbDone: number,
  mbTotal: number,
): number {
  const all = weightSum(weights, 1, weightCount(weights));
  if (all <= 0) return 0;
  const w = weightAt(weights, stage);
  let fill = 0;
  if (w > 0) {
    fill = Math.floor((stageSeconds * 1000) / w);
    if (keyTotal > 0) fill = Math.max(fill, Math.floor((keyDone * 1000) / keyTotal));
    if (mbTotal > 0) fill = Math.max(fill, Math.floor((mbDone * 1000) / mbTotal));
    if (fill > 900) fill = 900;
    if (fill < 0) fill = 0;
  }
  const pos = Math.floor((weightSum(weights, 1, stage - 1) * 1000 + w * fill) / all);
  return Math.min(pos, 999);
}

/**
 * BarSecondsLeft (Wizard.iss:1241-1252): the rest of the running stage plus
 * the stages not started.
 */
export function barSecondsLeft(
  weights: string,
  stage: number,
  stageSeconds: number,
  mbDone: number,
  mbTotal: number,
): number {
  const w = weightAt(weights, stage);
  let rest: number;
  if (mbTotal > 0) rest = Math.floor((w * (mbTotal - mbDone)) / mbTotal);
  else rest = w - stageSeconds;
  if (rest < 0) rest = 0;
  return rest + weightSum(weights, stage + 1, weightCount(weights));
}

/** BarMode (Wizard.iss:1257-1263). */
export function barMode(kind: string): "left" | "usually1" | "usually2" | "sofar" {
  if (kind === "install" || kind === "update") return "left";
  if (kind === "check") return "usually1";
  if (kind === "prep") return "usually2";
  return "sofar";
}

export interface TimeTextInput {
  kind: string;
  weights: string;
  seconds: number;
  /** 1-based running stage. */
  stage: number;
  stageSeconds: number;
  mbDone: number;
  /** Non-zero when a byte-counted copy is running. */
  mbTotal: number;
  /** Previous minutes-left display; minutes never go up within a wait. */
  prevLeftShown: number;
}

export interface TimeTextOutput {
  text: string;
  leftShown: number;
}

/**
 * BarTimeText (Wizard.iss:1265-1300). Waiting with no progress shows the time
 * only.
 */
export function barTimeText(input: TimeTextInput): TimeTextOutput {
  const soFar = msg("wait_so_far", secondsText(input.seconds));
  const mode = barMode(input.kind);
  if (mode === "usually1") return { text: msg("wait_join", soFar, msg("wait_usually_1")), leftShown: 0 };
  if (mode === "usually2")
    return { text: msg("wait_join", soFar, msg("wait_usually", "2")), leftShown: 0 };
  if (mode !== "left") return { text: soFar, leftShown: 0 };
  const stageWeight = weightAt(input.weights, input.stage);
  if (stageWeight > 0 && input.stageSeconds > stageWeight && input.mbTotal === 0) {
    return { text: msg("wait_join", soFar, msg("wait_longer")), leftShown: input.prevLeftShown };
  }
  let minutes = Math.floor(
    (barSecondsLeft(input.weights, input.stage, input.stageSeconds, input.mbDone, input.mbTotal) + 59) / 60,
  );
  if (minutes < 1) minutes = 1;
  if (input.prevLeftShown > 0 && minutes > input.prevLeftShown) minutes = input.prevLeftShown;
  const right = minutes === 1 ? msg("wait_left_1") : msg("wait_left", String(minutes));
  return { text: msg("wait_join", soFar, right), leftShown: minutes };
}

export interface ProgressLine {
  job: string;
  key: string;
  state: "start" | "done";
  number: number;
  total: number;
}

const ENGINE_JOB = /^[a-z-]+$/;
const COUNT_PART = /^[0-9]+$/;

/**
 * ParseProgressLine (Wizard.iss:2049-2093): only the exact engine/helper line
 * shape passes. Fields split on single spaces; anything else is dropped.
 */
export function parseProgressLine(line: string, helper: boolean): ProgressLine | null {
  const parts: string[] = [];
  let rest = line;
  while (parts.length < 6) {
    const cut = rest.indexOf(" ");
    if (cut < 0) {
      parts.push(rest);
      break;
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut + 1);
  }
  if (parts.length !== 5 || parts[0] !== "progress") return null;
  const job = parts[1] ?? "";
  const count = parts[2] ?? "";
  const key = parts[3] ?? "";
  const state = parts[4] ?? "";
  if (!ENGINE_JOB.test(job)) return null;
  const slash = count.indexOf("/");
  if (slash < 0) return null;
  const left = count.slice(0, slash);
  const right = count.slice(slash + 1);
  if (!COUNT_PART.test(left) || !COUNT_PART.test(right)) return null;
  const keyPattern = helper ? /^[a-z_0-9]+$/ : /^[a-z_]+$/;
  if (!keyPattern.test(key)) return null;
  if (state !== "start" && state !== "done") return null;
  return { job, key, state, number: Number.parseInt(left, 10), total: Number.parseInt(right, 10) };
}

/**
 * ReadProgressFile (Wizard.iss:2099-2128): the last complete progress line of
 * the text wins; a line still being written (no line break yet) never counts.
 * Only the last 8 KB are read.
 */
export function readLastProgressLine(text: string, helper: boolean): ProgressLine | null {
  const tail = text.length > 8192 ? text.slice(text.length - 8192) : text;
  let current: ProgressLine | null = null;
  let start = 0;
  for (;;) {
    const stop = tail.indexOf("\n", start);
    if (stop < 0) break;
    let line = tail.slice(start, stop);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    const parsed = parseProgressLine(line, helper);
    if (parsed !== null) current = parsed;
    start = stop + 1;
  }
  return current;
}

/** Split a "|" stage line (Copy.iss stage lists) into stage names. */
export function stageList(joined: string): string[] {
  return joined.split("|");
}

/** StageName (Maintenance.iss:1959-1974). */
export function stageName(stages: string, index: number): string {
  let rest = stages;
  for (let i = 2; i <= index; i += 1) {
    const cut = rest.indexOf("|");
    if (cut < 0) return rest;
    rest = rest.slice(cut + 1);
  }
  const cut = rest.indexOf("|");
  return cut < 0 ? rest : rest.slice(0, cut);
}

/** CheckStage (Maintenance.iss:1950-1957): 27 checks in 4 stages. */
export function checkStage(n: number): number {
  if (n <= 6) return 1;
  if (n <= 8) return 2;
  if (n <= 15) return 3;
  return 4;
}

/** InstallKeyStage (Maintenance.iss:1931-1940). */
export function installKeyStage(key: string): number {
  if (key === "folders" || key === "secrets" || key === "env") return 2;
  if (key === "tls") return 3;
  if (key === "providers" || key === "provision") return 4;
  if (key === "api" || key === "caddy") return 5;
  if (key === "admin") return 6;
  if (key === "backup" || key === "finish") return 7;
  return 1;
}

/** UpdateKeyStage (Maintenance.iss:1942-1948). */
export function updateKeyStage(key: string): number {
  if (key === "backup") return 2;
  if (key === "env" || key === "providers" || key === "health" || key === "provision") return 3;
  if (key === "api" || key === "caddy" || key === "switch") return 4;
  return 1;
}

/** BgWeight (Maintenance.iss:2171-2184). */
export function bgWeight(name: string): number {
  switch (name) {
    case "service":
      return 30;
    case "wslconfig":
      return 10;
    case "import-distro":
      return 60;
    case "restore-kept":
      return 120;
    case "import-kept":
      return 60;
    case "start-boot":
      return 60;
    case "kept-status":
      return 30;
    case "receive":
      return 540;
    case "prepare":
      return 30;
    case "prefetch":
      return 330;
    default:
      return 30;
  }
}

/** BarWeights (Maintenance.iss:2186-2210). */
export function barWeights(kind: string, bgSteps: string[] = []): string {
  if (kind === "install") {
    return ["120", ...bgSteps.map((n) => String(bgWeight(n))), "60", "15", "10", "120", "30", "15", "180", "120"].join("|");
  }
  switch (kind) {
    case "prep":
      return "45|75|5|0|0";
    case "remove":
      return "5|15|60|60|40";
    case "repair":
      return "5|10|10|10|5|60|10";
    case "restore":
      return "10|20|60|2|15|60|10";
    case "update":
      return "600|300|300|120";
    case "rollback":
      return "210";
    case "report":
      return "10|90|15|5";
    case "mail":
      return "3|3|20|60";
    case "m03":
      return "5|10|30|30";
    case "uninstall":
      return "20|60|30";
    case "check":
    case "recheck":
      return "60";
    case "key":
      return "30";
    default:
      return "";
  }
}
