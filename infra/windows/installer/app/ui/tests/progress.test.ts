import { describe, expect, it } from "vitest";
import {
  barMode,
  barPosition,
  barSecondsLeft,
  barTimeText,
  barWeights,
  bgWeight,
  checkStage,
  installKeyStage,
  parseProgressLine,
  readLastProgressLine,
  secondsText,
  stageName,
  updateKeyStage,
  weightAt,
  weightCount,
  weightSum,
} from "../src/progress";

describe("ParseProgressLine (Wizard.iss:2049-2093, SelfTest W14-D5)", () => {
  it("accepts the engine and helper shapes", () => {
    expect(parseProgressLine("progress install 8/13 provision start", false)).toEqual({
      job: "install",
      key: "provision",
      state: "start",
      number: 8,
      total: 13,
    });
    expect(parseProgressLine("progress smtp-test 1/2 send done", false)).toEqual({
      job: "smtp-test",
      key: "send",
      state: "done",
      number: 1,
      total: 2,
    });
    expect(parseProgressLine("progress check 12/30 c12 start", true)).toMatchObject({ key: "c12" });
  });
  it("drops every other stderr line", () => {
    expect(parseProgressLine("progress check 12/30 c12 start", false)).toBeNull();
    expect(parseProgressLine("progress install 8/13  provision start", false)).toBeNull();
    expect(parseProgressLine("progress install 8/13 provision started", false)).toBeNull();
    expect(parseProgressLine("progress Install 8/13 provision start", false)).toBeNull();
    expect(parseProgressLine("progress install 8 provision start", false)).toBeNull();
    expect(parseProgressLine("progress install 8/13 provision start extra", false)).toBeNull();
    expect(parseProgressLine("Traceback (most recent call last):", false)).toBeNull();
  });
});

describe("ReadProgressFile (Wizard.iss:2099-2128)", () => {
  it("takes the last complete line and ignores a partial tail", () => {
    const text =
      "progress install 1/13 release start\n" +
      "progress install 2/13 folders done\n" +
      "Traceback (most recent call last):\n" +
      "progress install 8/13 provision start\r\n" +
      "progress install 9/13 api st";
    expect(readLastProgressLine(text, false)).toEqual({
      job: "install",
      key: "provision",
      state: "start",
      number: 8,
      total: 13,
    });
  });
});

describe("weights", () => {
  it("indexes 1-based and sums ranges", () => {
    expect(weightAt("45|75|5", 2)).toBe(75);
    expect(weightAt("45|75|5", 4)).toBe(0);
    expect(weightCount("45|75|5")).toBe(3);
    expect(weightCount("")).toBe(0);
    expect(weightSum("45|75|5", 1, 1)).toBe(45);
    expect(weightSum("45|75|5", 2, 3)).toBe(80);
  });
  it("matches the Maintenance.iss tables", () => {
    expect(barWeights("prep")).toBe("45|75|5|0|0");
    expect(barWeights("repair")).toBe("5|10|10|10|5|60|10");
    expect(barWeights("restore")).toBe("10|20|60|2|15|60|10");
    expect(barWeights("update")).toBe("600|300|300|120");
    expect(barWeights("check")).toBe("60");
    expect(
      barWeights("install", ["service", "wslconfig", "import-distro", "start-boot", "receive", "prepare", "prefetch"]),
    ).toBe("120|30|10|60|60|540|30|330|60|15|10|120|30|15|180|120");
    expect(bgWeight("receive")).toBe(540);
    expect(bgWeight("unknown-step")).toBe(30);
  });
});

describe("BarPosition (Wizard.iss:1204-1237)", () => {
  it("fills by time share and caps a running stage at 900", () => {
    // Stage 1 of 45|75|5 at its full weight: fill caps at 900.
    expect(barPosition("45|75|5", 1, 45, 0, 0, 0, 0)).toBe(Math.floor(((0 * 1000 + 45 * 900) / 125)));
    // Zero weights: no bar.
    expect(barPosition("", 1, 10, 0, 0, 0, 0)).toBe(0);
  });
  it("takes the largest of time, key and byte shares and never passes 999", () => {
    const pos = barPosition("45|75|5", 2, 0, 5, 10, 0, 0);
    expect(pos).toBe(Math.floor(((45 * 1000 + 75 * 500) / 125)));
    expect(barPosition("45|75|5", 3, 10000, 0, 0, 0, 0)).toBeLessThanOrEqual(999);
  });
});

describe("BarSecondsLeft (Wizard.iss:1241-1252)", () => {
  it("adds the rest of the stage to the later stages", () => {
    expect(barSecondsLeft("45|75|5", 1, 10, 0, 0)).toBe(35 + 80);
    expect(barSecondsLeft("45|75|5", 1, 100, 0, 0)).toBe(80);
  });
});

describe("BarTimeText (Wizard.iss:1265-1300)", () => {
  it("names seconds, modes and the slow line", () => {
    expect(secondsText(61)).toBe("1:01");
    expect(secondsText(0)).toBe("0:00");
    expect(barMode("update")).toBe("left");
    expect(barMode("check")).toBe("usually1");
    expect(barMode("prep")).toBe("usually2");
    expect(barMode("repair")).toBe("sofar");
    const usually = barTimeText({ kind: "check", weights: "60", seconds: 41, stage: 3, stageSeconds: 20, mbDone: 0, mbTotal: 0, prevLeftShown: 0 });
    expect(usually.text).toBe("0:41 so far · Usually about 1 minute");
    const slow = barTimeText({ kind: "install", weights: "600|300", seconds: 700, stage: 1, stageSeconds: 700, mbDone: 0, mbTotal: 0, prevLeftShown: 0 });
    expect(slow.text).toBe("11:40 so far · This step takes longer than usual");
    const left = barTimeText({ kind: "install", weights: "600|300", seconds: 60, stage: 1, stageSeconds: 60, mbDone: 0, mbTotal: 0, prevLeftShown: 0 });
    expect(left.leftShown).toBeGreaterThan(0);
    // Minutes never go up within a wait.
    const capped = barTimeText({ kind: "install", weights: "600|300", seconds: 10, stage: 1, stageSeconds: 10, mbDone: 0, mbTotal: 0, prevLeftShown: 2 });
    expect(capped.leftShown).toBeLessThanOrEqual(2);
  });
});

describe("stage maps (Maintenance.iss)", () => {
  it("maps keys and helper numbers to stages", () => {
    expect(stageName("a|b|c", 2)).toBe("b");
    expect(checkStage(15)).toBe(3);
    expect(checkStage(16)).toBe(4);
    expect(installKeyStage("tls")).toBe(3);
    expect(installKeyStage("admin")).toBe(6);
    expect(installKeyStage("release")).toBe(1);
    expect(updateKeyStage("backup")).toBe(2);
    expect(updateKeyStage("switch")).toBe(4);
    expect(updateKeyStage("lock")).toBe(1);
  });
});
