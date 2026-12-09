[Español](../es/install/backups-and-upgrades.md)

# Backups and upgrades

Everything Ocicat stores lives in **a single volume**, mounted at `/data`. Backups are made with the `ocicat backup` command, which ships inside the image. The commands in this guide are run in the `deploy/` folder (where your `docker-compose.yml` is).

> **Using PostgreSQL?** This guide is for the SQLite database (the default one). With PostgreSQL, `ocicat backup` does not copy the database: you copy it with `pg_dump` or with your provider's backups, and `secret.key` and the files with `ocicat backup --files-only`. The steps are in [PostgreSQL → Backups](postgresql.md#backups).

## Make a backup

With Ocicat running:

```sh
docker compose exec ocicat ocicat backup
```

It writes something like:

```
Backup created in /data/backups/20261116-060236 (492 KB).
```

The folder name (`20261116-060236`) is the backup's **stamp**: year, month, day, hour, minute and second.

### What it includes

- The **database** (`ocicat.db`), with the tasks, the people, the settings and the appearance.
- The **encryption key** (`secret.key`). Without it, the stored secrets (for example those of the **webhooks**, the notices Ocicat sends to another web address when something changes) cannot be read: Ocicat starts with a new key and **pauses the webhooks** until you change their secrets. The **GitHub integrations** do not work either: they answer `404` to every notice from GitHub until you use **Rotate secret** on each one (Integrations → GitHub) and paste the new secret into the repository's webhook. The **license key** cannot be read either: paste it again in Administration → License.
- The **files** (`files/`): the attachments and the logos, if they are stored on disk.
- The **module** installed in Administration → License (`extensions/module.ocicatmod`), if there is one (with S3 too: it lives on the data disk). On restore, the module ends up as it was in the backup: if the backup had none, the current one is set aside. The license key goes in the database, encrypted with `secret.key`: it is read with the one from the same backup. See [License and module](../license.md).
- A `manifest.json` that says what the backup holds, so it can be checked on restore.

### What it does not include

- **Attachments and logos stored in S3.** If you use S3 storage ([Configuration](configuration.md#s3-storage)), the backup only holds the database, the settings, `secret.key` and the module; the attachments **and the logos** are in the bucket. **The files in the bucket** (where the S3 service keeps the files) **have to be copied separately**, with your provider's tool (bucket versioning or replication). The command reminds you and tells you the bucket and the prefix.
- Caddy's certificates (they are requested again on their own).
- Your `.env` file: keep it yourself somewhere safe, it holds keys.

Ocicat keeps the **7 most recent full backups**; older ones are deleted automatically. Separately, before each migration during an upgrade, it saves a copy of the database (see below), with its own limit of 5.

### Files only: `--files-only`

`ocicat backup --files-only` makes the same backup **without the database**: only `secret.key`, `files/`, the module (`extensions/module.ocicatmod`, if there is one) and `manifest.json` (which says it is files only). It is the backup Ocicat makes when the database is PostgreSQL. `--files-only` backups are counted separately: Ocicat keeps the 7 most recent of each kind, so they never push out the full ones. They are restored with `ocicat restore --files-only <folder>`, which only replaces `secret.key`, `files/` and the module, and does not touch the database.

## Automatic daily backup

With `cron`, for example every day at 3:00 (edit with `crontab -e`):

```
0 3 * * * cd /path/to/ocicat/deploy && docker compose exec -T ocicat ocicat backup >> "$HOME/ocicat-backup.log" 2>&1
```

Change `/path/to/ocicat/deploy` to the real folder. The `-T` is needed because `cron` has no terminal. It runs from the `crontab` of a user who can use Docker (with `sudo crontab -e`, root's); the log stays in that user's folder.

## Get the backup off the server

Backups live in the **same volume** as the data. If the server's disk is lost, they are lost too. Move them somewhere else regularly:

```sh
docker compose cp ocicat:/data/backups/20261116-060236 ./copies/
```

(change the stamp to yours and create the `copies` folder first). Then upload it to wherever you keep your backups: another server, cloud storage, your computer. Copy **the whole folder**, with `manifest.json`: if anything is missing, Ocicat refuses to restore it and says so.

**Keep it where only you have access** (encrypted, if it is in the cloud): the backup holds `secret.key`, with which the stored secrets are read (the license key among them), and the database with everyone's passwords (hashed).

## Restore, step by step

Restoring **replaces everything there is now** with what the backup holds. What was there is not deleted: it is set aside (see step 4).

1. **Stop Ocicat.** Restoring with Ocicat running is not allowed.

   ```sh
   docker compose stop ocicat
   ```

   If Ocicat was cut off abruptly (a power cut, a `docker kill`), wait 30 seconds before step 2: Ocicat refuses to restore if it has had a heartbeat more recently than that. If the cut happened **during a migration**, the wait is up to 6 hours; the message explains it and says which file (`/data/.running`) to delete by hand if you are sure Ocicat is not running.

2. **Restore** (change the stamp to your backup's):

   ```sh
   docker compose run --rm --no-deps ocicat ocicat restore /data/backups/20261116-060236
   ```

3. **Start Ocicat.**

   ```sh
   docker compose start ocicat
   ```

4. **Check** that everything is fine. What was there before stayed in `/data/before-restore-<stamp>`, where the stamp is that of **the time you restored**, not that of the backup. When you are sure you do not need it, delete it:

   ```sh
   docker compose run --rm --no-deps ocicat rm -r /data/before-restore-20261116-071500
   ```

   (change the stamp to the one you have in `/data/before-restore-…`; you can see it with `docker compose run --rm --no-deps ocicat ls -a /data`).

### Restore a backup you keep off the server

This is what you do on a **new server**, or when you have lost the volume. Put the backup inside the volume, give it the right owner and restore. On a new server, Ocicat first has to be started **once** so that the container and the volume exist; then stop it:

```sh
docker compose up -d
docker compose stop ocicat
docker compose run --rm --no-deps ocicat mkdir -p /data/backups
docker compose cp ./copies/20261116-060236 ocicat:/data/backups/restored
docker compose run --rm --no-deps --user root ocicat chown -R 10001:10001 /data/backups/restored
docker compose run --rm --no-deps ocicat ocicat restore /data/backups/restored
docker compose start ocicat
```

The `mkdir` is needed on a freshly created volume, where the `/data/backups` folder does not exist yet (without it `docker compose cp` fails with “Could not find the file /data/backups”). The `chown` is necessary: `docker compose cp` leaves the files owned by root and Ocicat (which does not run as root) could not read them.

### If Ocicat will not let you restore

The command's messages say what is missing. The most common ones:

- **“Stop Ocicat before restoring”**: do step 1.
- **“The backup is incomplete”**: the folder is missing `secret.key` or some file its `manifest.json` says it holds. Copy it **whole** again and, if you uploaded it with `docker compose cp`, repeat the `chown` above (the files end up owned by root). **Your current data was not touched.**
- **“Ocicat is migrating the database…”**: wait for it to finish, or see step 1 if the server died while migrating.
- **“… is a files-only backup”** or **“… is a full backup”**: the folder is of the other kind. A backup made with `--files-only` is restored with `ocicat restore --files-only <folder>`; a full one, without the option.

## Interrupted restore: the `.restore-in-progress` file

Restoring moves folders around inside `/data`. If the process is cut half-way (power cut, full disk), it leaves a file, `/data/.restore-in-progress`, which means “there may be old and restored data mixed together here”. While it exists:

- **Ocicat does not start.** It says “A restore was interrupted half-way…”. Since the container has `restart: unless-stopped`, **it restarts over and over** until you resolve it. It is not a silent loop: each attempt writes the message to `docker compose logs ocicat`.
- `ocicat backup` and `ocicat restore` also refuse.

How to fix it, with the container stopped (`docker compose stop ocicat`):

1. Read the file, which says what is where:

   ```sh
   docker compose run --rm --no-deps ocicat cat /data/.restore-in-progress
   ```

   You will see four things: `previous` (the folder with what was there before and has already been set aside), `staging` (the prepared copy), `aside` (what has already been set aside) and `placed` (what has already been put in place from the copy).
2. Decide which to keep: **the backup** or **what was there before**. `/data` has to end up with `ocicat.db`, `secret.key` and `files/` **from only one of the two folders**, without the `ocicat.db-wal` or `ocicat.db-shm` of the other. Move what you need with `docker compose run --rm --no-deps ocicat mv …`. Delete nothing else until you have checked it.
3. Delete the file and start:

   ```sh
   docker compose run --rm --no-deps ocicat rm /data/.restore-in-progress
   docker compose start ocicat
   ```

### Undo a restore that already finished

If you restored and the backup was not the one you wanted, what was there before is still in `/data/before-restore-<stamp>`. **Undoing it is manual** (there is no command for it and no manifest): with Ocicat stopped, move `ocicat.db`, `secret.key`, `files/` and `database.json` from that folder to `/data` (setting aside what is there now first) with `docker compose run --rm --no-deps ocicat mv …`. If you do not move `database.json`, delete the one in `/data`: it says which database the files belong to and, if it does not match, Ocicat does not start (see below). If in doubt, back up what is there now first.

## The data folder belongs to one database

`/data/database.json` says which database the files in `/data` belong to (the kind and an identifier of the installation; never the address or a password). Ocicat writes it on its own and, if at startup the database does not match (you switched between SQLite and PostgreSQL on the same volume, or put another database), **it does not start**: the automatic cleanup would delete every attachment, logo and background as orphaned. `ocicat restore` sets it aside with the rest and Ocicat writes it again for the restored database. If you really want the folder to move to another database, start once with `OCICAT_ADOPT_DATABASE=<code>`, with the single-use code the message gives. On adopting, Ocicat deletes the random value the code comes from (`/data/.adopt-nonce`): after that the variable does nothing, not even after a `ocicat restore` or if you delete `database.json` (every future refusal asks for a new code), and you can remove it. The details are in [PostgreSQL → The data folder belongs to one database](postgresql.md#the-data-folder-belongs-to-one-database).

## Upgrade

1. Make a backup (above) and get it off the server.
2. Download the new version and restart:

   ```sh
   docker compose pull && docker compose up -d
   ```

3. Check that it started: `docker compose logs ocicat`.

If the new version brings database changes, **Ocicat first saves a copy of the database** (only with SQLite: with PostgreSQL there is no copy beforehand, see [PostgreSQL](postgresql.md#upgrade)) in `/data/backups/` (a file `ocicat-<date>-pre-<migration>.db`, where `<migration>` is the name of the first pending migration; the last 5 are kept) and then migrates. It does the same before applying the migrations of the module in Administration → License: those copies are called `ocicat-<date>-pre-ext-<id>.db` (with the module's id) and have **their own limit of 5**, so module upgrades never delete the copies made before upgrading Ocicat. That copy is of the database only, not of the attachments or the logos. A database from a **newer** version than the image's is not opened: Ocicat stops with a message instead of damaging it.

With https, the session goes in `__Host-ocicat_session` ([Session cookie](configuration.md#session-cookie)). If you change `OCICAT_PUBLIC_URL` from `http://` to `https://` or the other way round, **everyone has to sign in again once**. A Google or GitHub sign-in that is halfway through while you update (its state cookie is now `__Host-ocicat_oauth` on https) comes back as expired: start it again.

The image tag is `1.0` by default, so `docker compose pull` brings every 1.0.x update and never a newer line by surprise. To pin an exact version, put `OCICAT_IMAGE=ghcr.io/cactusdeck/ocicat:1.0.0` (or the version you want) in `.env`.

### Moving from 1.0 to 1.1

A new minor version is a conscious change. When 1.1 is published: read its notes in the [changelog](../../CHANGELOG.md), make a backup, change the tag in `.env` (`OCICAT_IMAGE=ghcr.io/cactusdeck/ocicat:1.1`) and run `docker compose pull && docker compose up -d`. If you use a signed module (Administration → License), it is built for one line (for example 1.0) and keeps working across 1.0.x; for 1.1, download the module for 1.1 first and upload it after the update.
