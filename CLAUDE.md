@AGENTS.md

# Claude Code in Slate Operations

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it.

## Library facts

This is Next.js 16, React 19, and Tailwind v4 (CSS-first, no config file). Before you write framework code from memory, check `node_modules/next/dist/docs/` or the current library docs. For a shadcn primitive, check `src/components/ui/` first.

## UI changes

Check every change to rendered UI in a real browser. Code review alone is not verification.

1. In `frontend/`, start `npm run dev` in the background, or reuse it if it runs. The port is `FRONTEND_DEV_PORT` (default 3000).
2. Open the changed route at desktop (1440x900) and mobile (390x844). Compare it with the request and fix material problems.
3. Take at most two screenshot rounds, and batch the fixes between them.

Correct: `At 390 the toolbar wrapped; moved actions into the overflow menu; second round clean at 1440 and 390.`
Wrong: `Updated the toolbar styles; should look good on mobile now.`

## Hands-on testing

Claude owns hands-on testing on the live development stack: a feature pass after each user-visible change or fix, and a release smoke pass before the push. Before either pass, read [docs/hands-on-testing.md](docs/hands-on-testing.md) for the accounts, the credential rules, and the steps. Never use the operator account for hands-on tests, and never run the installation-wide reset on the development database.

## PR review findings

Push the fix first. Then reply on the thread with one line (the commit SHA, what changed, the test that covers it) and resolve it with the GraphQL `resolveReviewThread` mutation. If you did not fix a finding, or fixed it differently, say why; leave the thread open if the user must decide.

Correct: `Fixed in f7637283: owners can no longer be deleted, disabled, or demoted (409); covered by test_another_administrator_cannot_remove_disable_or_demote_an_owner.`
Wrong: `Thanks for the review! I made several improvements that should address the concern.`
