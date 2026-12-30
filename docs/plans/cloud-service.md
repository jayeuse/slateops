# Cloud service for many organizations

> **Status: in progress (2026-12-30).** C1, C2, C3, S7, and C4 (S4–S5) are merged on `main`; C4 slice S6 is open in PR #414. Specs for C5 ([cloud-organization-backup.md](../specs/cloud-organization-backup.md)) and C15 ([cloud-online-backup.md](../specs/cloud-online-backup.md)) are approved and not started. **Next slice to build: C5** (starting with single-organization backup creation and download).

This plan turns the one-server pilot into a service that anyone can join. [cloud-one-server.md](cloud-one-server.md) covers the server itself. This plan replaces its Stage 3 list and keeps the gap IDs G1 to G10.

**Read first:** [Order of work](#order-of-work) and [Decisions](#decisions). Two specs hold the exact rules, and win over this plan: [cloud-permissions.md](../specs/cloud-permissions.md) and [cloud-accounts.md](../specs/cloud-accounts.md).

## Contract

**Outcome.** Anyone can register, make an organization or join one with a link, and work there safely. The server admin runs the service from a private screen and cannot open the data of any organization.

**Keep**

- The on-premise edition: the same screens, license file, limits and Windows installer. There, the installer account stays the administrator of everything.
- One server and one database for all cloud organizations.
- The authorization rules: `backend/app/systems/access/policy/scope.py` decides, and the database rules (row-level security) are the second safety net.

**Not doing**

| Item | Reason |
|---|---|
| One server or one database for each customer | The owner chose one shared installation (D1 of the server plan). A customer that needs separation gets the on-premise edition or a dedicated server. |
| An address for each customer (`acme.example.com`) | One address with an organization switch already works. |
| A second server, Kubernetes, a load balancer | One server is enough until a load test says otherwise. |
| Sign-in with Google or Microsoft, mobile apps, a public API | Later, after customers ask. |

**Acceptance criteria**

| ID | Criterion |
|---|---|
| AC-1 | With two organizations on one installation, a person of organization A gets no name, count, record, file, event or live message of organization B. A test covers each API route group. |
| AC-2 | The server admin account gets no business data of any organization, in the screen or in an API answer. It cannot join an organization, and a second server admin cannot exist. |
| AC-3 | A customer, also an organization owner, sees none of the "Server admin" rows of [Who sees what](#who-sees-what). |
| AC-4 | On-premise screens, API answers and limits do not change. The present tests pass without edits to their assertions. |
| AC-5 | A stranger registers from a phone, and then makes an organization or joins one with a link. The registration page gives the same answer for a new and for a known email address. |
| AC-6 | The license of the owner's account sets the limits of its organization. A license of a member changes nothing there. When one account reaches a limit, other organizations see no effect. |
| AC-7 | An organization owner makes, downloads and restores a backup of their own organization. A check of each row and file finds nothing of another organization. |
| AC-8 | The server admin backs up the whole server. A copy exists outside the server and outside its provider account, and a rehearsal restores it. |
| AC-9 | An organization or an account can be deleted. After that, no row and no file of it stays in the live system, and other organizations are complete. |
| AC-10 | A stopped server, a failed backup, a full disk or low memory sends an alert within 15 minutes. A backup that never started sends one within 26 hours. |
| AC-11 | A load test on a copy of the server gives a number of people at work at the same time. The server admin sets a maximum number of accounts below it, and registration closes at that maximum. |

## The three kinds of account

| | Server admin | Organization owner | Member or guest |
|---|---|---|---|
| Who | The owner of the product. **Only one exists.** | The person who made the organization, or who got it from the earlier owner | Anyone who joined |
| Screen | The [server admin screen](#server-admin-screen) | The normal app, with all of Manage and Access for their own organization | The normal app, with the access they got |
| Server: health, logs, whole backups, updates, registration | Everything | Nothing | Nothing |
| Business data | **Nothing, in no organization** | Everything in their own organization | What the owner or an administrator gave |
| Backups | The whole server. One organization: make and restore, but not open or download | Their own organization only | None. Administrators: as the owner, without the restore |
| Plan | None needed | The license of their account | The license of their account, for an organization they make |

**Administrator** stays a role inside one organization: it helps the owner with people and settings. They also make and download its backups. The restore, the change of owner and the end of the organization belong to the owner only.

**On-premise does not change.** The Windows installer makes one account that is server admin and also administrator of the one organization. In the code, the server admin is the row in `platform_operators`. New text uses the words "server admin" in place of "installation owner".

**Rules for the server admin account**

1. It has no membership, and the server refuses to add one. For daily work, the owner of the product registers a normal account like any customer.
2. The server refuses a second server admin. A command over SSH gives the account back when the password or the two-step device is lost. Register two devices for the two-step sign-in.
3. Two-step sign-in is mandatory.
4. Today the pilot's first account is server admin and also administrator of the first organization. C1 adds a command that gives this organization to a normal account and separates the two.

**An honest limit.** The app can stop the server admin account. It cannot stop the person who has the server's SSH key, the database and the backup key: that person can technically read everything. The contract says that nobody opens customer data without a request of the customer, the server records each command, and the keys stay with one person.

**When a customer needs help inside its data,** it invites a normal support account as a guest and removes it after. The customer's own audit list shows both steps.

## What is ready and what is missing

**Ready now**

| Part | Evidence |
|---|---|
| The database keeps organizations apart: business tables carry `org_id` with row-level security | [Data architecture](../architecture/06-data-architecture.md) |
| One person can belong to several organizations and switch between them | `backend/app/systems/access/users/models.py` (`Membership`) |
| A person without an organization gets a clear screen | `frontend/src/components/organization-gate.tsx` |
| Code that makes an organization and its first administrator, who becomes its owner | `backend/operations/create_organization.py` (`provision`) |
| Invitation by email or by a personal link, password setup, recovery, two-step sign-in | [Authentication](../architecture/08-authentication-authorization.md) |
| Limits for people, departments, modules, records and sheets, with a free level (Desk) | [editions.md](../specs/editions.md#editions) |
| Live graphs, whole backups, update check and the support file of the server, open only to the server admin | `backend/app/systems/manage/health/router.py`, `backups/router.py` |

**Missing:** everything in [Order of work](#order-of-work). Two facts matter most: each edition refuses a second organization, and the app server has no way to the internet by design. Therefore a bot check or a payment call needs a separate part.

## Who sees what

One setting, `DEPLOYMENT_MODE`, has the values `on_premise` (default) and `cloud`. The server decides, and the screen follows. The full table of rights is in [cloud-permissions.md](../specs/cloud-permissions.md#who-can-do-what-cloud).

| Screen or fact | Customer in the cloud | Server admin |
|---|---|---|
| Live graphs, logs, server details | Never | Yes |
| Health of each part, version, 30 days of outages | A short line: works, or has a problem. A link to the public status page | Yes |
| Public health address (`/api/ready`) | Only "ready" or "not ready", without the parts | The parts are in the server screen |
| Failed jobs, storage use and sign-in problems of an organization | Its administrators, own organization only | Counts only |
| Whole-server backups: state, schedule, history, download | Never | Yes |
| Backups of one organization | Its owner and administrators | Date, size and state. Can make and restore one, but not open or download it |
| Updates, license file, self-hosted prices | Never. The owner sees **Plan**: plan, use, end date | Updates: yes. The license file is not used on the cloud |
| Email page, email server state and the "set up email" notice | Never | Yes |
| Password and session rules | Everyone can read them: passwords on the registration page, sessions in account settings | Edits them |
| Two-step rule and network address list of an organization | Its owner edits them | Never |
| Active sessions of people | Administrators, own organization only | Can end all sessions of an account; sees no activity inside any organization |
| Audit and security events | Own organization only | Server events only |
| Support file | Own organization only, without server facts | Yes, without business data |
| Permanent deletion (a setting of the server) | The page says only what permanent deletion does | Shown as a fact |
| People, groups, profile, records, boards, messages, sheets, files | Yes, by access | **Never** |
| List of organizations and accounts, plans, use, registrations | Never | Yes: names, counts, dates |

**Words to replace in cloud mode:** "server PC", Windows and Start menu steps, "setup program", "license file", GitHub update links, and "the person who runs your server". The help guides need the same change.

**On-premise stays the same.** The same program serves both, so each cloud part needs a guard:

- `/register`, `/join`, `/server`, their API routes, the 404 answers, account plans and storage limits exist only in cloud mode.
- New background services (C12, C15, C17) start from a separate cloud file. `compose.yaml`, `compose.production.yaml` and `compose.installer.yaml` do not change, because the Windows installer and the backup tool depend on them.
- An installation without the new setting starts as on-premise.

## Server admin screen

A separate screen at `/server`, in the same app. The server admin lands there after sign-in. It has its own menu, and none of the normal app (no Sandbox, Boards, OpenView, OpenComms, Manage or Access). Each action asks for a confirmation, and dangerous actions ask for the password again.

| Page | Shows | Actions |
|---|---|---|
| **Overview** | One sentence: is everything well? Then what needs attention: a part or a background worker that stopped, failed jobs, email failures, the last backup and its copy outside the server, disk, memory, errors and registrations of today, waiting updates | Go to the page of the problem |
| **Live** | The present graphs: processor, memory, disk, database connections and request times. The state of the background workers, and 30 days of outages. New: network and live connections | Change the time span |
| **Errors** | New page: server errors with code and time, grouped by kind. No business text. Today they are only in the support file | Download the support file |
| **Jobs** | Waiting, running and failed jobs by kind and by organization, as counts | Try a server job again |
| **Backups** | Whole-server backups, and from C10 the copies in other places | Back up now, change the schedule |
| **Organizations** | Name, owner, plan, people, storage, last activity, status | Pause, resume, make or restore a backup without opening it, delete after the waiting time |
| **Accounts** | Email, name, plan, own organization, last sign-in, status | Give or change a license, disable, end sessions |
| **Licenses** | The numbers of each level: people, files, records, emails, backup days | Change a number |
| **Registration** | Mode, registrations for each day, refused tries, codes | Set the mode: closed, with a code, or open |
| **Security** | Failed sign-ins, lockouts, server events | Edit the server rules |
| **Email** | State and failures. Returned emails come with C11 | None at first. The page shows the SSH command that changes the mail server and sends a test |
| **Updates** | Version, new release | None. The update runs over SSH |

Most parts exist today inside Manage. C1 moves them behind a new access check that needs no organization.

**Counterargument:** a fault in the customer app can open this screen, and an outage closes it. **Solution:** a server check on each route, one test that calls each server route as an organization owner, and mandatory two-step sign-in. For an outage, the status page, the alerts and the SSH commands stay.

## Accounts, organizations and plans

The exact rules are in [cloud-accounts.md](../specs/cloud-accounts.md). In short:

1. **A license belongs to the account.** No license means **Free**. The levels are the present editions: Free has the Desk limits, and the paid levels are Office and Headquarters.
2. **The owner's license sets the limits of their organization**, for all people in it. A member with a license brings nothing into another person's organization.
3. **Joining is free and has no limit.** Each account can own one organization.
4. **When a license ends:** 14 days of grace, 30 days of warnings, then Free. Above the Free limits, members and guests can read only, and administrators can still change and remove things. **An unpaid license never deletes data.**
5. **Change of owner.** The owner offers the organization to a member, and that person accepts. The license of the new owner applies from then.

**Counterargument to a license on the account:** a company pays, and then the person who owns the account leaves with the license and the organization. **Solution:** the change of owner, advice to register the owner with a company address, and a written rule for a company that proves its ownership. **What this removes:** one plan that covers a group of companies.

**Counterargument to a Free level for always:** each free organization uses a small server and brings no money. **Solution:** the Desk limits, 200 MB of files, an end for unused ones (6 months without a sign-in, two emails, then deletion 30 days later), and a maximum number of accounts.

**Status of an organization:** `active`, `paused` (by the server admin), `closing` (its owner asked for deletion, 30 days to change their mind). Each place that checks for a deleted organization also checks the status: requests, live events, live messages, invitations and background jobs. A pause stops requests within one minute and open chats within 5 minutes.

**Isolation (G7).** The review looks at each route group, background job, live message, file path, audit row and shared account with two real organizations. Findings go to the owner in private (SEC-R1). All of them are fixed before a second organization joins. A second, shorter pass (C9) covers the new code of C3 to C8.

**Fair use of one server.** Background work takes turns between organizations. Each level has a storage limit and an email limit. The [rate limit plan](api-rate-limits.md) (G8) goes live before the closed test.

**Sign-in rules (G6).** All accounts share one rule for passwords and sessions, because one account can belong to several organizations. The two-step rule and the network address list stay with each organization. An organization acts on the membership of a person, and not on the account.

## Registration and joining

**Decided: open registration.** Anyone can register, then make an organization or join one.

```text
Website "Create account"
  → app /register: email, name, "I accept the terms", bot check
  → "Check your email." (the same text for each email)
  → link in the email → set a password → signed in, on Free
  → "Create an organization"  or  "Join with a link"

Invite link /join#<code>
  → shows the organization name
  → signed in: Join      new person: register first, then Join
  → an administrator approves, if approval is on → member
```

The rules for registration, invite links, approval and limits are in [cloud-accounts.md](../specs/cloud-accounts.md#rules-accounts-and-registration). The page never says that an email exists already. Registration has three modes: `closed`, `code` and `open`. The server admin changes the mode at once, for example during an attack.

**Counterargument to open registration:** bots, spam and people with bad intentions also come, and one person handles all of it. **Solution:** start with codes for people you know (Gate 1), open it after the bot check and the load test (Gate 2), and keep the switch.

**Counterargument to shared links:** a link gets into the wrong hands. **Solution:** approval is on, the link ends, and a new member sees no department. A new member does see the Company Board and the list of members.

## Backups of one organization

The owner and the administrators of an organization find **Backups** in Manage. This is a new feature. It is not the whole-server backup.

| Part | Rule |
|---|---|
| Content | All records, boards, sheets, messages, settings, files and the audit history of the organization |
| Never in it | Another organization, passwords, sessions, two-step secrets, licenses, server tables, or the other organizations of its people |
| How it is made | A background job with the normal database role, bound to that one organization. It exports a fixed list of tables, and takes only rows and files that carry this organization's ID. Rows without an organization stay out. The database rules are the second check. One job at a time. |
| People in it | Name, email, role and groups, from a fixed list of columns |
| Schedule | Free: by hand, once a day, kept 7 days. Office: each day, kept 14 days. Headquarters: each day, kept 30 days. The page Licenses can change these numbers |
| Download | The owner and administrators, with the password again and two-step sign-in. The file passes through the app, never through an open link. The audit list and a notice to the owner record each download. C12 adds an email. |
| Restore | Into a new organization of the same owner. The owner has two organizations for that short time, and the old one closes when the owner confirms. Never over live data, because people share accounts between organizations and the audit history only adds new entries. |

**The server admin and the backup of one organization (D1).** The server admin can start such a backup and can restore one into the owner's list, for example after a mistake of the customer. The screen shows only date, size and state. The app gives this account no download and no look inside, so rule AC-2 stays true. The owner gets a notice each time.

## Pause and delete

| Action | Who | What happens |
|---|---|---|
| Pause, resume | Server admin | All work in the organization stops; a message names the support address. The owner can still download a backup, unless the law forbids it. |
| Delete an organization | Its owner | 30 days of waiting, then a job removes the rows, the files, the backups and the memberships. |
| Delete an account | The person | Refused while the account owns an organization. Personal audit and security rows go too. |
| Delete for a serious breach of the terms | Server admin | The same waiting time and the same job. |

- The delete code starts from `reset/organization.py`, `reset/organization_execution.py` and `sample/removal.py` in `backend/operations/`. That code now accepts sample organizations only, needs a stopped API, and counts the rows of all organizations at the end. The new job checks only its own organization.
- A deleted organization stays in old whole-server backups until they expire. The contract says how long.
- After a restore, the server admin runs the deletions again that happened after the backup. The list of deleted IDs is outside the database.

## Website and address

The website (separate repository, static pages) becomes the landing page. It already has home, product, pricing, download, about, contact, privacy and guide pages. It is not open to search engines yet, and its contact page is closed.

| Need | Change | When |
|---|---|---|
| Address | Buy one domain. `www` is the website, `app` is the system. The status page uses the free address of its provider. | C11 |
| Contact | A real support address on the domain. | C11 |
| Legal pages | See [Privacy and contracts](#privacy-and-contracts). | C14 |
| Main button | "Create account" links to `/register` in the app. "Sign in" links to the app. | C18 |
| Pricing page | Add a Cloud tab next to the self-hosted editions. | C18 |
| Search engines | Remove the block when the pages above are final. | C18 |

**Hosting.** The free Vercel plan is for non-commercial use only. Before the website sells anything, it moves to Cloudflare Pages (free). Cloudflare Pages needs the site as plain files. One file, `_headers`, holds the browser safety rules.

**Moving the system to the new address.** Point the new name at the server, change the address setting, get the certificate, and update the sign-in service address and the email links. People sign in again. C11 adds one server command for this, because no command changes the address today.

## Email

| | Amazon SES (recommended) | Resend |
|---|---|---|
| Price | $0.16 for 1,000 emails | Free: 3,000 a month, 100 a day |
| Start | AWS must approve the account first | Works on the first day |
| Another company with customer data | No, AWS is already one | Yes |

Both need your domain and three settings (SPF, DKIM, DMARC). They prove that an email really comes from you. **Counterargument:** AWS can refuse a new account. **Solution:** ask early, and use Resend if AWS refuses. The sign-in service and the C12 sender use standard mail settings, so the change is a setting.

- **Incoming mail.** Neither service has a mailbox. Forward `support@` to the owner's mailbox with Cloudflare Email Routing (free), and answer from the support address.
- **Bad addresses.** SES pauses an account that has many returned emails or spam reports. Turn on its suppression list and an alert for both rates.
- **Emails that do not exist yet:** someone wants to join, plan ends soon, backup downloaded, organization will be deleted, planned maintenance, and an incident notice. Slice C12 builds one sender for all of them.

## Running the service

**The server admin operates the server over SSH.** SSH accepts only one internet address, the server admin's, with a key file and no password. When that address changes, use Session Manager on the AWS website to get in. SEC-R8 stays: tools do not connect to the server, and the server admin runs each command.

### Whole-server backups

| Stage | Method | Data you can lose | Stop for users |
|---|---|---|---|
| Pilot, now | The nightly backup on the same disk | All of it, if the server is lost | Some minutes at 02:00 |
| C10 | The same backup, copied to S3, and a second copy on the owner's computer | Up to 24 hours | Some minutes at 02:00 |
| C15: before the first outside organization | A background job each hour: one consistent copy of the database and its files | Up to about 1 hour | **None. The system stays open** |

**Tool for C15: the present tools, without a new container.** The server exports one snapshot of the database, copies the files of that snapshot, and puts both in the encrypted store that exists today. [Its spec](../specs/cloud-online-backup.md) has the rules.

**Counterargument:** a tool that follows each change (Barman) loses only some minutes, not up to an hour. **Solution:** start with the hourly job, because the 2 GB server has no room for one more service, and stalled change files can fill its disk. Add such a tool when the server is larger or a customer needs it.

**Rules**

1. **Files and database must fit together.** Copy the database first, then the files. This is safe only when no file disappears between the two copies. Today a purge or a new logo removes the old file at once. C15 delays that removal until the next backup is complete.
2. Keep the private settings, the certificates (`caddy-data`) and `audit/seal-heads.json` in the backup set. A restore needs them.
3. Keep 30 days. Turn on versioning in the backup storage. The server's key can add and mark files as deleted, but cannot remove old versions. A storage rule removes old versions after 45 days.
4. The recovery key is in a password manager and on paper, never in the AWS account.
5. Rehearse one restore each quarter, on a temporary server.

### Alerts

The checks run outside the server, so a dead server still sends an alert. Alerts go to email and to a phone app.

| Signal | Tool | Limit |
|---|---|---|
| The app and its parts answer (`/api/ready`) | UptimeRobot free: 50 checks, 5 minutes, status page, business use allowed | 2 failed checks |
| Backup and each copy finished | Healthchecks.io free: 20 checks | A failure at once; no signal for 26 hours |
| Disk, memory, certificate age | A small check on the server, which signals Healthchecks.io | Disk 80%, memory below 200 MB for 10 minutes, 14 days |
| A container that stopped, is unhealthy, restarted, or was stopped for memory | The same check | Any |
| Background workers (the app stores when each one last ran) | The same check | No run for 15 minutes |
| Email failures and server errors | The same check, from the app's stored data | Any email failure, 5 errors in 5 minutes |
| CPU credits of the small server | AWS CloudWatch alarm | Below 20% of the maximum |
| The hourly backup (from C15) | The same check | No finished backup for 3 hours |
| Cost | AWS Budgets | 50%, 80%, 100% |

The check must be small, because the 2 GB server earns only 24 seconds of processor time each minute.

**Not now:** monitoring tools on the server itself (Uptime Kuma, Grafana). They need memory that a 2 GB server does not have. The app already stores server errors for 30 days.

### Updates

A new command, `slateops-cloud update <tag>`, does these steps and stops at the first failure:

1. Check the disk space and the health.
2. Get the new release and all its images while people work.
3. Make a backup, and check its copy.
4. Show a maintenance page. Caddy has none today, so C13 adds it. Stop the API.
5. Run the role, database and file storage setup in the order of the install engine.
6. Start the API. Check `/api/ready`. Remove the maintenance page.

If step 5 or 6 fails, the command keeps the maintenance page and prints the restore step. Database updates go only forward.

- Update the cloud once a month, and at once for a security fix. Do it on Sunday between 02:00 and 04:00 Philippine time. Tell customers 48 hours before.
- Try each release first on a temporary server with a restored backup. A permanent test server can wait for about ten customers.
- Restart the server in the same window when system updates ask for it.
- A second new command, `slateops-cloud resize`, sets the database memory for a larger server. No command does this today.

### Capacity

No customer number is known. The pilot shows about 60% memory use on the 2 GB server with one person.

1. **Test:** run a load-testing tool (k6) on a temporary copy of the server, with invented data and several organizations. Steps of 5, 10, 20, 40 and 60 people. Each step holds for 10 minutes. The server admin starts it, never against the live server.
2. **Pass:** fewer than 1% errors, 95% of reads under 1 second and of writes under 1.5 seconds, no restart, and more than 200 MB of free memory.
3. **Known limit:** one API process holds at most 56 live update connections, and 4 for one person. Chat and sheet presence use a different service with its own limit of 500. The 60-person step passes this limit, so the test also shows what people see then.
4. **Growth order:** fix slow queries, then 4 GB of memory, then 8 GB, then more API processes, and last a separate database server. More API processes need a new look at the rate limits, the live graphs and the database connections, because each process keeps its own.
5. **Disk:** the files of all organizations must fit the disk with 30% free. Make the disk larger, or close registration, before this limit.

### Safety of the server

Only web traffic is open to everyone. SSH is open only to the server admin's address. Two-step sign-in protects the AWS root user, GitHub, the domain, the email service and the server admin account. Automatic security updates stay on. Do not send the app's traffic through Cloudflare yet: it can stop live updates and the automatic certificate renewal.

### Promise to customers

- Target: 99% each month, best effort, with no money back, planned maintenance not counted. That allows about 7 hours, so one bad night can break it. 99.9% allows 43 minutes, which one server with one person cannot promise.
- Support by email, Monday to Friday, 09:00 to 18:00 Philippine time, answer on the next working day.
- **An incident:** the status page changes by itself in 5 to 10 minutes. In support hours the server admin writes the first message within one hour, and at night on the next morning. Then: repair or restore, check, and write five lines about the cause.

## Privacy and contracts

This part is preparation, not legal advice. A Philippine lawyer checks it before the first outside customer.

- **Roles.** The customer decides about its data (personal information controller). The service processes it (personal information processor). For account and billing data, the service is a controller.
- **Data in Singapore** is allowed. The contract names the place and the companies that help (AWS, the email service, Cloudflare for the website and incoming support mail, later a payment company).
- **A data leak:** the customer must tell the National Privacy Commission and the people within 72 hours. The service promises to tell the customer within 24 hours.
- **Registration with the Commission** depends on size and kind of data. Below the limits, a sworn statement of exemption can apply. The lawyer confirms this.
- **The server admin** works on customer data only on request of the customer. This is a duty from the role of processor, and the [technical separation](#the-three-kinds-of-account) supports it.
- **All kinds of organizations can join,** also schools and clinics (decided). Their data about health and children is sensitive personal information, with stronger duties. Therefore the lawyer's check, the registration question and the agreement on data processing come before the first school or clinic enters real data. The on-premise edition stays the other choice.
- **Still refused:** card numbers. The service is also not offered to organizations in the EU, EEA or UK, because other laws apply there.

| Page or paper | Before |
|---|---|
| Terms of service, privacy notice, data processing agreement, acceptable use, list of helping companies, short security page | Gate 1, the first outside organization |
| Refund policy, business name, permits, tax registration, invoices | The first payment |

[data-and-privacy.md](../customer/data-and-privacy.md) describes the on-premise edition only. The cloud needs its own version.

## Plans and prices

All prices are proposals. No customer interview supports them yet.

| Level | Own organizations | People | Files | Other limits | A month |
|---|---|---|---|---|---|
| **Free** | 1 | 2, no guests | 200 MB | The Desk limits | $0 |
| **Cloud Office** | 1 | 25, and 50 guests | 10 GB | The Office limits | $59 |
| **Cloud Headquarters** | 1 | 100, and 200 guests | 25 GB | The Headquarters limits | $129 |
| Dedicated server | By agreement | By agreement | By agreement | | From $249 |

- The cloud costs more than the self-hosted edition ($39 and $89), because the price includes the server, the backups and the care.
- One price for the account, not for each person.
- All limits are starting values. The server admin changes them on the page Licenses. The load test (C16) confirms the file limits before the prices are public.
- **Payment** is decided later. Until then, the server admin gives each license by hand. The present proposal is Paddle, which sells and handles tax: 5% + $0.50 for each payment. It accepts sellers in the Philippines. Its list of payment methods does not show GCash. It needs a live website with prices, terms, privacy and refund pages. Its customer page lets people change a card, get invoices and cancel.

**Monthly cost** (Singapore, estimates with prices of 2026-12-30)

| | Now | About 5 paying customers | About 25 paying customers |
|---|---|---|---|
| Server on EC2 | $26, `t3.small`, 30 GB disk (credits pay) | $43, `t3a.medium`, 50 GB disk | $88, `t3.large`, 80 GB disk |
| Server on AWS Lightsail, after the credits | $12, 2 GB | $24, 4 GB | $44, 8 GB |
| Backups, two places | $0 to $1 | $1 to $2 | $4 (125 GB in total) |
| Domain, email | $1 | $1 to $2 | $2 |
| Status page on your own domain (optional) | $0 | $0 | $12 |
| **Total after the credits** | **$14** | **$28** | **$62** |

- One Cloud Office customer brings $55 after the Paddle fee. That is about twice the cost of the 4 GB server.
- The customer counts are assumptions, not capacity results. More files than about 2 GB for each customer cost extra disk and backup space.
- The lawyer, the permits and the accountant are separate costs, and they come before the first income.

## Order of work

The owner decided to build the parts inside the app first. Work outside the app (SSH, address, email service, website, legal, payment) comes after it. Sizes: S is 1 or 2 pull requests, M is 3 to 5, L is more than 5. Each slice gets a short spec, tests first, and its own pull requests.

**Inside the app (now, in this order)**

| Slice | Content | Size | Proof | Status |
|---|---|---|---|---|
| **C1** | [Permissions](../specs/cloud-permissions.md), slices P1 to P3, P5 and P6: `DEPLOYMENT_MODE`, the server admin without an organization, the `/server` screen, customer screens and texts, the separation command (G6) | L | AC-2, AC-3, AC-4 | Merged |
| **C2** | Slice P4 of the same spec: rights on the membership only, the private isolation review and its fixes (G7) | M | AC-1 | Merged |
| **C3** | [Accounts](../specs/cloud-accounts.md), slices S1 to S3: licenses, many organizations, change of owner, pause, the pages Accounts, Licenses and Organizations (G1, G2) | L | AC-6 without the file limit | Merged (S3: #410; S7 local license page: #411) |
| **C4** | Slices S4 to S6 of that spec: registration, invite links, approval, the page Registration, and recovery without a helper | L | AC-5 with a code, on phone and desktop | S4 (#412) & S5 (#413) merged; S6 open in PR #414 |
| **C5** | [Backup of one organization](../specs/cloud-organization-backup.md): make, schedule, download, restore (G5). Its spec decides about private conversations, because administrators cannot read those today | L | AC-7: each row and file has the right organization | **Next** (spec approved, not started) |
| **C6** | Delete organizations and accounts, with the backups of C5 (G3) | L | AC-9, with a count of rows and files | Not started |
| **C7** | File limits, a maximum number of accounts, and background work that takes turns | M | AC-6; one busy organization does not delay another | Not started |
| **C8** | Rate limits: the five slices of [their plan](api-rate-limits.md) (G8) | L | The checks in that plan | Not started |
| **C15** | [Whole-server backup as a background job](../specs/cloud-online-backup.md), while people work (G4), and the command that takes one organization out of it | L | AC-8; people work during a backup and see no stop | Spec approved, not started |
| **C9** | Second isolation pass over C3 to C8 and C15 | S | AC-1, AC-2, AC-3, AC-7 and AC-9 again | Not started |

C2 can start with C1, and must be complete before C3 is used on a server.

**Outside the app (later)**

| Slice | Content | Size | Proof |
|---|---|---|---|
| **C10** | Finish the pilot: slice S4 (copy to S3, disk alert), the second copy on the owner's computer, and the open checks of [Stage 2](cloud-one-server.md#stage-2-launch-the-pilot). Change the AWS account to the Paid plan. | S | AC-3 to AC-9 of the server plan |
| **C11** | Domain, SES, support mailbox, address change (G10). `slateops-cloud email` also asks for the sender address, because SES has a separate sign-in name | M | An email passes SPF, DKIM and DMARC; a reply from support arrives |
| **C12** | Message sender: a job on the server timer sends waiting emails. The API stays closed. | M | A sent message; the API still has no way out |
| **C13** | Alerts, status page, maintenance page, update and resize commands | M | AC-10; one update on a temporary server |
| **C14** | Legal pages and contracts. The app stores the agreement from C4 on. | S + lawyer | The lawyer's answer |
| | **Gate 1** | | |
| **C16** | Load test (G9) | S | AC-11 |
| **C17** | Bot check. It goes through a small relay with a fixed list of addresses. | M | A script cannot register; AC-5 in full |
| **C18** | Website: Cloud tab, buttons, new hosting, open to search engines | M | All links work; the prices match the app |
| | **Gate 2** | | |
| **C19** | Paddle: checkout, payment messages, license changes, customer page | L | A test payment changes the license of the account; a repeated message changes nothing |
| | **Gate 3** | | |

**Caution:** C10 protects the live pilot now: today its backups are only on its own disk. Keep only invented data there until C10 is done.

**Gates**

| Gate | Then |
|---|---|
| **Gate 1: closed test.** C1 to C15 are done. | Registration with a code, for up to 3 outside organizations that you know |
| **Gate 2: open registration.** C16 to C18 are done, with a security check of the new parts. For paid levels, also the business papers and the refund policy. | Anyone registers on Free. The server admin gives paid licenses by hand |
| **Gate 3: online payment.** C19 is done, with a security check of the payment messages. Paddle approved the account. The papers of Gate 2 are done. | Public launch |

**Counterargument to this order:** it is much work before one customer pays. **Solution:** show the pilot to two or three businesses now with invented data, and ask what they would pay. If nobody wants it, stop after C2. If they want it but not on a shared server, sell the on-premise edition.

**If the service closes:** customers get 60 days of notice, and can download their backups in this time. The terms say this.

## Decisions

**Decided by the owner (2026-12-30)**

| Decision | It replaces |
|---|---|
| One server admin, with an own screen and without access to any organization | The first account of the cloud server had both roles |
| Organization owners have full access to their own organization, and make backups of it | DEC-0022, item 3: only the operator handles backups |
| Open registration; people make an organization or join with a link | Invitation only |
| The license belongs to the account, and a Free level exists | DEC-0021 and DEC-0029: no free cloud plan. DEC-0022: one plan for one customer server |
| D1: the server admin can make and restore a backup of one organization, but cannot open or download it | |
| D2: Free has the present Desk limits, with 2 people | |
| D3: one own organization for each account, at each level | |
| D4: $59 for Cloud Office and $129 for Cloud Headquarters | DEC-0022: $125 and $250 |
| D5: owners and administrators make and download backups of their organization | |
| D6: an administrator approves each person from an invite link; the maker can switch this off | |
| D7: the closed test waits for backups that do not stop the system | |
| D8: the cloud and the self-hosted edition are independent. Neither waits for the other | DEC-0027: self-hosted first |
| D9: all kinds of organizations can use the cloud and the self-hosted edition | |
| D11: the website moves to Cloudflare | |
| D13: the second backup copy is on the owner's computer for now | |
| D15: an unused Free organization ends after 6 months, two emails and 30 more days. An account that had a license is never deleted this way | |
| The numbers of each level are on a page of the server admin screen | Limits only in the code |
| The owner runs each command on the live server over SSH. Tools and helpers only write the commands | |
| Work inside the app comes first, and work outside it later | The earlier order of slices |

**Later**

| ID | Question | Proposal | What it depends on |
|---|---|---|---|
| D10 | Which domain? | Buy one, about $11 a year | The product name |
| D12 | Which server after the credits end? | With sales: stay on EC2. Without sales: DigitalOcean, or close the service | Sales |
| D14 | How do customers pay? | Paddle, or invoices in pesos | The owner decides with all other payment work |
| D16 | Which email service with the domain? | Amazon SES, with Resend as the second choice | The domain |
| D17 | What do we promise customers? | See [Promise to customers](#promise-to-customers) | The closed test |

**Counterarguments to four decisions**

- **D1:** you can restore an organization but not check its content. The owner checks it.
- **D9:** a mistake with health or school data is more serious. The legal check comes first, and the agreement names the duties.
- **D13:** your computer can be off, lost or full. The S3 copy is the main one, and C10 adds an alert for a second copy that is older than 8 days.
- **D8:** one person works on two products. Each slice works for both editions, and only one slice is active at a time.

## Assumptions and unverified points

- Sizes are estimates. No slice has a spec yet.
- The competitor prices behind the price table come from public pages. No customer confirmed a price.
- The Lightsail firewall, snapshots, email rules and SSH access need a check before the move. Session Manager does not work there by default.
- All legal and tax statements need a lawyer and an accountant.
- The free plan limits of outside services can change. Check them again when a slice starts.

## Also update when slices ship

- [21-glossary.md](../architecture/21-glossary.md): server admin (now "installation owner"), organization owner, cloud mode, account plan, invite link, organization backup. The present rows name Core and Scale as the cloud plans, and forbid the word "plan" for an edition.
- [12-deployment-architecture.md](../architecture/12-deployment-architecture.md), [17-configuration.md](../architecture/17-configuration.md), and the "single-tenant" line in `docs/AGENTS.md`.
- `SECURITY.md`: the advice about separate installations, the server admin screen, and the missing rights of the server admin inside organizations.
- The company records in [Decisions](#decisions).
