# Contract fixtures (normative for waves W1-W3)

Rules P1/P2 (INTEGRATION-SPEC 2): the host and the PowerShell helper are the
single source of truth. The UI never invents a value a helper, the engine, or
install state owns. A JSON fixture under `app/contract/` defines each message
shape. Both sides read the same files. No other mock data exists.

## Naming

- `helper/<action>/<code>[.<case>].json`: exact helper result file text
  (`Write-HelperResult`, `Common.ps1:903-915`).
- `job/<job>/<engine-code>[.<case>].json`: `job-result` done envelope
  (`setup-helper.ps1:431-460`); plus `job/_waiting.json` and
  `job/_waiting.logon_failed.json`.
- `pipe/<job>/<code>[.<case>].json`: pipe output frames. Fake key
  `TEST-AAAA-...`; the PEM block holds `FAKE-CERTIFICATE-FOR-TESTS-ONLY`.
- `ipc/app.init/<case>.json`: host-built `app.init` value.
- `events/<event>/<case>.json`: host-to-UI event envelope (`v:1`).
- `flows/<flow>/<case>.json`: scripted flow (SPEC 2.3).

## Flow fixtures

One file per flow case. Ordered helper/job calls and their replies, plus the
exact host-to-UI messages the host must emit. `script` steps follow the order
of the spec section 5 tables (milestones 0-5, never decreasing). `emits`
entries use `$id` for the run flow ID and `$at` for host timestamps. The
install pipe input carries `"admin_password": "[held secret ...]"` as a key
placeholder: the real secret travels the pipe only and never appears here.

## How to add one

1. Copy the nearest fixture. Keep the envelope keys byte-for-byte.
2. Set `$source`: `recorded:<runner|pc>:<date>` for a capture from a real
   helper run, `derived:<file>:<line>` for a shape built from the producer.
3. Run `npx vitest run tests/contract.test.ts` in `app/ui` (and the C#
   `ContractSchemaTests` on Windows CI).

## Recorded vs derived

Every fixture here is `derived:` (no real captures yet). Replace a fixture
with a `recorded:` capture when a real helper run produces it, after checking
it against `packaging/engine/` for the engine field names marked unverified in
spec section 0 assumptions.
