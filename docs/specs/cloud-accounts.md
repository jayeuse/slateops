# Cloud accounts: registration, organizations, plans and licenses

> **Status: complete pending merge of S6 (2026-12-30).** S1–S5 and S7 are merged on `main` (S3: #410, S7: #411, S4: #412, S5: #413). S6 (recovery codes, lost-device recovery, and license notices) is open in PR #414. Online payment, `open` registration on a real server, and items owned by other specs remain in "Not doing".

Anyone gets an account, makes one organization or joins others, and has a license on their own account. This spec needs [cloud-permissions.md](cloud-permissions.md) first. The wider plan is [cloud-service.md](../plans/cloud-service.md) (slices C3 and C4).

## Contract

**Outcome.** A person registers, starts on Free, and makes an organization or joins one with a link. A license belongs to the person's account and counts only in the organization that this person owns.

**Keep**

- On-premise: no registration, one organization, the license file, and the present Updates & licensing page.
- The invitation by email and by personal link.
- The limits and features of Desk, Office and Headquarters, and the present checks for them.
- A new member has no access to a department until a group gives it.

**Not doing**

| Item | Where |
|---|---|
| Online payment | Outside work. Until then, the server admin gives a license by hand |
| The mode `open` on a real server | It needs a bot check, an email service, a domain and legal pages. The code is ready before them |
| Backup, restore and deletion of an organization or an account | Their own specs |
| More than one own organization, and one license for several organizations | No need is known |

## Rules: accounts and registration

- **A1. Modes.** The server admin sets registration to `closed` (default), `code` or `open`. A change works at once. In `code`, the page also asks for a code that the server admin made, with an end date and a number of uses.
- **A2. The page `/register`** asks for the email, the name and the acceptance of the terms. It stores the version of the terms and the time. The app makes the user name; the person can change it later.
- **A3. Same answer.** For each email the page says: "Check your email. If nothing arrives, you possibly have an account. Sign in or recover your password." A known address changes nothing and gets no email.
- **A4. Proof of the email.** The account is made through the present invitation path of the sign-in service: a one-time link, then a password. Without the click, no sign-in is possible. Public sign-up in the sign-in service stays off. The password page lists the password rules and checks them while the person types.
- **A5. An unfinished registration blocks nobody.** A new registration or an invitation for the same address replaces it. After 24 hours without a click, a job removes it from the app and from the sign-in service.
- **A6. Limits.** Tries count for each network address, for each email and for the whole server, with the present durable counters. One address gets at most one email in 10 minutes and three in a day. Above a limit, the answer is 429 with a time to wait.
- **A7. An account without an organization** sees two choices: "Create an organization" and "Join with a link", and its waiting invitations.
- **A8. Recovery codes.** When a person adds the first sign-in device, the app shows 10 codes, once. Each code works one time and is stored only as a keyed hash. After a lost device, the password and one code remove each old device and end the other sessions, and the person sets up a new device. The account settings show how many codes are left. New codes need the password and a session with the second step, and they replace all earlier codes. Wrong codes and wrong passwords get one answer and count in the present limits.
- **A9. No device and no codes.** The person gives the password and confirms a link in an email. The link works for one hour, and a new email needs 10 minutes. Then a wait of 24 hours starts. After it, the next sign-in with the password removes the old device and ends the other sessions. Without such a sign-in in 7 days, the wait ends and nothing changes. A code of the device, the button "This was not me" in an open session, a new device, a removed last device, a used recovery code, a reset by an administrator, a disabled account, a new sign-in email, or an email password recovery stops it. Resetting the password by email also blocks starting or completing A9 until the person verifies their device or uses a recovery code; password-recovery and device-confirmation links cannot be exchanged. Each open session (workspace, account-only, and organization-chooser screens) shows a notice at once. Administrators of an organization that demands two-step sign-in get a notice too; organizations that do not require two-step sign-in do not see the private self-notice in notifications or audit logs. A person without an organization gets only the email.
- **A10. The server admin account** can use a recovery code, but not A9. Without a code, only the SSH command helps. A person who also lost the mailbox gets a new account and a new invitation.

## Rules: organizations

- **O1. Making one.** The person gives a name and a time zone. The person becomes owner and administrator. The short name comes from the name; it gets a number when it is taken, and the page does not say so.
- **O2. One own organization** for each account, at each level. Joining others has no limit.
- **O3. An organization always has an owner.** The app refuses each action that takes the last owner away. The server admin can disable the account of an owner only after a change of owner, or while the organization is paused. A paused organization with a disabled owner cannot resume before the account is enabled.
- **O4. Change of owner.** The owner offers the organization to an active member who is not a guest and who owns no organization. The owner gives the password again. The member accepts within 7 days. The offer ends when the membership changes. The earlier owner stays an administrator.
- **O5. Leaving.** A person can leave an organization alone, also while it is read-only. The owner cannot leave before a change of owner. An administrator cannot bring back a person who left; the person needs a new invitation and accepts it.
- **O6. Email invitations.** The answer is the same for each address that is not in the organization yet, also when an account exists. The organization sees only the typed email until the person accepts. A person can have waiting invitations from several organizations.
- **O7. Email limit.** An organization of an owner on Free sends 10 invitation emails a day, and with a license 100. A repeated email counts. The server also has one limit for all organizations together. The page Licenses holds these numbers.
- **O8. Paused.** The server admin can pause an organization or disable an account, with a reason that only the server admin sees. People then see "This organization is paused" and the support address. All requests, live events and background work of the organization stop. No data changes. Two things go on: old security events still end after their set time, and the owner still sees their own plan with its use.

## Rules: invite links

- **L1. Who.** The owner and administrators make links in Access. The link gives the role member or guest, never administrator.
- **L2. End.** The maker chooses when the link ends: 1 to 30 days, and 1 to 100 people. The page starts with 7 days and 25 people. The maker can turn a link off.
- **L3. Guest links.** The maker is the sponsor of each guest, and chooses the end date of the guest access. The link stops when the maker is not an administrator anymore.
- **L4. The code** has at least 128 random bits, stands after the `#` in the address, and is stored only as a hash. It shows once, when it is made. The page is never saved by the browser, sends no referrer, and has a limit of 300 tries in 10 minutes for one network address, because one office shares one address. A signed-in person has an own limit of 60 tries. One person can send one organization five join requests in 24 hours.
- **L5. Before joining,** the page shows the name of the organization and the role. The logo comes later, because the present logo address needs a member. It says that administrators will see the person's name and email.
- **L6. Approval.** The person waits until an administrator approves. This is the default, and the maker can switch it off for one link. A waiting person sees nothing of the organization. A request has its own table, so the person cannot accept it for themselves.
- **L7. No place.** The people limit counts at approval, or at joining when approval is off. The server locks the count and the uses of the link. Two people for the last place: one gets it, the other gets "This organization is full".
- **L8. Special cases.** An active member goes to the organization, and the role does not change. A guest who uses a member link, a removed or paused person, and a person whose invitation was cancelled or ended, always needs an administrator. A person who was a member before gets their private conversations back with the approval, as with a new invitation.
- **L9. What a new person sees.** The Company Board and the list of members, but no department. Groups of an earlier invitation or membership do not come back. The page that makes a link says this.

## Rules: plans and licenses

- **P1. The license belongs to the account.** A table `account_licenses` has at most one row for each account: level (Office or Headquarters), first day, last day, and who gave it. **No row means Free.**
- **P2. The owner's license decides** for the whole organization. The license of a member, also of an administrator, changes nothing there.
- **P3. The levels**

  | | Free | Office | Headquarters |
  |---|---|---|---|
  | People (administrators and members) | 2 | 25 | 100 |
  | Guests | 0 | 50 | 200 |
  | Departments, modules in each, records in each module | 2, 3, 1,000 | No limit | No limit |
  | Sheets, rows in each | 10, 1,000 | No limit, 10,000 | No limit, 10,000 |
  | OpenComms, dashboards, reports, automations, Gantt, audit viewer | No | Yes | Yes |
  | Files (new, slice C7 of the plan) | 200 MB | 10 GB | 25 GB |
  | Backups of the organization, kept | 7 days, by hand | 14 days, daily | 30 days, daily |

  These are the limits of the present editions, except the files and the backups. They are the starting values of the page Licenses.
- **P4. When a license ends,** the present phases apply: 14 days of grace, 30 days of warning, then Free. The end of a license deletes nothing.
- **P5. Above the limits of the present level,** the organization is read-only for members and guests. Administrators can still change and remove things, and the limits stop new ones. This is the present rule ED-9. In the cloud it applies after the end of a license, after a change of owner, and after a change to a lower level. The file limit counts too, from slice C7 of the plan.
- **P6. After a change of owner,** the license of the new owner counts at once. The offer shows what goes above the new limits. The earlier owner keeps their license for a new organization.
- **P7. The server admin gives, changes and ends a license** in the page Accounts. The person gets a notice. Each change is in the server audit list.
- **P8. The page Plan** is in the account settings of each person: level, last day, use of their own organization, and how to get more. Limit messages for other people say "Ask the owner of this organization".
- **P9. No license file in the cloud.** The files are only for customers who run Slate Operations on their own computer. The import route answers 404 in the cloud.
- **P10. The page Licenses** lets the server admin change each number in P3 and O7 for a level, without a new release. A change works within one minute for all accounts on that level. Before saving, the page shows how many organizations go above the new number, and asks for the password. The code keeps the starting values and a highest value for each number, so a typing mistake cannot stop the server.
- **P11. Own numbers for one account.** A license can have its own numbers, for example 40 people. They win over the level.
- **P12. Features stay in the code.** Which features a level has (OpenComms, reports, automations) is not on this page, because each one needs a check in the code.
- **P13. License files are made on the owner's own computer,** never on the cloud server. The signing key makes files for each on-premise customer, and those installations check a file without the internet. A stolen key therefore cannot be called back. The present command `operations/issue_license.py` stays. `python -m operations.license_page` opens a small local page for the same work: customer, edition, number of people, dates, and a list of the files made.

## Server screen: four new pages

| Page | Shows | Actions |
|---|---|---|
| Accounts | Email, name, level, last day of the license, own organization, last sign-in, status | Give or change a license, with own numbers if needed; disable; end sessions |
| Licenses | The levels and their numbers, and how many accounts have each | Change a number |
| Organizations | Name, owner, level, people, last activity, status | Pause, resume |
| Registration | Mode, codes, registrations and refused tries for each day | Change the mode, make or end a code |

They show no record, message, file name or department name.

## Where the code changes

| Part | Change |
|---|---|
| `licensing/state.py` | `current_state` is the one place that decides level and phase. In cloud mode it reads the license of the owner of the current organization, takes the numbers from `license_levels`, and gives the same `LicenseState`. Its two saved copies get the organization in their key. `is_read_only` follows P5. |
| `licensing/limits.py` | `require_first_organization` applies only to on-premise. The cloud checks "one own organization". `require_person` locks the count. The words "Desk" and "Manage → Updates & licensing" become "Free" and "Plan". |
| `operations/create_organization.py` | `provision()` moves into the app, for a signed-in account. The command keeps working. |
| `access/users/service.py` | Invitations follow O6. |
| New tables | `account_licenses`, `license_levels`, `identity_recovery_codes`, `identity_recovery_waits`, `account_registrations`, `registration_codes`, `organization_invite_links`, `organization_join_requests`, two columns for the accepted terms, and one column on `memberships` for the end of an offer to become the owner (at most one open offer for each organization). The organization tables have `org_id` and row-level security. |
| New pages | `/register`, `/join`, "Create an organization", account settings → Plan, Access → Invite links |

## Acceptance criteria

| ID | Given, when, then |
|---|---|
| AC-1 | Given `closed`, when a person opens `/register`, then the page says that registration is closed and the API makes no account. |
| AC-2 | Given `code`, when the code is wrong, ended or used up, then no account exists and the three answers are the same. |
| AC-3 | Given a known and an unknown email, when both register, or an administrator invites both, then the two answers have the same text and status. |
| AC-4 | Given a new account, when the person has not used the link in the email, then sign-in fails. After 24 hours, no trace of it is in the app or in the sign-in service. |
| AC-5 | Given a new account on Free, when it makes an organization, then it is its owner, and a second one is refused. |
| AC-6 | Given owner A on Free and member B with Office in the organization of A, when A invites a third person, then the Free limit refuses it. In B's own organization, the same action works. |
| AC-7 | Given two organizations with different levels, when both send requests at the same time, then each gets its own limits and features. |
| AC-8 | Given an Office license that ended 45 days ago, when a member writes in an organization above the Free limits, then the server refuses. An administrator can remove items, and no data is lost. |
| AC-9 | Given a link with approval, when a person joins, then an administrator sees a request, and the person sees no data before the approval and cannot approve it. |
| AC-10 | Given a link that ended, is full or is turned off, when a person opens it, then the page says that the link does not work and shows no organization name. |
| AC-11 | Given one free place, when two people are approved at the same time, then exactly one becomes a member. |
| AC-12 | Given a guest, a paused person and a removed person, when each uses a member link without approval, then none gets access before an administrator approves. |
| AC-13 | Given an offer to a member, when that person accepts, then the owner, the rights and the limits change together, and the earlier owner is an administrator. An offer to a guest, or to a person who owns an organization, is refused. |
| AC-14 | Given 20 people and an owner with Office, when a member on Free becomes the owner, then members can read and not write until 2 people stay or a license comes. |
| AC-15 | Given an owner on Free, when the 11th invitation email of a day is sent, also as a repeated one, then the server refuses. |
| AC-16 | Given a paused organization, when a member sends a request or has an open page, then requests stop within one minute and live messages within 5 minutes. Other organizations continue. |
| AC-17 | Given on-premise, when the present tests run, then they pass without a changed assertion, and `/register` and `/join` do not exist. |
| AC-18 | Given Office with 25 people, when the server admin changes the level to 30, then an Office organization with 25 people can add a person within one minute, and an account with its own number does not change. |
| AC-19 | Given a person with a lost device, when they give the password and an unused recovery code, then the old device is gone and a new one works. The same code a second time fails. |
| AC-20 | Given a person without device and codes, when they confirm the email, then sign-in works after 24 hours and not before. A sign-in with the device in this time stops it. |
| AC-21 | Given a password that breaks one rule, when the person types it on the registration page, then the page names that rule before the person sends it. |

Each criterion gets backend tests on PostgreSQL. AC-1, 4, 5, 9, 13, 19 and 21 also get one browser test each, on desktop and phone width.

## Slices

| Slice | Content | Criteria |
|---|---|---|
| **S1** | `account_licenses`, `license_levels`, `current_state` for the cloud, the pages Accounts, Licenses and Plan | AC-6, AC-7, AC-8, AC-18 |
| **S2** | Make an organization, the "no organization" screen, the page Organizations, pause | AC-5, AC-16 |
| **S3** | Change of owner, leaving | AC-13, AC-14 |
| **S4** | Registration with the modes, the page Registration, the new invitation answers | AC-1 to AC-4, AC-15, AC-21 |
| **S5** | Invite links and requests | AC-9 to AC-12 |
| **S6** | Recovery codes, and recovery without a helper | AC-19, AC-20 |
| **S7** | The local page for license files, on the owner's computer. It can be built at any time | A file from the page passes the import of an on-premise installation |

AC-17 belongs to each slice. S1 to S3 are slice C3 of the plan, and S4 to S6 are slice C4.

## Decisions

Decided by the owner on 2026-12-30, except 8.

| ID | Decision | What it costs → solution |
|---|---|---|
| 1 | Free has the Desk limits, with 2 people | Two people are few to try a team tool → give an Office license with an end date |
| 2 | One own organization for each account, at each level | A person with two businesses → a second account for the second business |
| 3 | A license belongs to the account | A company pays, and the person leaves → change of owner, and a company address as the owner |
| 4 | The server admin gives licenses by hand. Payment comes later | Work by hand → few customers at first; online payment later writes the same row |
| 5 | Approval for invite links is on, and the maker can switch it off | Slower than Discord → one tap from the notice |
| 6 | The owner and administrators make invite links | Members want to invite → they ask an administrator, because each person uses a place |
| 7 | The numbers of each level can change on a page | A wrong number hits all customers of a level → the count of affected organizations, the password, and a highest value in the code |
| 8 | License files are made only on the owner's computer. **Default, asked by the owner** | No license page on the phone → the cloud needs no files, so only on-premise sales use it |

## Assumptions

- The server admin sets the support address on the page Registration. Until then, the screen of a paused organization says "Contact Slate Operations support." without an address.
- The sign-in service has a low limit for emails in an hour. It is enough for the mode `code`, not for `open`.
