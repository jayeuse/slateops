# Cloud service for many organizations

> **Status: proposed (2026-12-30).** Nothing in this plan is built. Each slice needs the owner's approval.

This plan turns the one-server pilot into a service that anyone can join. [cloud-one-server.md](cloud-one-server.md) covers the server itself. This plan replaces its Stage 3 list and keeps the gap IDs G1 to G10.

**Read first:** [The three kinds of account](#the-three-kinds-of-account), [Who sees what](#who-sees-what), [Decisions](#decisions), [Order of work](#order-of-work).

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
| AC-6 | The plan of the owner's account sets the limits of its organization. A plan of a member changes nothing there. When one account reaches a limit, other organizations see no effect. |
| AC-7 | An organization owner makes, downloads and restores a backup of the own organization. A check of each row and file finds nothing of another organization. |
| AC-8 | The server admin backs up the whole server. A copy exists outside the server and outside its provider account, and a rehearsal restores it. |
| AC-9 | An organization or an account can be deleted. After that, no row and no file of it stays in the live system, and other organizations are complete. |
| AC-10 | A stopped server, a failed backup, a full disk or low memory sends an alert within 15 minutes. A backup that never started sends one within 26 hours. |
| AC-11 | A load test on a copy of the server gives a number of people at work at the same time. Registration closes before that number is reached. |

## The three kinds of account

| | Server admin | Organization owner | Member or guest |
|---|---|---|---|
| Who | The owner of the product. **Only one exists.** | The person who made the organization, or who got it from the earlier owner | Anyone who joined |
| Screen | The [server admin screen](#server-admin-screen) | The normal app, with all of Manage and Access for the own organization | The normal app, with the access they got |
| Server: health, logs, whole backups, updates, registration | Everything | Nothing | Nothing |
| Business data | **Nothing, in no organization** | Everything in the own organization | What the owner or an administrator gave |
| Backups | The whole server | The own organization only | None |
| Plan | None needed | The own account's plan | The own account's plan, for an organization they make |

**Administrator** stays a role inside one organization: it helps the owner with people and settings. Backups, the plan, the change of owner and the end of the organization belong to the owner only.

**On-premise does not change.** The Windows installer makes one account that is server admin and also administrator of the one organization. In the code, the server admin is the row in `platform_operators`. New text uses the words "server admin" in place of "installation owner".

**Rules for the server admin account**

1. It has no membership, and the server refuses to add one. For daily work, the owner of the product registers a normal account like any customer.
2. The server refuses a second server admin. A command over SSH gives the account back when the password or the two-step device is lost. Register two devices for the two-step sign-in.
3. Two-step sign-in is mandatory.
4. Today the pilot's first account is server admin and also administrator of the first organization. C4 adds a command that gives this organization to a normal account and separates the two.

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
| Live graphs, logs, whole backups, update check and the installation support file, closed to customers | `backend/app/systems/manage/health/router.py`, `backups/router.py` |

**Missing**

| Area | Today | Slice |
|---|---|---|
| Server admin without an organization | The server pages need an account that is also an administrator of an organization | C4 |
| Second organization | Every edition refuses it (`require_first_organization`) (G1) | C5 |
| Plan for each account | One license file for the whole installation (G2) | C5 |
| A person makes an organization in the app; the owner gives it to another person | Only a server command makes one, and no owner change exists | C5 |
| Suspend and delete one organization or account (G3) | None for real organizations | C6 |
| Backup of one organization (G5) | None. A backup holds the whole server | C7 |
| Email that is not an invitation, a recovery or an email change | None. Only the sign-in service sends email | C8 |
| Registration, and a link that many people can use | None. Public sign-up is off in the sign-in service, and it stays off | C9 |
| Alerts, maintenance page, update command | None | C10 |
| Real address, email domain, support mailbox (G10) | A free address and a personal email account | C2 |
| Legal pages (G10) | A draft for the on-premise edition only | C11 |
| Whole backup while people work (G4) | The backup stops the system for some minutes | C14 |
| Known capacity (G9) | Not measured | C16 |
| Outside calls from the API | None. The app server has no way to the internet by design, so a bot check or a payment call cannot work yet | C17 |

## Who sees what

One setting, `DEPLOYMENT_MODE`, has the values `on_premise` (default) and `cloud`. The server decides, and the screen follows. In cloud mode, a server route answers 404 to all others. On-premise keeps its present answers.

| Screen or fact | Customer in the cloud | Server admin |
|---|---|---|
| Live graphs, logs, server details | Never | Yes |
| Health of each part, version, 30 days of outages | A short line: works, or has a problem. A link to the public status page | Yes |
| Public health address (`/api/ready`) | Only "ready" or "not ready", without the parts | The parts are in the server screen |
| Failed jobs, storage use and sign-in problems of an organization | Its administrators, own organization only | Counts only |
| Whole-server backups: state, schedule, history, download | Never | Yes |
| Backups of one organization | Its owner only | That a backup exists, its date and size. No download |
| Updates, license file, self-hosted prices | Never. The owner sees **Plan**: plan, use, end date | Updates: yes. The license file is not used on the cloud |
| Email page, email server state and the "set up email" notice | Never | Yes |
| Rules for passwords, sessions, lockout, and how long sessions and events are kept | Shown as facts | Edits them |
| Two-step rule and network address list of an organization | Its owner edits them | Never. The present right of this role ends in cloud mode |
| Active sessions of people | Administrators, own organization only | Can end all sessions of an account; sees no organization |
| Audit and security events | Own organization only | Server events only |
| Support file | Own organization only, without server facts | Yes, without business data |
| Switch for permanent deletion | Hidden. The page says what permanent deletion does | Yes |
| People, groups, profile, records, boards, messages, sheets, files | Yes, by access | **Never** |
| List of organizations and accounts, plans, use, registrations | Never | Yes: names, counts, dates |

**Words to replace in cloud mode:** "server PC", Windows and Start menu steps, "setup program", "license file", GitHub update links, and "the person who runs your server". The help guides need the same change.

**On-premise stays the same.** The same program serves both, so each cloud part needs a guard:

- `/register`, `/join`, `/server`, their API routes, the 404 answers, account plans and storage limits exist only in cloud mode.
- New containers (C8, C14, C17) are in their own cloud Compose project. `compose.yaml`, `compose.production.yaml` and `compose.installer.yaml` do not change, because the Windows installer and the backup tool depend on them.
- An installation without the new setting starts as on-premise.

## Server admin screen

A separate screen at `/server`, in the same app. The server admin lands there after sign-in. It has its own menu, and none of the normal app (no Sandbox, Boards, OpenView, OpenComms, Manage or Access). Each action asks for a confirmation, and dangerous actions ask for the password again.

| Page | Shows | Actions |
|---|---|---|
| **Overview** | One sentence: is everything well? Then what needs attention: a part that is down, last backup, disk, memory, errors and registrations of today, waiting updates | Go to the page of the problem |
| **Live** | The present graphs: processor, memory, disk, network, database connections, request times, background workers, live connections. 30 days of outages | Change the time span |
| **Errors and logs** | Server errors with code and time, grouped by kind. No business text | Download the support file |
| **Jobs** | Waiting, running and failed jobs by kind and by organization, as counts | Try a server job again |
| **Backups** | Whole-server backups, copies in other places, last rehearsal | Back up now, change the schedule |
| **Organizations** | Name, owner, plan, people, storage, last activity, status | Suspend, lift, delete after the waiting time |
| **Accounts** | Email, name, plan, own organization, last sign-in, status | Set the plan, disable, end sessions, reset two-step sign-in after an identity check |
| **Registration** | Mode, registrations for each day, refused tries, codes | Set the mode: closed, with a code, or open |
| **Security** | Failed sign-ins, lockouts, server events | Edit the server rules |
| **Email** | State, failures, returned emails | Send a test |
| **Updates** | Version, new release, waiting system restart | None. The update runs over SSH |

Most of the graphs, logs, health and backup parts exist today inside Manage. C4 moves them behind a new access check that needs no organization.

**Counterargument:** a fault in the customer app can open this screen, and an outage closes it. **Solution:** a server check on each route, one test that calls each server route as an organization owner, and mandatory two-step sign-in. For an outage, the status page, the alerts and the SSH commands stay.

## Accounts, organizations and plans

1. **The plan belongs to the account.** A new table `account_plans` holds one row for each account: plan, status, start, paid-until date, and later the payment references. A new account is on **Free**.
2. **The owner's plan sets the limits of the organization**, for all people in it. A member with a paid plan brings nothing into another person's organization.
3. **The levels are the present editions.** Free has the Desk limits, and the paid levels are Office and Headquarters. The app checks these limits today for the license file (`licensing/state.py`). In cloud mode it reads the plan of the owner's account instead, and any saved copy has the organization in its key.
4. **Joining is free and has no limit.** A person on Free can be a member of many organizations. A member counts in the people limit of that organization's owner.
5. **Own organizations:** one for each account at first, in every plan, as in the present editions (decision D3).
6. **When a paid plan ends:** 14 days of grace, 30 days of warnings, then Free. These are the present license states. Above the Free limits, the organization is read-only. Its owner can still remove things, make a backup and pay. **An unpaid plan never deletes data.**
7. **Change of owner.** The owner offers the organization to a member, and that person accepts. The plan of the new owner applies from then. The offer warns when that plan is too small.
8. **A license file of the on-premise edition does not work on the cloud, and a cloud plan does not work on-premise.** They are sold separately.

**Counterargument to a plan on the account:** a company pays, and then the person who owns the account leaves with the plan and the organization. **Solution:** the change of owner in point 7, advice to register the owner with a company address, and a written rule for a company that proves its ownership. **What this removes:** one plan that covers a group of companies.

**Counterargument to a Free level for always:** each free organization uses a small server and brings no money. **Solution:** the Desk limits, 200 MB of files, and an end for unused ones: after 6 months without a sign-in, two emails, then deletion 30 days later. Registration closes when the disk or the load reaches its limit.

**Status of an organization:** `active`, `read_only` (above the limits), `suspended` (by the server admin), `closing` (its owner asked for deletion, 30 days to change their mind). Each place that checks for a deleted organization also checks the status: requests, live events, live messages, invitations and background jobs. A suspension stops requests within one minute and open chats within 5 minutes.

**Isolation (G7).** The review looks at each route group, background job, live message, file path, audit row and shared account with two real organizations. Findings go to the owner in private (SEC-R1). All of them are fixed before a second organization joins. A second, shorter pass covers the new code of C4 to C12.

**Fair use of one server.** Background work takes turns between organizations. Each plan has a storage limit and an email limit. The [rate limit plan](api-rate-limits.md) (G8) goes live before open registration.

**Sign-in rules (G6).** All accounts share one rule for passwords and sessions, because one account can belong to several organizations. Two-step sign-in and the network address list stay with each organization.

## Registration and joining

**Decided: open registration.** Anyone can register, then make an organization or join one.

```text
Website "Create account"
  → app /register: email, name, "I accept the terms", bot check
  → "Check your email." (the same text for each email)
  → link in the email → set a password → signed in, on Free
  → "Create an organization"  or  "Join with a link"

Invite link /join/<code>
  → shows the organization name
  → signed in: Join      new person: register first, then Join
  → an administrator approves → member
```

| Rule | Detail |
|---|---|
| How an account is made | The app asks the sign-in service for it, as invitations do today. Public sign-up of that service stays off, so the app's limits cannot be passed by. |
| Same answer | The page never says that an email exists already. A known address gets an email that says "you have an account". |
| Modes | `closed`, `code` and `open`. The server admin changes the mode at once, for example during an attack. |
| Abuse | A bot check, limits for each network address and for the whole server, and a cleanup of accounts that never confirmed. |
| Agreement | The app stores who accepted which version of the terms, and when. |
| Making an organization | C5 moves `provision()` from the server command into the app, for the signed-in account. The short name gets a number when it is taken. |
| First hour | Choose a template, add a record, share the invite link. |

**Invite links**

| Rule | Detail |
|---|---|
| Who makes them | The owner and administrators, in Access. |
| What they give | The role Member or Guest, never Administrator. A new member has no access to a department until someone gives it, as today. |
| Limits | They end after 7 days and after 25 people, unless the maker changes this. The maker can turn a link off. |
| Approval | An administrator approves each person. The maker can switch this off for a link. |
| Full organization | The page says that the organization has no free place, and tells its administrators. |
| Email invitations | Stay as today. Free accounts can send 10 a day, so that nobody uses them for spam. |
| Leaving | A person can leave an organization alone. The owner must give it away or delete it first. |

**Counterargument to open registration:** bots, spam and people with bad intentions also come, and one person handles all of it. **Solution:** start with codes for people you know (Gate 1), open it after the bot check, the rate limits and the load test (Gate 2), and keep the switch.

**Counterargument to shared links:** a link gets into the wrong hands. **Solution:** approval is on, the link ends, and a new member sees no department.

## Backups of one organization

The owner of an organization finds **Backups** in Manage. This is a new feature. It is not the whole-server backup.

| Part | Rule |
|---|---|
| Content | All records, boards, sheets, messages, settings, files and the audit history of the organization, and the names, emails and roles of its people |
| Never in it | Another organization, passwords, sessions, two-step secrets, or the other organizations of its people |
| How it is made | A background job reads through the database rules of that one organization, so the database itself refuses other rows. One job at a time. |
| Schedule | Free: by hand, once a day, kept 7 days. Office: each day, kept 14 days. Headquarters: each day, kept 30 days |
| Download | The owner only, with the password again and two-step sign-in. The file passes through the app, never through an open link. The audit list and an email to the owner record each download. |
| Restore | Into a new organization of the same owner. The old one closes when the owner confirms. Never over live data: accounts are shared, and the audit chain accepts only new rows. |

**Should the server admin have backups of one organization? Recommendation: no.** Such a file is the customer's data in your hands, and this is the access that you do not want. The whole-server backup is encrypted and covers a lost server. **What this removes:** you cannot repair one organization by yourself. **Solution:** when a customer lost its data and has no own backup, a command on a temporary server takes that organization out of a whole backup and puts the file into the owner's own list. The server admin gets a "done", not the file.

## Suspend and delete

| Action | Who | What happens |
|---|---|---|
| Suspend, lift | Server admin | All work in the organization stops; a message names the support address. The owner can still download a backup, unless the law forbids it. |
| Delete an organization | Its owner | 30 days of waiting, then a job removes the rows, the files, the backups and the memberships. |
| Delete an account | The person | Refused while the account owns an organization. Personal audit and security rows go too. |
| Delete for a serious breach of the terms | Server admin | The same waiting time and the same job. |

- The delete code starts from `backend/operations/reset/organization.py`. That code now accepts sample organizations only and needs a stopped API. Its final check counts the rows of all organizations, which fails while others work. The new job checks only its own organization.
- A deleted organization stays in old whole-server backups until they expire. The contract says how long.
- After a restore, the server admin runs the deletions again that happened after the backup. The list of deleted IDs is outside the database.

## Website and address

The website (separate repository, static pages) becomes the landing page. It already has home, product, pricing, download, about, contact, privacy and guide pages. It is not open to search engines yet, and its contact page is closed.

| Need | Change | When |
|---|---|---|
| Address | Buy one domain. `www` is the website, `app` is the system. The status page uses the free address of its provider. | C2 |
| Contact | A real support address on the domain. | C2 |
| Legal pages | See [Privacy and contracts](#privacy-and-contracts). | C11 |
| Main button | "Create account" links to `/register` in the app. "Sign in" links to the app. | C18 |
| Pricing page | Add a Cloud tab next to the self-hosted editions. | C18 |
| Search engines | Remove the block when the pages above are final. | C18 |
| Home page text | It invites schools and clinics. That conflicts with decision D9. | C18 |

**Hosting.** The free Vercel plan is for non-commercial use only. Before the website sells anything, move it to Cloudflare Pages (free), or pay for Vercel Pro ($20 a month). Cloudflare Pages needs the site as plain files, with its browser security rules in one `_headers` file.

**Moving the system to the new address.** Point the new name at the server, change the address setting, get the certificate, and update the sign-in service address and the email links. People sign in again. C2 adds one server command for this, because no command changes the address today.

## Email

| | Amazon SES (recommended) | Resend |
|---|---|---|
| Price | $0.16 for 1,000 emails | Free: 3,000 a month, 100 a day |
| Start | AWS must approve the account first | Works on the first day |
| Another company with customer data | No, AWS is already one | Yes |

Both need the domain and three standard domain records (SPF, DKIM, DMARC), so that emails do not land in spam. **Counterargument:** AWS can refuse a new account. **Solution:** ask early, and use Resend if AWS refuses. The sign-in service and the C8 sender use standard mail settings, so the change is a setting.

- **Incoming mail.** Neither service has a mailbox. Forward `support@` to the owner's mailbox with Cloudflare Email Routing (free), and answer from the support address.
- **Bad addresses.** SES pauses an account that has many returned emails or spam reports. Turn on its suppression list and an alert for both rates.
- **Emails that do not exist yet:** "you have an account", someone wants to join, plan ends soon, backup downloaded, organization will be deleted, planned maintenance, and an incident notice. Slice C8 builds one sender for all of them.

## Running the service

**The server admin operates the server over SSH.** SSH accepts only one internet address, the server admin's, with a key file and no password. When that address changes, AWS Session Manager in the AWS web console is the second way in. SEC-R8 stays: tools do not connect to the server, and the server admin runs each command.

### Whole-server backups

| Stage | Method | Data you can lose | Stop for users |
|---|---|---|---|
| Pilot, now | The nightly backup on the same disk | All of it, if the server is lost | Some minutes at 02:00 |
| C0: before the first outside organization | The same backup, copied to S3, and a second copy at Backblaze B2 | Up to 24 hours | Some minutes at 02:00 |
| C14: before open registration | Online database backup that follows each change, and a file copy every 15 minutes | Database: some minutes. Files: 15 minutes | None |

**Tool for C14: Barman, in its own container.** It copies the running database over the normal database connection, and it follows each change. The database image, its Compose file and the on-premise edition do not change. The container has no way to the internet. A job on the server encrypts its output and copies it out.

**Counterargument:** if Barman stops, the database keeps its change files for it, and the disk can fill. **Solution:** the image already limits those files to 512 MB, and an alert shows a stopped Barman. After that limit, the tool needs a new full backup. pgBackRest is the second choice, but it must run inside the database container, so it needs an image of our own.

**Rules**

1. **Files and database must fit together.** Copy the database first, then the files. This is safe only when no file disappears between the two copies. Today a purge or a new logo removes the old file at once. C14 delays that removal until the next backup is complete.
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
| Barman follows the database (from C14) | The same check | More than 15 minutes behind |
| Cost | AWS Budgets | 50%, 80%, 100% |

The check must cost little CPU time, because the 2 GB server earns only 24 seconds of CPU each minute. It must not start a new Python container each time.

**Not now:** monitoring tools on the server itself (Uptime Kuma, Grafana). They need memory that a 2 GB server does not have. The app already stores server errors for 30 days.

### Updates

A new command, `slateops-cloud update <tag>`, does these steps and stops at the first failure:

1. Check the disk space and the health.
2. Get the new release and all its images while people work.
3. Make a backup, and check its copy.
4. Show a maintenance page. Caddy has none today, so C10 adds it. Stop the API.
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

Only web traffic is open to everyone. SSH is open only to the server admin's address. Two-step sign-in protects the AWS root user, GitHub, the domain, the email service and the server admin account. Automatic security updates stay on. Do not put the Cloudflare proxy in front yet: it can cut quiet live connections and makes certificate renewal harder.

### Promise to customers

- Target: 99% each month, best effort, with no money back, planned maintenance not counted. That allows about 7 hours, so one bad night can break it. 99.9% allows 43 minutes, which one server with one person cannot promise.
- Support by email, Monday to Friday, 09:00 to 18:00 Philippine time, answer on the next working day.
- **An incident:** the status page changes by itself in 5 to 10 minutes. In support hours the server admin writes the first message within one hour, and at night on the next morning. Then: repair or restore, check, and write five lines about the cause.

## Privacy and contracts

This part is preparation, not legal advice. A Philippine lawyer checks it before the first outside customer.

- **Roles.** The customer decides about its data (personal information controller). The service processes it (personal information processor). For account and billing data, the service is a controller.
- **Data in Singapore** is allowed. The contract names the place and the companies that help (AWS, Backblaze, the email service, Cloudflare for incoming support mail, later Paddle).
- **A data leak:** the customer must tell the National Privacy Commission and the people within 72 hours. The service promises to tell the customer within 24 hours.
- **Registration with the Commission** depends on size and kind of data. Below the limits, a sworn statement of exemption can apply. The lawyer confirms this.
- **The server admin** works on customer data only on request of the customer. This is a duty from the role of processor, and the [technical separation](#the-three-kinds-of-account) supports it.
- **Refused in year 1:** health records, government ID numbers, data about children, and card numbers. The service is also not offered to organizations in the EU, EEA or UK.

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
- The file limits are starting values. The load test (C16) confirms them before the prices are public.
- **Payment.** First customers pay by invoice, and the server admin sets the plan of the account. Later, Paddle sells and handles tax: 5% + $0.50 for each payment. It accepts sellers in the Philippines. Its list of payment methods does not show GCash. It needs a live website with prices, terms, privacy and refund pages. Its customer page lets people change a card, get invoices and cancel.

**Monthly cost** (Singapore, estimates with prices of 2026-12-30)

| | Now | About 5 paying customers | About 25 paying customers |
|---|---|---|---|
| Server on EC2 | $26, `t3.small`, 30 GB disk (credits pay) | $43, `t3a.medium`, 50 GB disk | $88, `t3.large`, 80 GB disk |
| Server on AWS Lightsail, after the credits | $12, 2 GB | $24, 4 GB | $44, 8 GB |
| Backups, two places | $0 to $1 | $1 to $2 | $4 (125 GB in total) |
| Domain, email | $1 | $1 to $2 | $2 |
| Status page on the own domain (optional) | $0 | $0 | $12 |
| **Total after the credits** | **$14** | **$28** | **$62** |

- One Cloud Office customer brings $55 after the Paddle fee. That is about twice the cost of the 4 GB server.
- The customer counts are assumptions, not capacity results. More files than about 2 GB for each customer cost extra disk and backup space.
- The lawyer, the permits and the accountant are separate costs, and they come before the first income.

## Order of work

Sizes: S is 1 or 2 pull requests, M is 3 to 5, L is more than 5. Each slice gets a short spec, tests first, and its own pull requests. The table is in the order of work.

| Slice | Content | Size | Proof |
|---|---|---|---|
| **C0** | Finish the pilot: slice S4 (copy to S3, disk alert), the second copy, and the open checks of [Stage 2](cloud-one-server.md#stage-2-launch-the-pilot). Change the AWS account to the Paid plan. | S | AC-3 to AC-9 of the server plan |
| **C1** | `DEPLOYMENT_MODE`, the "Who sees what" table for customers, and cloud texts. The support address and status link are settings. | L | AC-3, AC-4: each server route as an organization owner |
| **C2** | Domain, SES, support mailbox, address change (G10) | M | An email passes SPF, DKIM and DMARC; a reply from support arrives |
| **C3** | Private isolation review of the present code, its fixes, and tests with two organizations (G7) | M | AC-1 |
| **C4** | Server admin: one account without an organization, the separation command, and the `/server` screen with Overview, Live, Errors, Jobs, Backups, Security, Email and Updates | L | AC-2 for each route; browser check |
| **C5** | Many organizations, `account_plans`, make an organization in the app, change of owner, the pages Organizations and Accounts (G1, G2, G6) | L | AC-6: two accounts with different plans |
| **C6** | Suspend and delete organizations and accounts (G3) | L | AC-9, with a count of rows and files |
| **C7** | Backup of one organization: make, schedule, download (G5) | L | AC-7 without the restore: each row and file has the right organization |
| **C8** | Message sender: a job on the server timer sends waiting emails. The API stays closed. | M | A sent message; the API still has no way out |
| **C9** | Registration with a code, invite links, approval, leaving, the Registration page | L | AC-5 on phone and desktop |
| **C10** | Alerts, status page, maintenance page, update and resize commands | M | AC-10; one update on a temporary server |
| **C11** | Legal pages, contracts, stored agreement | S + lawyer | The lawyer's answer |
| **C12** | Storage limits, email limits, and background work that takes turns | M | One busy organization does not delay another |
| **C13** | Second isolation pass over C4 to C12 | S | AC-1, AC-2 and AC-7 again |
| | **Gate 1** | | |
| **C14** | Whole-server backup while people work (G4), and restore of one organization | L | AC-7, AC-8 |
| **C15** | Rate limits: the five slices of [their plan](api-rate-limits.md) (G8) | L | The checks in that plan |
| **C16** | Load test (G9) | S | AC-11 |
| **C17** | Bot check. It goes through a small relay with a fixed list of addresses. | M | A script cannot register |
| **C18** | Website: Cloud tab, buttons, new hosting, open to search engines | M | All links work; the prices match the app |
| | **Gate 2** | | |
| **C19** | Paddle: checkout, payment messages, plan changes, customer page | L | A test payment changes the plan of the account; a repeated message changes nothing |
| | **Gate 3** | | |

**Gates**

| Gate | Then |
|---|---|
| **Gate 1: closed test.** C0 to C13 are done. | Registration with a code, for up to 3 outside organizations that you know, with a written notice about the 24-hour backup |
| **Gate 2: open registration.** C14 to C18 are done. For paid plans, also the business papers and the refund policy. | Anyone registers on Free. Paid plans by invoice |
| **Gate 3: online payment.** C19 is done. | Public launch |

**Start with C0, C1 and C4.** C1 and C4 protect what is online now, and give the server admin screen first.

**Counterargument to this order:** it is much work before one customer pays. **Solution:** show the pilot to two or three businesses now with invented data, and ask what they would pay. If nobody wants it, stop after C4. If they want it but not on a shared server, sell the on-premise edition.

## Decisions

**Decided by the owner (2026-12-30)**

| Decision | It replaces |
|---|---|
| One server admin, with an own screen and without access to any organization | The first account of the cloud server had both roles |
| Organization owners have full access to their own organization, and make backups of it | DEC-0022, item 3: only the operator handles backups |
| Open registration; people make an organization or join with a link | Invitation only |
| The plan belongs to the account, and a Free level exists | DEC-0021 and DEC-0029: no free cloud plan. DEC-0022: one plan for one customer server |

**Open**

| ID | Question | Options | Default and reason | Counterargument → solution |
|---|---|---|---|---|
| D1 | Does the server admin get backups of one organization? | A: no. B: yes | **A.** The file is the customer's data | You cannot help fast → the owner has own backups; a command returns lost data to the owner |
| D2 | What does Free contain? | A: the Desk limits (2 people). B: 5 people, other limits the same | **A.** The limits exist already, and protect the server | Two people are too few to try a team tool → a paid level can start with one free month |
| D3 | How many own organizations for each account? | A: 1 in each level. B: Free 1, Office 3, Headquarters 10 | **A.** The present limits count one organization | A person with two businesses pays twice → B later, with limits for the whole account |
| D4 | Which prices? | A: $59 and $129. B: $125 and $250 (DEC-0022) | **A.** The old prices assumed one server for each customer | Low prices are hard to raise → call them launch prices |
| D5 | Can administrators also make and download backups of their organization? | A: only the owner. B: also administrators | **A.** The file holds everything | The owner is on holiday → the daily backup runs anyway; change the owner for a long absence |
| D6 | Does an administrator approve each person who uses an invite link? | A: yes, can be switched off. B: no | **A.** Work data needs a check | It is slower than Discord → one tap from the notice |
| D7 | Does the closed test start before the whole backup runs without a stop? | A: yes, 3 organizations at most, with a written notice. B: no | **A.** You learn early. This softens a condition of the server plan | They can lose one day of work → two copies off the server and one proven restore first |
| D8 | Does cloud wait for self-hosted sales (DEC-0027)? | A: both, cloud in small steps. B: self-hosted first | **A**, but only C0, C1, C2 and C4 until the first Windows release ships | Split attention → one active slice at a time |
| D9 | May schools and clinics use the cloud in year 1? | A: no, on-premise only. B: yes | **A.** Data about children and health needs stronger rules | You lose customers → offer them the on-premise edition, and look again after the legal check |
| D10 | Buy a domain now? | A: yes, about $11 a year. B: later | **A.** Email, payment and trust all need it | The name can change → check first that no other company uses it |
| D11 | Where does the website live when it sells? | A: Cloudflare Pages. B: Vercel Pro | **A.** Free for this use | Moving costs work → try the plain-file build first; if it fails, pay Vercel |
| D12 | Which server after the credits end? | A: AWS Lightsail in Singapore. B: DigitalOcean in Singapore | **A.** Same bill, same email service, about the same price | Moving takes one evening → Stage 4 of the server plan, tried once before |
| D13 | Where is the second backup copy? | A: Backblaze B2. B: only the owner's computer | **A.** Free to 10 GB, and it runs without you | One more company holds data → the copy is encrypted, and the company is on the list |
| D14 | Which money for the first invoices? | A: pesos by bank or GCash, by hand. B: US dollars | **A.** The first customers are near you | Prices and tax need care → the accountant sets the invoice and the tax first |

## Assumptions and unverified points

- Sizes are estimates. No slice has a spec yet.
- The competitor prices behind the price table come from public pages. No customer confirmed a price.
- Barman with this database image is not tried. C14 starts with a short trial on the development stack.
- The Lightsail firewall, snapshots, email rules and SSH access need a check before the move. Session Manager does not work there by default.
- All legal and tax statements need a lawyer and an accountant.
- The free plan limits of outside services can change. Check them again when a slice starts.

## Also update when slices ship

- [21-glossary.md](../architecture/21-glossary.md): server admin (now "installation owner"), organization owner, cloud mode, account plan, invite link, organization backup. The present rows name Core and Scale as the cloud plans, and forbid the word "plan" for an edition.
- [12-deployment-architecture.md](../architecture/12-deployment-architecture.md), [17-configuration.md](../architecture/17-configuration.md), and the "single-tenant" line in `docs/AGENTS.md`.
- `SECURITY.md`: the advice about separate installations, the server admin screen, and the missing rights of the server admin inside organizations.
- The company records in [Decisions](#decisions).
