# Cloud permissions

> **Status: in progress (2026-12-30), PR #405 and #406.** The owner approved it. P1, P2, P3, P4 and P6 are built. Of P5, the server answers are built and the customer screens are not. No server uses `cloud` before P5 is complete.

This spec decides who can do what on the cloud server. It is the first work of [cloud-service.md](../plans/cloud-service.md) (slices C1 and C2). [cloud-accounts.md](cloud-accounts.md) comes next and uses these rules.

## Contract

**Outcome.** On the cloud server, one server admin runs the server and cannot enter any organization. An organization owner controls their own organization and sees nothing of the server.

**Keep**

- On-premise: each screen, API answer, right and limit. The installer account stays server admin and administrator of the one organization.
- `backend/app/systems/access/policy/scope.py` as the one place that decides access to departments and modules.
- The names in the code and the database (`platform_operators`, `is_platform_operator`). Only the words on the cloud screens change to "server admin".

**Not doing**

| Item | Where |
|---|---|
| New graphs, or an overview page that joins all signals | A later slice of the server screen |
| The pages Organizations, Accounts and Registration | [cloud-accounts.md](cloud-accounts.md) |
| Organization backups, deletion of an organization | Their own specs. This spec only says who has the right |
| New roles, or a change of the levels read, write and manage | No need is known |

## The accounts

| Account | Scope | How a person gets it |
|---|---|---|
| **Server admin** | The server, no organization | The install command makes it. Exactly one exists |
| **Organization owner** | One organization, everything | Makes the organization, or gets it from the earlier owner |
| **Administrator** | One organization, daily management | The owner or an administrator gives the role |
| **Department manager** | A member with the level `manage` on a department | An administrator gives the level to a group |
| **Member** | What the groups give | Invitation |
| **Guest** | What the groups give, read only, with an end date | Invitation |

## Who can do what (cloud)

| Action | Server admin | Owner | Administrator | Department manager | Member | Guest |
|---|---|---|---|---|---|---|
| **Server** | | | | | | |
| Live graphs, logs, errors, outages, version | Yes | No | No | No | No | No |
| Whole-server backup: run, schedule, download | Yes | No | No | No | No | No |
| Email sending: the mail server, the sender address and the sender name | Yes | No | No | No | No | No |
| Password and session rules | Edit | See | See | See | See | See |
| Lockout, and how long sessions and events are kept | Edit | See | See | No | No | No |
| Server audit and security events | Yes | No | No | No | No | No |
| **Their own organization** | | | | | | |
| Name, logo, language, time zone, look | No | Yes | Yes | See | See | See |
| Two-step rule and network address list | No | Yes | See | No | No | No |
| Make a backup of the organization (later) | Yes, but cannot open or download it | Yes | Yes | No | No | No |
| Download that backup (later) | **No** | Yes | Yes | No | No | No |
| Restore that backup (later) | Yes, for the owner, and cannot open it | Yes | No | No | No | No |
| Change of owner, delete the organization (later) | No | Yes | No | No | No | No |
| **People of the organization** | | | | | | |
| Invite, change role, pause or remove the membership | No | Yes | Yes, but not the owner | No | No | No |
| Groups and access levels | No | Yes | Yes | Members of the groups they manage | No | No |
| End the sessions of a person in this organization | No | Yes | Yes, but not the owner | No | No | No |
| **A person's account** | | | | | | |
| Name, photo, password, two-step device, all sessions | Own account | Own account | Own account | Own account | Own account | Own account |
| Get back in after a lost password or two-step device | Own account, with a recovery code or over SSH | Own account, without a helper | Own account, without a helper | Own account, without a helper | Own account, without a helper | Own account, without a helper |
| Send the recovery email, or remove a lost two-step device, for another person | No | Only for a person without another organization | The same, but not the owner | No | No | No |
| Set a password for another person | No | No | No | No | No | No |
| Disable an account, end all its sessions | Yes | No | No | No | No | No |
| **Work** | | | | | | |
| Departments, modules, publish | No | Yes | Yes | No | No | No |
| Records, boards, sheets, reports, messages, files | **No** | Yes | Yes | By level | By level | Read, by level |
| Company Board and the list of members | **No** | Yes | Yes | Yes | Yes | Yes |
| Audit list | No | Own organization | Own organization | Their departments | No | No |
| Failed jobs | Counts, and server jobs | Own organization | Own organization | No | No | No |

**What changes from the present rules**

1. The server admin loses every right inside organizations.
2. Owners and administrators manage the **membership** of a person, and not the **account**. For a person who belongs to two organizations, this is the present rule. The cloud extends it to each person, because each account can have its own organization and license. Removing a person never disables or deletes the account. Nobody sets a temporary password, because email recovery works for everyone there.

Private conversations stay readable only by the people in them, also for owners and administrators. All other lines are the present rules, except the lines marked "later".

## Rules

- **R1. One setting.** `DEPLOYMENT_MODE` is `on_premise` (default) or `cloud`. A missing value means `on_premise`. An unknown value stops the start. Each rule below applies only to `cloud`.
- **R2. The server admin never enters an organization.** The server refuses to connect an organization to this account, also when a membership row exists. The check is in the one function that admits a person to an organization. The live event stream uses the same check.
- **R3. No operator right in an organization route.** This role adds nothing in any organization route: owner settings, files, account changes, sessions, jobs, and security events. A test lists each use of `is_platform_operator`, so a new one cannot come in unseen.
- **R4. No new membership.** An invitation, an acceptance, a restore and the command that makes an organization refuse this account. The answer is the one that each route already gives when it refuses a person, and gives no reason.
- **R5. Exactly one.** The install command refuses a second server admin, and no API makes one. If the count is not one, the server pages answer 404 and the server log says why.
- **R6. Server pages have their own check.** `require_server_admin` needs: the account is the server admin, it is active, and the session passed two-step sign-in. It needs no organization. Without two-step sign-in, only its setup is open. The server admin cannot remove the last two-step device.
- **R7. Own routes.** The server screen reads `/api/server/*`. These routes use the present services for health, use, backups, version, server rules and server events. They return no business text: counts, sizes, times, codes and kinds only. The support file for the cloud leaves out the parts for each organization.
- **R8. Hidden, not refused.** A server route answers 404 to all others. The present server routes inside Manage answer 404 to all. The public address `/api/ready` says only "ready" or "not ready".
- **R9. The owner has a floor.** An administrator cannot remove, pause or demote the owner. This is the present rule.
- **R10. Only the owner** has the rights marked in the table. All of them use one check, `require_organization_owner`.
- **R11. An organization sees only its own part of a person:** the role, the groups, the status in this organization, and the sessions and events of this organization. Before a person accepts an invitation, the organization sees only the email address that it typed. After a removal, it sees nothing new.
- **R12. An organization acts only on the membership.** The routes for a temporary password and for the account details of another person answer 404 in the cloud. Pause, remove and restore change only the membership. The recovery email and the two-step reset keep the present rule: only for a person without another organization. Everyone else gets back in without a helper (rules A8 to A10 of the accounts spec), so the server admin has no such action.
- **R13. A lost server admin account** comes back with one command over SSH. It works without an organization, sends the password email, removes the lost two-step device, ends all sessions, and writes a security event.
- **R14. The server admin gets the server's messages** without an organization: a failed backup, a stopped part, a new release.
- **R15. Actions of the server admin are recorded** in the server audit list. An action on an account also sends an email to that person.
- **R16. Everyone can read the rules.** The registration page and each "new password" page list the password rules. Account settings show the session rules, for example how soon a quiet session ends. Only the server admin edits them.
- **R17. The server admin and the backup of one organization.** The server admin can start a backup of one organization, and can restore one into the owner's list. The app never shows its content to this account and gives no download. The screen shows only date, size and state, and the owner gets a notice.
- **R18. One email setup for the server.** It sends the emails for invitations, recovery and address changes of all organizations. Only the server admin sees its state and changes it, with `slateops-cloud email` over SSH. The app never gets the email password. The sender name is the product name, not the name of one organization. Customers see no email page and no "set up email" notice.

## Screens

| Who | After sign-in | Menu |
|---|---|---|
| Server admin | `/server` | Status, Live, Errors, Jobs, Backups, Security, Email, Updates, and their own profile. Nothing of the normal app |
| All others | As today | Manage without Backup, Updates and licensing, Email, and the server parts of System health |

- `/server` uses the panels that exist in Manage today. One page is new: **Errors**, a list of server errors with code and time. Today these errors are only in the support file.
- A server admin who opens another address, for example `/boards`, goes to `/server`. All others who open `/server` see the normal "page not found".
- System health for customers becomes one line: "Slate Operations works", or "Something does not work. We know about it." Administrators also see the failed jobs and the storage of their organization.

## The pilot server

Today its first account has both roles. One new command separates them. The normal account needs another email address than the server admin.

1. The owner of the product invites a normal account as an administrator of the first organization.
2. That person accepts the invitation and sets a password.
3. The command makes that person the owner and ends the membership of the server admin. It shows both names and asks for a confirmation first.

**Caution:** do step 3 before the switch to `cloud`. The server does not start in `cloud` while the server admin still owns an organization.

A new cloud installation makes the server admin without an organization.

## Acceptance criteria

| ID | Given, when, then | Proof |
|---|---|---|
| PC-1 | Given `cloud`, when the server admin calls each organization route with the ID of an organization, then the answer is 403 or 404 and holds no name, count or record. | A test that walks all routes of the app |
| PC-2 | Given `cloud` and a membership row for the server admin in the database, when it opens that organization, reads the event stream or lists its organizations, then it gets nothing. | Backend tests, PostgreSQL |
| PC-3 | Given `cloud`, when an administrator invites the email of the server admin, then the server refuses and no membership row exists. | Backend test |
| PC-4 | Given `cloud`, when an owner, an administrator, a member, a guest and a person who is not signed in call each `/api/server/*` route, then each gets 404 (or 401 without a session). | Backend test over the route list |
| PC-5 | Given a server admin session without two-step sign-in, when it calls a server route, then it gets `mfa_required`. When it removes its last device, then the server refuses. | Backend tests |
| PC-6 | Given one server admin, when the install command runs for another email, then it refuses and the count stays one. | Command test |
| PC-7 | Given two organizations with a shared person, when an administrator of A reads people, sessions, events and audit, then nothing of B appears. | Backend tests, PostgreSQL |
| PC-8 | Given an administrator who is not the owner, when they change the two-step rule or act on the owner, then the server refuses. | Present tests, plus one for `cloud` |
| PC-9 | Given `cloud`, when an owner sets a temporary password or changes the account details of a member, then the answer is 404 and nothing changes. When the owner removes the member, then the person can still sign in and use their other organizations and license. | Backend tests |
| PC-10 | Given no `DEPLOYMENT_MODE`, when all present tests run, then they pass without a changed assertion. | CI |
| PC-11 | Given `cloud`, when the server admin signs in on a desktop and on a phone, then `/server` opens, a backup can start, and no menu entry of the normal app shows. | Playwright, and a real browser |
| PC-12 | Given `cloud`, when an owner opens Manage, then no text names the server, a license file, Windows or a backup of the server. | Playwright |
| PC-13 | Given the pilot data, when the separation command runs, then the normal account owns the organization, the server admin has no membership, and all records stay. | Command test on PostgreSQL |
| PC-14 | Given a server admin who lost the password and the device, when the SSH command runs, then a new password and a new device work, and the old sessions do not. | Command test |
| PC-15 | Given a server admin without an organization, when a backup fails, then this account gets the message. | Backend test |
| PC-16 | Given `cloud`, when an owner or an administrator opens the app or calls the status route, then nothing shows the email setup. When email is not set up, then the server admin sees it on `/server`. | Backend test, Playwright |
| PC-17 | Given `cloud`, when a member opens account settings, then the session rules show and cannot be changed. | Playwright |

## Slices

| Slice | Content | Rules | Criteria |
|---|---|---|---|
| **P1** | `DEPLOYMENT_MODE`, and the server admin stays out of organizations | R1 to R5 | PC-1, PC-2, PC-3, PC-10 |
| **P2** | The server check, `/api/server/*`, the 404 rule, messages, and the lost-account command | R6 to R8, R13 to R15 | PC-4, PC-5, PC-14, PC-15 |
| **P3** | The `/server` screen with the present panels and the page Errors | | PC-11 |
| **P4** | Owners and administrators act only on the membership; the private isolation review and its fixes | R9 to R12 | PC-7, PC-8, PC-9 |
| **P5** | Customer screens and texts, and the rules that everyone can read | R16, R18 | PC-12, PC-16, PC-17 |
| **P6** | Cloud install without an organization, and the separation command | | PC-6, PC-13 |

Order: P1 to P6. Nothing changes on a server until it gets the setting `cloud`, so each slice can merge alone. The pilot changes to `cloud` after P6, with a new test release.

## Decisions

Decided by the owner on 2026-12-30.

| ID | Decision | What it costs → solution |
|---|---|---|
| A | The server admin never has an organization | Two accounts and two email addresses → use two browser profiles |
| B | An administrator can make another administrator | An administrator can add a friend → the owner sees it in the audit list and can remove both |
| C | Everyone reads the password and session rules, and only the server admin edits them | An attacker can read them too → the rules are strong enough to be known, and sign-in tries have a limit |
| D | A person with a lost two-step device gets back in without a helper. Their owner or administrator can also help, when the person has no other organization | Somebody with the mailbox and the password can try it → a wait of 24 hours, with notices that stop it |
| E | The server admin changes the email setup over SSH only. The app does not hold the email password | A button is easier → you change it rarely, and the page Email shows the command |
| F | Administrators can also make and download backups of their organization | More people can take all data out → the password again, two-step sign-in, and a notice to the owner for each download |
| G | The server admin can back up and restore one organization, and cannot open the file | You cannot look inside to help → the owner looks, or invites a support account |

## Assumptions

- The two-step setup screens work for an account without an organization. P2 checks this first.
- The present panels can show without an organization. The use graphs need an organization today; P2 changes that.
- A wrong membership row for the server admin gives nothing (R2). Therefore the database gets no extra rule, which would also change on-premise.
