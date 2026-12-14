// Validation ports. Every rule mirrors the Pascal in
// infra/windows/installer/wizard/Wizard.iss exactly (same limits, same
// outcomes); Pascal `String` indexing counts UTF-16 code units, so this file
// iterates UTF-16 code units too. Returns copy keys from Copy.iss, or ''.

/** Pascal AllChars: every character of S is in Allowed (empty never passes). */
export function allChars(s: string, allowed: string): boolean {
  if (s === "") return false;
  for (const ch of s) {
    if (!allowed.includes(ch)) return false;
  }
  return true;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";

/**
 * ValidEmail (Wizard.iss:4317-4355): local part 1..64 chars with nothing at
 * or below space, total at most 254; domain of letter/digit/hyphen labels
 * with at least one dot, no label starting or ending with a hyphen, labels at
 * most 63 chars.
 */
export function validEmail(s: string): boolean {
  const at = s.indexOf("@");
  // Pascal Pos is 1-based: (At < 2) means no char before @; (At > 65) caps
  // the local part at 64.
  if (at < 1 || at > 64 || s.length > 254) return false;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  if (domain === "" || domain.length > 253) return false;
  for (let i = 0; i < local.length; i += 1) {
    const code = local.charCodeAt(i);
    if (code <= 32) return false;
  }
  let dots = 0;
  let labelLen = 0;
  for (let i = 0; i < domain.length; i += 1) {
    const c = domain[i] ?? "";
    if (c === ".") {
      if (labelLen === 0 || domain[i - 1] === "-") return false;
      dots += 1;
      labelLen = 0;
    } else if (`${LETTERS}${DIGITS}`.includes(c.toLowerCase())) {
      labelLen += 1;
    } else if (c === "-" && labelLen > 0) {
      labelLen += 1;
    } else {
      return false;
    }
    if (labelLen > 63) return false;
  }
  return dots > 0 && labelLen > 0 && !domain.endsWith("-");
}

/**
 * PasswordProblem (Wizard.iss:4387-4413): at least 12 code points and at most
 * 72 UTF-8 bytes, no control characters. A surrogate pair is one character
 * and 4 bytes. Returns the copy key of the error, or ''.
 */
export function passwordProblem(s: string): string {
  let problem = "";
  let chars = 0;
  let bytes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code < 32 || (code >= 127 && code <= 159)) {
      problem = "s08_err_password_chars";
    }
    // A low surrogate belongs to the pair its high surrogate counted.
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    chars += 1;
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) bytes += 4;
    else bytes += 3;
  }
  if (problem !== "") return problem;
  if (chars < 12 || chars > 72) return "s08_err_password";
  if (bytes > 72) return "s08_err_password_long";
  return "";
}

/**
 * ValidLabel (Wizard.iss:780-809): 1..63 lowercase letters/digits in groups
 * split by single hyphens; never all digits.
 */
export function validLabel(s: string): boolean {
  if (s.length < 1 || s.length > 63) return false;
  let hasLetter = false;
  let prev = "-";
  for (const c of s) {
    if (c === "-") {
      if (prev === "-") return false;
    } else if (LETTERS.includes(c)) {
      hasLetter = true;
    } else if (!DIGITS.includes(c)) {
      return false;
    }
    prev = c;
  }
  if (prev === "-") return false;
  if (!hasLetter) return false;
  return true;
}

/** DefaultSlug (Wizard.iss:4293-4312). */
export function defaultSlug(name: string): string {
  let out = "";
  for (const raw of name) {
    const c = raw.toLowerCase();
    if (`${LETTERS}${DIGITS}`.includes(c)) out += c;
    else if (out !== "" && !out.endsWith("-")) out += "-";
  }
  while (out.endsWith("-")) out = out.slice(0, -1);
  if (out === "") out = "organization";
  return out.slice(0, 100);
}

/**
 * LabelFromName (Wizard.iss:4436-4449): the default label cut at 30
 * characters, with "org-" before a digits-only name.
 */
export function labelFromName(name: string): string {
  let slug = defaultSlug(name.trim());
  if (slug.length > 30) {
    slug = slug.slice(0, 30);
    while (slug.endsWith("-")) slug = slug.slice(0, -1);
  }
  if (slug !== "" && !validLabel(slug)) slug = `org-${slug}`.slice(0, 30);
  if (!validLabel(slug)) slug = "slate-operations";
  return slug;
}

/** DefaultUser (Wizard.iss:4275-4291): filtered local part, padded to 3. */
export function defaultUser(email: string): string {
  const at = email.indexOf("@");
  const local = at < 0 ? email : email.slice(0, at);
  let out = "";
  for (const c of local) {
    if (`${LETTERS}${DIGITS}_-`.includes(c.toLowerCase())) out += c;
  }
  while (out.length < 3) out += "_";
  return out.slice(0, 100);
}

/**
 * UserFromName (Wizard.iss:4360-4381): letters/digits lowercased, every other
 * run one hyphen; the email address fills an empty name; padded to 3.
 */
export function userFromName(name: string, email: string): string {
  let out = "";
  for (const raw of name) {
    const c = raw.toLowerCase();
    if (`${LETTERS}${DIGITS}`.includes(c)) out += c;
    else if (out !== "" && !out.endsWith("-")) out += "-";
  }
  while (out.endsWith("-")) out = out.slice(0, -1);
  if (out === "") out = defaultUser(email);
  while (out.length < 3) out += "_";
  return out.slice(0, 100);
}

/** S08 organization name rule (Copy.iss:211-212): required, at most 100. */
export function orgNameProblem(name: string): string {
  if (name === "") return "s08_err_name";
  if (name.length > 100) return "s08_err_name_long";
  return "";
}

const BACKUP_DEVICES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  ...Array.from({ length: 10 }, (_, i) => `COM${String(i)}`),
  ...Array.from({ length: 10 }, (_, i) => `LPT${String(i)}`),
]);

/**
 * Test-BackupTarget (Windows.ps1:1142-1157): an uppercase drive letter, then
 * 1..8 folder names; never a drive root.
 */
export function testBackupTarget(target: string): boolean {
  if (target === "" || target.length > 200) return false;
  const m = /^([A-Z]):\\(.+)$/.exec(target);
  if (m === null) return false;
  const rest = m[2] ?? "";
  const names = rest.split("\\");
  if (names.length > 8) return false;
  for (const name of names) {
    if (!/^[A-Za-z0-9 ._-]{1,200}$/.test(name)) return false;
    if (name === "." || name === ".." || name.endsWith(".") || name.endsWith(" ")) return false;
    const base = name.split(".")[0]?.replace(/ +$/, "").toUpperCase() ?? "";
    if (BACKUP_DEVICES.has(base)) return false;
  }
  return true;
}

/**
 * Get-BackupTargetProblem (Windows.ps1:1159-1170): '' or the refusal code.
 */
export function backupTargetProblem(target: string, dataRoot: string): string {
  if (!testBackupTarget(target)) return "backup_target_invalid";
  if (dataRoot !== "") {
    const t = `${target.replace(/\\+$/, "")}\\`.toLowerCase();
    const d = `${dataRoot.replace(/\\+$/, "")}\\`.toLowerCase();
    if (t.startsWith(d) || d.startsWith(t)) return "backup_target_overlaps_data";
  }
  return "";
}
