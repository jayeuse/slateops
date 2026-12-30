# Cloud on one server

> **Status: in progress (2026-12-30), PR #403.** Stage 1 slices S1 to S3 and S5 are built. The pilot server runs a test release; the Stage 2 checks and slice S4 are open. Each later stage needs the owner's approval.

This plan puts Slate Operations on one EC2 server with one database. Later, all customer organizations live in that one installation.

**Relation to [cloud-pilot.md](cloud-pilot.md).** That plan puts the database, Auth, Storage and Realtime on Supabase Cloud. This plan keeps them on the server. The owner approved it for the pilot in place of `cloud-pilot.md`, and decided that all cloud customers share one installation (D1). The Windows installer and the on-premise edition do not change.

## Contract

**Outcome.** The full system runs at a public HTTPS address on one low-cost EC2 server. The owner can test every feature there with a few people and invented data.

**Keep**

- The Compose stack, the images, the database schema and the authorization rules.
- The backup and restore tools, and their admitted Compose layouts.
- The default production settings, so on-premise installations see no change.

**Not doing**

| Item | Reason |
|---|---|
| Hosted Supabase (database, Auth, Storage, Realtime) | See [Where the database lives](#where-the-database-lives) |
| Registration and online payment | See [cloud-service.md](cloud-service.md) |
| A second server, Kubernetes, or a load balancer | One server is enough for the pilot |
| Arm servers | The release workflow builds `linux/amd64` images only |
| Real personal data in the pilot | Stage 3 must finish first |
| A second organization in the pilot | Production admits one organization until Stage 3 |

**Acceptance criteria**

| ID | Criterion |
|---|---|
| AC-1 | A phone on mobile data opens the address over HTTPS with a public certificate and no warning. |
| AC-2 | From another network, only ports 80 and 443 answer. Port 80 only redirects. |
| AC-3 | After a server reboot, `/api/ready` returns 200 with no manual step. |
| AC-4 | The memory gate passes on the real server (see [Server and cost](#server-and-cost)). |
| AC-5 | The nightly backup completes, and a copy exists off the server. |
| AC-6 | A backup restores into a new installation on a temporary second server, and a known record and file open there. |
| AC-7 | An invitation email and a password recovery email arrive and work. |
| AC-8 | Each row of the [feature matrix](#feature-matrix) has a recorded result. |
| AC-9 | A deliberate stop sends an alert that the owner receives. |
| AC-10 | An on-premise render without the new variables gives the same database settings as today. |

## Architecture

```text
Browser ──443──> Caddy ──> API and static frontend ──> PostgreSQL
                   │              │                       ▲
                   │              └──> gateway ──> Auth, Storage, Realtime
                   └──(live messages)──> gateway ──> Realtime
Timer ──> backup runner ──> encrypted Restic repository ──> copy off the server
```

- The server runs the seven services of the installer layout: `db`, `auth`, `storage`, `realtime`, `api-gw`, `api` and `caddy`. Studio is not started.
- The Compose files are `compose.yaml`, `compose.production.yaml` and `compose.installer.yaml`, in that order. The backup tool refuses other combinations, so this plan adds no new Compose file.
- The setup commands call the steps of the Windows install engine. They replace only the parts that need Windows: the release files, the local certificate authority and the backup drive.
- A native Linux host has no install, reboot or restore acceptance yet. AC-3 and AC-6 supply the first evidence.

## Where the database lives

**Decision: the database stays on the server.** Prices are from 2026-12-29.

| | All on the server | Supabase Free | Supabase Pro |
|---|---|---|---|
| Extra cost each month | $0 | $0 | From $25, not payable with AWS credits |
| Possible server saving | — | About one size (about $10, estimate) | About one size (about $10, estimate) |
| Database limit | The disk | 500 MB | 8 GB, then $0.125 per GB |
| File limit | The disk | 1 GB in total, 50 MB each | 100 GB in total |
| Idle behavior | Stays on | Pauses after 1 week without activity | Stays on |
| Backups | The in-app backups work | None | Daily, kept 7 days |
| Code change | None | Gaps C1 to C10 of `cloud-pilot.md` | The same gaps |

1. The five provider services use about 650 MiB when idle (development stack). To move them out saves one server size at most.
2. The database cannot move alone at low cost. Auth, Storage and Realtime use the same database, and the production start checks require `db:5432`.
3. **Risk:** if the server is lost, the database is lost with it. **Solution:** a nightly encrypted copy off the server, and one proven restore (AC-5, AC-6).
4. **Change this decision when** a lost day of data costs more than the Supabase Pro price, or when database care takes too much of the owner's time.

## Server and cost

Region: Singapore. On-demand Linux prices, 730 hours a month. Each total includes a 30 GB gp3 disk ($2.88) and one public IPv4 address ($3.65, billed also when the server is stopped).

| Server | Memory | Running time | Each month | Months for each $100 |
|---|---|---|---|---|
| **`t3.small` (start here)** | 2 GB | Always | $25.80 | 3.9 |
| `t3.small` | 2 GB | 8 hours, 22 days | $11.18 | 8.9 |
| `t3.small` | 2 GB | 12 hours a day | $16.17 | 6.2 |
| `t3a.medium` | 4 GB | 12 hours a day | $23.76 | 4.2 |
| `t3a.medium` | 4 GB | 8 hours, 22 days | $14.84 | 6.7 |
| `t3a.medium` | 4 GB | Always | $40.99 | 2.4 |

**Memory is the risk.** Today the production overlay reserves 2 GB for PostgreSQL shared buffers alone, because it assumes a 16 GB host. The present settings do not fit a 2 GB or 4 GB server. Slice S1 makes them adjustable.

| Setting | Default today | 2 GB server | 4 GB server |
|---|---|---|---|
| `shared_buffers` | 2 GB | 256 MB | 512 MB |
| `effective_cache_size` | 8 GB | 768 MB | 2 GB |
| `work_mem` | 16 MB | 4 MB | 8 MB |
| `maintenance_work_mem` | 512 MB | 64 MB | 128 MB |
| `FILE_PROCESSING_SLOTS` | 4 | 2 | 2 |
| `FILE_MEMORY_BUDGET_MIB` | 256 | 128 | 128 |
| Swap file | — | 4 GB | 4 GB |

The small-server values are starting values, not measured values.

**Part-time rows** need a start and stop schedule. The nightly backup runs at 02:00, so a stopped server runs the missed backup after its next start. The uptime monitor needs the same schedule, or it sends an alert each night.

**Memory gate (AC-4).** Use the 2 GB server for one hour: three people, one Excel import, one report and one backup. The gate passes when all of these are true:

1. No container restarts, and the kernel log shows no out-of-memory stop.
2. Available memory stays above 200 MB outside the backup.
3. Normal pages open in less than 2 seconds.

If the gate fails, stop the server, change its type to a 4 GB type, and start it. The disk, the address and the data stay.

**Cost controls**

1. Set the T3 credit mode to `standard`. The default mode, `unlimited`, bills extra CPU. In `standard` mode the server gets slow instead.
2. Create the budget alerts before the server.
3. An AWS account on the Free plan closes when its credits end or after 6 months, whichever is first. A cheaper row does not extend the 6 months. Change to the Paid plan before that date, and before real customers use the server.
4. On the Free plan, `t3a.medium` is possibly not available. The listed 4 GB type is `c7i-flex.large`, at about twice the hourly price.

## Services and accounts

| Need | Pilot choice | Before real customers |
|---|---|---|
| Server | EC2 `t3.small`, Ubuntu LTS, encrypted disk | A size from the load test |
| Address | A free DuckDNS name | An owned domain |
| Certificate | Let's Encrypt through Caddy | The same |
| Email | A Gmail account with an app password, port 587 | Amazon SES with the owned domain |
| Server access | SSH with a key, port 22 open only to the owner's address. AWS Session Manager is the second way in | The same |
| Backup copy | An S3 bucket, and a weekly copy on the owner's computer | The same, plus a copy at another provider |
| Uptime alert | A free external monitor on `/api/ready` | The same, with a second contact |
| Images | GitHub packages with a read-only token | The same |
| License | A Headquarters license that the owner issues | A license for each account |

`duckdns.org` is on the Public Suffix List, so other DuckDNS users do not use up the certificate limit of this name.

## Feature matrix

"Works" means that no code change is expected. Each row still needs its pilot proof.

| Area | On the cloud server | Pilot proof |
|---|---|---|
| **Access:** sign-in, sessions, lockout, two-step sign-in | Works | Sign in on a computer and a phone; lock and recover one test account |
| **Access:** invitations, recovery, email change | Needs email | AC-7 |
| **Access:** people, groups, guests, roles, service identities | Works; the license sets the seats | Guest cannot write; removed person loses access |
| **Sandbox:** departments, modules, fields, relationships, calculated fields | Works | Build one department from nothing |
| **Sandbox:** records, guards, simulations, test runs, publications, close and purge | Works; purge has its own switch | Create, edit, delete and restore records |
| **Sandbox:** automations, status paths, approvals, time rules | Works; needs the API to stay on | One rule on a change, one on time |
| **Boards:** kanban, calendar, Gantt, posts, attachments, record links | Works | Two people move the same card |
| **OpenComms:** conversations, files, moderation, templates, scheduled messages, export | Works through Caddy and Realtime | Live message and typing sign between two networks |
| **OpenComms:** link previews | **Does not work.** The API has no internet access | Confirm that a link stays plain text |
| **OpenView:** views, dashboards, charts, reports | Works | One report on 1,000 records or more |
| **OpenView:** Sheets, Excel import and export | Works; memory use is highest here | Import the largest expected file |
| **Platform:** files, search, notifications, live updates | Works; one API process holds about 56 live connections | Upload, search, and a live update in a second browser |
| **Manage:** organization, security settings, audit, jobs, system health | Works | Health page shows all parts ready |
| **Manage:** backups and exports | Works through the server's timer | AC-5, AC-6 |
| **Manage:** updates and licensing | License works. Updates are manual on this server | Import the license; do one manual update |
| **Appearance, profile, themes** | Works | Light, dark and phone width |
| **Sample data** | **Not available.** The sample command runs only in development | Enter or import invented data |
| **Windows settings program, local certificate pages** | Not used | — |

## Stage 1: prepare the code

| Slice | Change | Proof |
|---|---|---|
| S1 | Make the four PostgreSQL values in `compose.production.yaml` Compose variables. Keep the present values as defaults. | `tests/tooling/test_installer_compose.py`; AC-10 |
| S2 | Add a public certificate mode to `infra/caddy/generate_config.py`. It accepts only a domain name. Port 80 redirects, without the local certificate pages. | `tests/tooling/test_caddy_gateway.py`; `caddy validate`; a certificate from a test authority in the S3 run |
| S3 | Add the setup commands and one runbook for an Ubuntu server ([`packaging/cloud/`](../../packaging/cloud/README.md), contents below). They print no secret. | `packaging/cloud/tests`; a run in a disposable Linux environment; a second run changes nothing |
| S4 | Add the backup copy to S3, a "last good backup" signal to the external monitor, and a disk alert at 80%. | A stopped copy job raises an alert |
| S5 | After the owner's go-ahead, push the next test tag from the approved commit, as [the release process](../release-process.md) says. | Green CI, and both images in the package registry |

S1 to S3 are built, and S5 is done. S4 and a command for updates are not built.

S3 covers:

1. **System** (`setup-host.sh`): automatic security updates, a 4 GB swap file, Docker Engine with log rotation, and Restic.
2. **Application** (`slateops-cloud install`): private folders and their owners, generated secrets, the memory settings of the server's size, the role, schema and file storage setup, start order, and the first administrator. It calls the steps of `packaging/engine`, so the on-premise edition and the cloud server share one install path. A stopped install continues at the step that did not complete.
3. **Backups:** the repository on the server's disk, the first backup, the recovery key, and a timer that runs the backup runner every 4 minutes. One pass costs about 7 seconds of CPU time, and `t3.small` earns only 24 seconds a minute. The runner works in a container of the server image.

Notes for the builder:

- S1 is safe for backups, because a backup does not compare the database command.
- For S2, `disable_redirects` turns off only redirects. Caddy still gets certificates. Port 80 already has a redirect site behind `--trust-root`; reuse it.
- For S2, keep an empty owner-only TLS folder on the server. The production backup configuration requires the entry, and the copy step accepts an empty folder. The Caddy certificates are in the `caddy-data` volume, which the backup includes.
- For S3, `compose.installer.yaml` mounts `/etc/slateops/trust`. The folder must exist, also when it is empty.
- For S3, the installer checks that the address points to this server before the first certificate request, because failed requests count against a Let's Encrypt limit.
- The test release does not reach customers. Its draft stays unpublished.

## Stage 2: launch the pilot

**Caution:** do these steps in order. Do not create the first administrator before HTTPS works.

1. Create the budget alerts, the server role (Session Manager and the backup bucket only), and the backup bucket with versioning. The server role must not delete versions.
2. Launch the server: `t3.small`, Ubuntu 24.04 or 26.04 LTS (x86), 30 GB encrypted gp3, instance metadata version 2 only.
3. Set the firewall: allow 80 and 443 from everywhere, and 22 only from the owner's address. Allow nothing else.
4. Attach a fixed public address. Point the DuckDNS name at it.
5. Follow [the server runbook](../../packaging/cloud/README.md): clone the release tag, prepare the host, and install. The install starts the services in order, gets the certificate, creates the first administrator, and takes the first backup.
6. Check AC-1 and AC-2 from another network.
7. Turn on two-step sign-in. Import the Headquarters license.
8. Set the email account. Check AC-7.
9. Save the backup recovery key in a password manager.
10. Check the backup copy (AC-5) when S4 exists.
11. Reboot the server. Check AC-3.
12. Run the memory gate (AC-4).
13. Launch a temporary 4 GB Intel or AMD server. Restore the backup there with the same images (AC-6). Delete that server after the check. The pilot server has no memory for a second installation, and an Arm computer cannot supply the same images.
14. Stop the API for a short time. Check the alert (AC-9).

Then do the feature matrix (AC-8). Record each problem as an issue. Do not put security details in a public issue.

**Update procedure during the pilot**

1. Run a backup and wait for its copy.
2. Check out the new tag and pull its images.
3. Stop Caddy and the API. Run the role and schema setup. Start the API, then Caddy.
4. Check `/api/ready`, sign in, and change one record.
5. If the update fails, restore the backup. Do not run a down migration.

An update stops the system for some minutes. The nightly backup also stops it for some minutes. Both are acceptable in the pilot.

**Server access.** SEC-R8 lets a tool send traffic only to a local stack. The owner gave no exception (D2), so the owner runs each command on the pilot server.

## Stage 3: before the first real customer

[cloud-service.md](cloud-service.md) holds the full plan for this stage: its slices, order, gates and decisions. Each row needs its own spec and approval.

| ID | Gap today | Needed | Slice |
|---|---|---|---|
| G1 | Production admits one organization (`require_first_organization`, DEC-0050) | A cloud mode that admits many organizations | C3 |
| G2 | One license row sets the limits for the whole installation | A license for each account. The owner's license sets the limits of their organization | C3 |
| G3 | No way to suspend or remove one organization | Suspend and delete one organization or account | C3, C6 |
| G4 | A backup stops the system | Online backups with point-in-time recovery | C15 |
| G5 | A restore returns the whole installation | A backup and a restore for each organization, by its owner | C5, C15 |
| G6 | Password and session rules are installation-wide | One rule set for all accounts. The two-step rule stays with each organization | C1 |
| G7 | Isolation has tests but no independent review for this use | A security review of organization isolation, with private results | C2, C9 |
| G8 | The API rate limit plan is proposed | A decision on [api-rate-limits.md](api-rate-limits.md) | C8 |
| G9 | Capacity on this server is unknown | A load test, then a decision on server size and API processes | C16 |
| G10 | Free address and personal email account | An owned domain, SES, terms, and a privacy notice | C11, C14 |

**Counterargument to one shared server:** one failure stops all customers, and one bad restore affects all of them. **Solution:** G4, G5 and G7 are conditions for the first real customer, not later improvements. `SECURITY.md` also advises separate installations for organizations that must not share an installation owner. Offer the on-premise edition to those customers. Decision D7 of the new plan proposes a softer rule for the first invited organizations; the condition here stays until the owner decides.

## Stage 4: leave EC2 when the credits end

1. Prepare an Intel or AMD server at the new provider with the same setup script and the same release.
2. Lower the DNS lifetime. Stop the old system. Run the last backup.
3. Restore into the new server with a new Compose project and a new `SLATEOPS_INSTANCE_ID`. Follow [RESTORE.md](../../infra/supabase/RESTORE.md).
4. Check records, files and sign-in. Then change the DNS record.
5. Keep the old server stopped until the owner accepts the new one. People must sign in again.

DigitalOcean blocks outgoing mail on ports 25, 465 and 587. Use SES on port 2587 there.

## Decisions for the owner

| ID | Question | Options | Decision |
|---|---|---|---|
| D1 | Do all cloud customers share one installation? This replaces the direction of one installation for each paying customer (company record DEC-0022). | A: yes. B: only for the pilot | A |
| D2 | Who runs commands on the server? | A: an agent, after the exception. B: the owner | B |
| D3 | Which address does the pilot use? | A: DuckDNS. B: buy the domain now | A |
| D4 | Which email service does the pilot use? | A: Gmail. B: SES, which needs the domain | A |
| D5 | How does the server get the images? | A: a read-only token. B: public packages | A |

## Assumptions and unverified points

- The AWS account uses the credit-based Free plan or its Paid plan. The Billing console shows the plan and the expiry date.
- The 2 GB server is not proven. Only the memory gate can prove it.
- Third-party guides give a Gmail limit of about 500 messages a day. No Google page confirmed it.
- The price of a server one size below `t3.small` is an estimate (half of `t3.small`).

## Also update

- The status line of `cloud-pilot.md`, and each text that gives every cloud customer its own installation.
- `docs/AGENTS.md` (single-tenant target) and architecture document 12, when Stage 3 ships.
