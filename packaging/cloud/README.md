# One cloud server

These commands put Slate Operations on one Ubuntu server: the database, file storage, sign-in, the API, the web app and the backups. The plan, the limits and the open work are in [docs/plans/cloud-one-server.md](../../docs/plans/cloud-one-server.md). This path is for the owner's pilot. It is not a supported customer installation.

**Caution:** use invented data only, until Stage 3 of the plan is done.

| File | Purpose |
| --- | --- |
| `setup-host.sh` | Prepares a new server: swap space, Docker, Restic and automatic security updates |
| `slateops-cloud` | The command for the owner |
| `server.py` | The code of that command. It calls the steps of `packaging/engine` |

## Before you start

- A new Ubuntu 24.04 or 26.04 server (Intel or AMD) with 2 GB of memory and a 30 GB disk or more.
- A web address that points to the server. Let's Encrypt must reach ports 80 and 443 from the internet. For SSH, open port 22 only to your own network address. Open no other port.
- A GitHub token with only the `read:packages` permission, because the images are private.
- A release tag, for example `v1.2.3` or a test tag such as `v1.2.3-rc.1`.

## Install

Run each command on the server.

1. Get the release:

   ```bash
   sudo git clone --branch <tag> --depth 1 https://github.com/jayeuse/slateops.git /opt/slateops
   ```

2. Prepare the server:

   ```bash
   sudo /opt/slateops/packaging/cloud/setup-host.sh
   ```

3. Sign in to the image registry. Paste the token as the password:

   ```bash
   sudo docker login ghcr.io -u <GitHub user name>
   ```

4. Install:

   ```bash
   sudo slateops-cloud install
   ```

   The command asks for the address, the server admin email, the user name and the password. It
   writes `DEPLOYMENT_MODE=cloud`, creates the server admin without an organization, starts the
   system and takes the first backup. If it stops, run it again. It continues at the step that did
   not complete.

5. Save the backup recovery key in a password manager. The command shows it only once. If you lose it, `sudo slateops-cloud recovery-key` makes a new one.
6. Set up email. For Gmail, make an app password first:

   ```bash
   sudo slateops-cloud email
   ```

7. Sign in at the address. Turn on two-step sign-in, then import the license.

## Daily use

| Need | Command or place |
| --- | --- |
| Is the system healthy? How much memory is free? | `sudo slateops-cloud status` |
| Separate the earlier pilot server before cloud mode | `sudo slateops-cloud separate` (needs a new owner and one administrator without an end date in each other organization, and no running backup; passes the email through the environment, not arguments) |
| Recover a lost server admin password or two-step device | `sudo slateops-cloud recover-admin` |
| Back up now, or change the schedule | In the app: Manage, Backups. The server looks for work every 4 minutes. |
| Why did a command fail? | The command prints its log folder, in `/var/log/slateops` |
| Restart after system updates | `sudo reboot` when `/run/reboot-required` exists. The system starts by itself. |

**The backup is on the same disk as the data.** Until slice S4 of the plan is built, copy `/var/lib/slateops/backup/repository` off the server after important work. A copy is useless without the recovery key.

## A larger server

Stop the server at the provider, change its type, and start it. The address and the data stay. The database keeps the memory settings of the smaller size, which is safe. No command changes them yet.

## Restore

Follow [RESTORE.md](../../infra/supabase/RESTORE.md). Restore into a new installation, never over the existing one.
