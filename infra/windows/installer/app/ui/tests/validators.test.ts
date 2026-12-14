import { describe, expect, it } from "vitest";
import {
  allChars,
  backupTargetProblem,
  defaultSlug,
  defaultUser,
  labelFromName,
  orgNameProblem,
  passwordProblem,
  userFromName,
  validEmail,
  validLabel,
} from "../src/validators";

describe("ValidEmail (Wizard.iss:4317-4355, engine shape)", () => {
  it("accepts ordinary and plus-tagged addresses", () => {
    expect(validEmail("maria@example.com")).toBe(true);
    expect(validEmail("a.b+c@mail.example-school.org")).toBe(true);
  });
  it("refuses the SelfTest cases", () => {
    expect(validEmail("maria@example")).toBe(false);
    expect(validEmail("maria@-example.com")).toBe(false);
    expect(validEmail("maria@example-.com")).toBe(false);
    expect(validEmail("ma ria@example.com")).toBe(false);
    expect(validEmail("@example.com")).toBe(false);
    expect(validEmail("maria@example..com")).toBe(false);
  });
  it("enforces the length caps", () => {
    expect(validEmail(`${"a".repeat(64)}@example.com`)).toBe(true);
    expect(validEmail(`${"a".repeat(65)}@example.com`)).toBe(false);
    expect(validEmail(`a@${"b".repeat(250)}.com`)).toBe(false);
  });
});

describe("PasswordProblem (Wizard.iss:4387-4413, 12 code points to 72 UTF-8 bytes)", () => {
  it("matches the SelfTest vectors", () => {
    expect(passwordProblem("elevenchars")).toBe("s08_err_password");
    expect(passwordProblem("twelve chars")).toBe("");
    expect(passwordProblem("a".repeat(72))).toBe("");
    expect(passwordProblem("a".repeat(73))).toBe("s08_err_password");
    expect(passwordProblem("é".repeat(36))).toBe("");
    expect(passwordProblem("é".repeat(40))).toBe("s08_err_password_long");
    // Six emoji: six code points (surrogate pairs) but 24 bytes.
    expect(passwordProblem("😀".repeat(6))).toBe("s08_err_password");
    expect(passwordProblem("twelve\tchars!")).toBe("s08_err_password_chars");
  });
  it("counts a surrogate pair as one character and four bytes", () => {
    expect(passwordProblem(`${"a".repeat(8)}😀😀😀😀`)).toBe("");
    expect(passwordProblem(`${"a".repeat(60)}😀😀😀😀`)).toBe("s08_err_password_long");
  });
});

describe("ValidLabel and LabelFromName (Wizard.iss:777-809, 4434-4449)", () => {
  it("matches the SelfTest vectors", () => {
    expect(labelFromName("Riverside Learning Center for the Arts and Sciences")).toBe(
      "riverside-learning-center-for",
    );
    expect(labelFromName("2024")).toBe("org-2024");
    expect(labelFromName("")).toBe("organization");
    expect(validLabel("a1")).toBe(true);
    expect(validLabel("river--side")).toBe(false);
    expect(validLabel("-river")).toBe(false);
    expect(validLabel("12345")).toBe(false);
    expect(validLabel("a".repeat(64))).toBe(false);
  });
  it("keeps the default-slug rules", () => {
    expect(defaultSlug("Maria's Café  42")).toBe("maria-s-caf-42");
    expect(defaultSlug("")).toBe("organization");
  });
});

describe("UserFromName (Wizard.iss:4360-4381)", () => {
  it("matches the SelfTest vectors", () => {
    expect(userFromName("Maria Santos", "maria@example.com")).toBe("maria-santos");
    expect(userFromName("  ", "jo@example.com")).toBe("jo_");
    expect(userFromName("Al", "al@example.com")).toBe("al_");
  });
  it("keeps email case in the fallback and pads to three", () => {
    expect(defaultUser("Maria@Example.com")).toBe("Maria");
    expect(defaultUser("a@b.c")).toBe("a__");
  });
});

describe("org name (Copy.iss:211-212)", () => {
  it("requires a name of at most 100", () => {
    expect(orgNameProblem("")).toBe("s08_err_name");
    expect(orgNameProblem("a".repeat(100))).toBe("");
    expect(orgNameProblem("a".repeat(101))).toBe("s08_err_name_long");
  });
});

describe("allChars (Wizard.iss:2036-2044)", () => {
  it("rejects empty and foreign characters", () => {
    expect(allChars("", "ab")).toBe(false);
    expect(allChars("ab", "ab")).toBe(true);
    expect(allChars("abc", "ab")).toBe(false);
  });
});

describe("Get-BackupTargetProblem (Windows.ps1, Wizard.Tests W8-1)", () => {
  const cases: [string, string][] = [
    ["E:\\SlateOps-backups", ""],
    ["E:\\", "backup_target_invalid"],
    ["e:\\SlateOps-backups", "backup_target_invalid"],
    ["E:\\a\\b\\c\\d\\e\\f\\g\\h\\i", "backup_target_invalid"],
    ["E:\\CON", "backup_target_invalid"],
    ["E:\\name.", "backup_target_invalid"],
    ["E:\\..", "backup_target_invalid"],
    ["E:\\bad*name", "backup_target_invalid"],
    ["D:\\SlateOps", "backup_target_overlaps_data"],
    ["D:\\SlateOps\\backups", "backup_target_overlaps_data"],
    ["D:\\SlateOps-backups", ""],
  ];
  for (const [target, code] of cases) {
    it(`${target} -> ${code === "" ? "ok" : code}`, () => {
      expect(backupTargetProblem(target, "D:\\SlateOps")).toBe(code);
    });
  }
  it("catches a data folder inside the target", () => {
    expect(backupTargetProblem("D:\\Data", "D:\\Data\\SlateOps")).toBe("backup_target_overlaps_data");
  });
});
