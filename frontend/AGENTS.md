<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Frontend Engineering Rules

## Components

- About 500 lines is a review signal, not a limit. Extract a module only to separate a real responsibility, never to shorten a file. During extraction, preserve component keys, provider placement, mount behavior, effect cleanup, and existing contracts.
- Keep one owner for each draft, selection, pending operation, subscription, and transaction.
- Provide loading, empty, error, and recovery states for data-dependent UI. Keep user-facing errors generic: no secrets, tokens, stack traces, or internal response details.
- Preserve keyboard access, visible focus, contrast, reduced motion, and focus management for dialogs and route transitions.

## Data access and auth

- Workspace systems use authorized FastAPI adapters (`frontend/README.md`). Preserve those contracts and their loading, denial, conflict, and draft states.
- No production route runs on browser-local sample data. The in-memory Comms engine (`tests/support/comms-memory/`) and `systems/shared/runtime/sample-*` are test-only; do not import them into `src/` routes.
- Authenticated pages live under `src/app/(app)/`, whose layout mounts `AppPage` once. `AppPage` owns the auth gate, the shell, the per-account identity, and the query/theme providers. Do not wrap pages individually or add a second cookie or auth gate.
- `(workspace)/comms/layout.tsx` mounts `CommsClientProvider`, which owns the one live Comms runtime for the verified account and organization. Preserve its cleanup and draft rules (`frontend/README.md`).
- Add Comms reads and commands in `systems/comms/adapters/live-runtime.ts`, not in components.
- Domain requests go through the schema-required `apiFetch()` to the same-origin `/api` gateway; never bypass it from pages. It sends the CSRF header for cookie-authenticated mutations and performs the documented FastAPI refresh flow.
- Feature adapters own typed reads and confirmed commands. Keep ephemeral drafts local, and await acceptance before you clear or navigate. Preserve loading/retry, last-good refresh data, cancellation, and pending guards.
- Organization context: `src/lib/organization-context.ts` keeps the tab's organization in session storage. `apiFetch()` sends it as `X-Org`; without it the server uses the session's active organization. SSE opens `/api/events?org=<id>`.
- Per-account caches key on user and organization; a switch must show no stale data from the previous organization. Roles come from the current membership, not the account. Signed-out pages read the look of the browser's last organization (`/api/workspace/appearance?org=`).
- FastAPI issues the HttpOnly `slateops_access`/`slateops_refresh` session cookies; the browser never sees tokens.
- Cache server-backed reads that a revisit needs at once with TanStack Query (OpenView is the reference). Do not add another state or form library without demonstrated need.

## Features

- Workspace routes are `/sandbox`, `/boards`, `/comms`, `/access`, `/openview`, `/manage`, and `/platform`; their screens live under `src/components/systems/`. `/profile` is the read-only Profile view (own, or another member's with `?person=<id>`) under `src/components/profile/`. `/settings` (Account settings) holds the signed-in person's identity and sign-in editing under `src/components/settings/`. `/preferences` (Preferences) holds personal Appearance and Regional choices under `src/components/preferences/`. Inspect the target screen and state provider before you choose a pattern.
- Retired module, department, administration, workspace, onboarding, workspace-settings, and `/access-restricted` routes return the exported 404 page. Do not restore them as redirects or aliases.
- Use explicit `CompleteCollection` and `PageResult` boundaries. Filter/sort before paging; complete exports and aggregates cannot use a visible page. Render a prepared page without a second table slice. Backend pagination must preserve the frontend feature contract; retired list helpers are not an integration template.
- Authenticated SSE invalidations use `subscribeWorkspaceInvalidations` in `systems/shared/adapters/invalidation-events.ts` (subscriber list in `frontend/README.md`). Preserve opaque invalidations, last-listener cleanup, and in-progress forms.
- Global focus/reconnect refetch stays disabled; only the unread count refreshes on focus while the stream is unavailable.
- `systems/shared/adapters/connection-set.ts` owns the SSE singleton and the Comms Realtime connection, one set per account and organization; Comms subscribes through `subscribeSharedRealtime`. Do not add another stream, socket, or provider. One exception (`docs/specs/sheets.md` D13): an open sheet's presence client uses its own Realtime socket, because a socket carries one access token and the presence token must not authorize OpenComms channels. It shares the gateway transport (`systems/shared/adapters/realtime-gateway.ts`), joins only the sheet's topic, and closes when the sheet page unmounts, the tab stays hidden, or the account or organization changes.

## Styling

- Read [DESIGN-RULES.md](../DESIGN-RULES.md) before UI/UX or visual design work.
- Tailwind CSS v4 is CSS-first: design tokens live in `src/app/globals.css` (no `tailwind.config.*`). Use semantic tokens (`bg-card`, `text-muted-foreground`, ...) and the `.dark`/`data-*` theme attributes.
- Use the local shadcn-style primitives in `src/components/ui/` and `cn()`; do not introduce a second styling system without a concrete use case.
- Before you assemble a pattern from `ui/` parts, search `src/components/ui/` and `src/components/systems/shared/` for its owner. If a third screen needs the same pattern, make the owner in that pull request.

## Tests and verification

The root testing rules decide when to run. Commands are in `README.md`; runner and shard detail is in `../docs/architecture/16-testing-architecture.md`.

- Playwright is the only frontend runner. A second runner needs a recorded decision in `../docs/plans/test-suite-tier-2-5.md`.
- `tests/isolated/` holds rules, adapters, wire mapping and state machines, plus an owned development-ingress fixture. `tests/http/` holds browser journeys with a mocked `/api`. `playwright.fullstack.config.ts` runs `tests/fullstack/` through `../backend/tests/fullstack_runner.py`.
- Put each behavior at the lowest faithful layer: logic in isolated tests, and in http specs one journey plus one example per error class, never a matrix that an isolated test can own.
- HTTP specs run on the static export, not FastAPI or a live Supabase stack. Run `npm run build` first. For local debugging, `PLAYWRIGHT_HTTP_SERVER=dev` uses `next dev`.
- Run wall-clock measurements alone with `--project=measure --no-deps`. Preserve UTC and `en-US`.
- CI allows one retry and local runs none. A test that passes only on its retry needs a current entry in `tests/flaky.json` (`docs/plans/ci-stability.md` D1).
- There is no frontend numerical line-coverage requirement.
- `tooling/` contains frontend-owned Node launchers; run them through `npm` scripts.

## Build output

`next.config.ts` must keep `output: "export"` and `images.unoptimized`. A development-only `/api/:path*` rewrite may proxy to loopback FastAPI. Production must have no rewrites, headers, redirects, proxy, route handlers, server actions, request-time `cookies`/`headers`, or `next start` command. Node is a development and build-time dependency only.
