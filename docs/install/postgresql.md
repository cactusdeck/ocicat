[Español](../es/install/postgresql.md)

# PostgreSQL

By default Ocicat keeps its data in a SQLite file inside `/data` and nothing else is needed. If you would rather have a **PostgreSQL** server (for example, because your provider already gives you one with automatic backups), Ocicat works the same with **PostgreSQL 14, 15, 16 or 17**.

An installation with PostgreSQL **starts empty**: Ocicat does not move the data of a SQLite installation to PostgreSQL. If you already use Ocicat with SQLite, stay with it; switching from one to the other cannot be done from Ocicat yet.

**PostgreSQL uses a new data folder (a `/data` volume).** Do not reuse the one from a SQLite installation, nor the other way round: the attachments, logos and backgrounds in `/data` belong to **one** database, and with another one the cleanup would delete them as orphaned. Ocicat prevents it: it refuses to start (see [The data folder belongs to one database](#the-data-folder-belongs-to-one-database)).

There are two ways to set it up:

- **[With Ocicat's compose file](#with-ocicats-compose-file)**: Ocicat, PostgreSQL 16 and Caddy on the same machine, with `deploy/docker-compose.postgres.yml`. The simplest.
- **[With a PostgreSQL you already have](#with-a-postgresql-you-already-have)** (yours or a provider's): you create the database and give Ocicat its address.

## With Ocicat's compose file

`deploy/docker-compose.postgres.yml` is the same `docker-compose.yml` as the [installation with Caddy](README.md) with one more service, `db` (the official `postgres:16` image, with its own volume and a health check). Ocicat does not start until PostgreSQL answers. Neither of the two publishes ports: only Caddy reaches Ocicat, and only Ocicat reaches PostgreSQL.

1. In a **new** `deploy/` folder (not that of a SQLite installation you already have: the `/data` volume would have the same name and be the same one), create the `.env` as in the normal installation (`cp .env.example .env` and put your domain in `OCICAT_DOMAIN`).
2. Add these two lines to the `.env`:

   ```sh
   COMPOSE_FILE=docker-compose.postgres.yml
   POSTGRES_PASSWORD=paste-the-password-here
   ```

   `COMPOSE_FILE` makes **every** `docker compose` command in the guides use this file without having to type `-f`. For the password, generate one with:

   ```sh
   openssl rand -hex 24
   ```

   **Letters and digits only**: the password goes inside the database address and an `@`, `/` or `:` would break it. If you want another user or another database name, also set `POSTGRES_USER` and `POSTGRES_DB` (both `ocicat` by default) **before the first start**: PostgreSQL only uses them when it creates its volume.

3. Start:

   ```sh
   docker compose up -d
   ```

The compose file builds `OCICAT_DATABASE_URL` on its own (`postgres://ocicat:<password>@db:5432/ocicat`): do not write it in the `.env`. Check that Ocicat uses PostgreSQL:

```sh
docker compose exec ocicat node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>r.text()).then(console.log)"
```

It has to answer `{"ok":true,"database":"postgres"}`.

**The `/data` volume is still needed**: `secret.key` (the key the stored secrets are encrypted with), the attachments and logos (`files/`) and the backups `ocicat backup --files-only` makes live there.

## With a PostgreSQL you already have

### Create the database

Ocicat needs **a database of its own** and a user who is **its owner**. Connected to your server as an administrator (with `psql` or your provider's console):

```sql
CREATE ROLE ocicat LOGIN PASSWORD 'a-long-password';
CREATE DATABASE ocicat OWNER ocicat;
```

- **The user being the `OWNER` of the database is mandatory from PostgreSQL 15 on**: since that version, only the database owner can create tables in the `public` schema. With another user, Ocicat does not start (“permission denied for schema public”).
- Ocicat creates its tables in the **`public`** schema, which exists in every new database. Do not delete or rename it, and do not change the user's `search_path`: the tables refer to each other with that schema.
- You need neither superuser rights nor extensions.

If your provider creates the database for you from its panel, the user it gives you is normally already its owner. If it is not, ask for it or create the database with that user.

### The address: `OCICAT_DATABASE_URL`

Put this in the `.env` (or in your platform's variables panel):

```sh
OCICAT_DATABASE_URL=postgres://ocicat:a-long-password@db.example.com:5432/ocicat
```

It is `postgres://user:password@host:port/database` (`postgresql://` also works). If the password has special characters, write them encoded: `@` is `%40`, `/` is `%2F`, `:` is `%3A` and `#` is `%23`. Ocicat **never** writes the address or the password in its messages: when something fails it only says `host:port/database`.

Without `OCICAT_DATABASE_URL` (or with it empty), Ocicat uses SQLite. If you remove the variable from an installation with PostgreSQL, Ocicat does not start with a new SQLite over its data folder: see [The data folder belongs to one database](#the-data-folder-belongs-to-one-database).

### Encrypt the connection (TLS)

If PostgreSQL is on another machine, encrypt the connection by adding `sslmode` to the address:

- `?sslmode=require`: encrypts, but does not check the server's certificate.
- `?sslmode=verify-full`: encrypts **and** checks that the certificate belongs to the server you connect to. This is the recommended one. It works as it is if the certificate is signed by a public authority.

```sh
OCICAT_DATABASE_URL=postgres://ocicat:a-long-password@db.example.com:5432/ocicat?sslmode=verify-full
```

If your provider uses its own authority (it gives you a file such as `ca.pem` or `root.crt`), copy it to the data volume and name it in the address:

```sh
docker compose cp ./ca.pem ocicat:/data/ca.pem
```

```sh
OCICAT_DATABASE_URL=postgres://ocicat:a-long-password@db.example.com:5432/ocicat?sslmode=verify-full&sslrootcert=/data/ca.pem
```

Some providers (Neon, for example) add `channel_binding=require` to the address they give you. Ocicat's PostgreSQL client does not do _channel binding_: Ocicat removes that parameter, leaves a warning in the log and connects with the password (SCRAM-SHA-256) and whatever encryption `sslmode` asks for. Other parameters that only PostgreSQL's own tools understand (`gssencmode`, for example) make PostgreSQL reject the connection; the message names the parameter so you can remove it from the address.

## The data folder belongs to one database

The data folder (`/data`) holds the files of **one** database: the attachments, logos and backgrounds are in `files/` (or in your S3 bucket) and their rows in the database. Opened with another database (SQLite after PostgreSQL, another PostgreSQL database, a new empty one), no row would point at those files and the automatic cleanup would delete them as orphaned a minute after starting.

That is why Ocicat notes in `/data/database.json` which database the folder belongs to: the kind (`sqlite` or `postgres`) and a random identifier of the installation, which the database keeps too. **Never** the address or the password. Ocicat writes it on its own at the first start (also on a SQLite installation that upgrades to this version, without saying anything) and, at every start, **refuses to start** if it does not match:

- The folder belongs to a SQLite installation and now `OCICAT_DATABASE_URL` points at PostgreSQL (for example, because you turned on `COMPOSE_FILE=docker-compose.postgres.yml` in the `.env` of a SQLite installation), or the other way round: a PostgreSQL installation that lost `OCICAT_DATABASE_URL`. With `database.json`, Ocicat neither connects nor creates a new `ocicat.db`. If the folder belongs to a SQLite installation from before this version (with `ocicat.db` and without `database.json`), Ocicat opens PostgreSQL to read its identifier and refuses all the same, without deleting anything.
- The database is a different one: its identifier is not the folder's.
- The database is new or empty (nobody has set it up) and there are already stored files. Also without `database.json`: a new installation, with a new volume, that uses **the same S3 bucket and the same prefix** (`OCICAT_S3_PREFIX`) as another one, or a folder where the files were restored with `ocicat restore --files-only` **before** the database. With S3, each installation needs its own bucket or prefix. With PostgreSQL, if Ocicat already started on the database you meant to restore, it already created its tables in it: empty it with `dropdb` and `createdb` and restore the dump with `pg_restore`, as in [Restore](#restore), before starting again. To know whether there are files, Ocicat looks only at the first page of the bucket listing (one request), never the whole bucket.

The message explains what happened. What to do:

- **If you made a mistake**, put the previous database back (or remove `OCICAT_DATABASE_URL`) and start.
- **If you want a new installation**, use another data folder (another volume; with Ocicat's compose file, another `deploy/` folder or another `COMPOSE_PROJECT_NAME`).
- **If you really want this folder to move to the new database**, knowing that the other installation's files will be deleted, start **once** with `OCICAT_ADOPT_DATABASE=<code>`, with the 12-character code the message gives. The code comes from the database being opened (or, if the folder belongs to the other kind of database, from the database the configuration names: the SQLite file, or the PostgreSQL user, host, port and database, without the password), from what `database.json` says and from a random value Ocicat keeps in `/data/.adopt-nonce` (readable only by Ocicat) since the first refusal. Later refusals give the same code while that file exists. On adopting, Ocicat deletes `.adopt-nonce`, rewrites `database.json` for the database it opens and says so in the log. It also deletes it on any normal start. So a code already given is never valid again: not if you leave the variable set, and not if you later restore a backup or delete `database.json` and the folder goes back to an earlier state. A later refusal always asks for a new code. Any other value (`1`, an identifier, a code from another time) adopts nothing: Ocicat refuses and gives the right code. If Ocicat cannot write `.adopt-nonce`, it refuses without giving any code until you fix the data folder's permissions.

Also, while the database has nobody in it (before the initial setup), the cleanup deletes no files and says so once in the log.

`ocicat restore` (with SQLite) sets `database.json` aside with the rest: at startup, Ocicat writes it again for the restored database. With PostgreSQL, a dump restored with `pg_restore` carries the installation's identifier, so the folder still matches.

## Connections: `OCICAT_DATABASE_POOL`

Ocicat opens at most **10 connections** at a time, plus one more for the lock below. You change it with `OCICAT_DATABASE_POOL`, between `2` and `50`. Raise it only if you have many people using Ocicat at once and PostgreSQL allows those connections (check `max_connections` on your plan); lower it if your provider gives you few.

## One Ocicat per database

Ocicat runs as **a single process**. At startup it takes a lock on the database, on a separate connection. A second Ocicat with the same `OCICAT_DATABASE_URL` refuses to start with the message:

> Another Ocicat is already using this database (host:port/database)…

This keeps two servers from writing at once and corrupting the data. So:

- Do not scale Ocicat to several replicas on your platform: leave it at **one**.
- When upgrading, the platform has to **stop the old one before starting the new one**: while the old one keeps running, the new one does not start.
- The connection has to be a session one: directly to PostgreSQL, or to a PgBouncer in **“session”** mode. Poolers in “transaction” mode (PgBouncer in that mode and similar ones) **are not supported**: they spread the queries of one session over several server connections and the single-process lock would not hold.

Ocicat prepares short queries on each connection (prepared statements): that way each one costs one round trip instead of two. If there is a pooler or proxy between Ocicat and PostgreSQL that rejects named prepared statements, even in “session” mode, add `prepare=false` to the address and Ocicat will prepare none (it does not help with a pooler in “transaction” mode: that one is still not supported because of the lock):

```
OCICAT_DATABASE_URL=postgres://ocicat:a-long-password@db.example.com:5432/ocicat?prepare=false
```

If the address already has other parameters, join them with `&` (`?sslmode=verify-full&prepare=false`).

The lock lasts as long as that connection. If it is cut (PostgreSQL restarts, the provider does maintenance, the network drops), Ocicat notices at once or, at most, within 30 seconds (it checks every 30 s) and asks for it again on a new connection:

- If it gets it, it keeps working and says so in the log (“Ocicat got the PostgreSQL lock back…”).
- If PostgreSQL does not answer, it says so in the log and tries again after 1, 2, 4… seconds, up to every 30 s, for as long as needed.
- If meanwhile **another Ocicat** took the lock, this one stops in an orderly way with **exit code 3** (“Another Ocicat took the lock…”), so that two never write at once. If your platform starts it again, that start will be refused while the other one keeps running: find and stop the extra process.

At startup, Ocicat tries the connection up to 3 times in about 10 seconds and checks the version: with PostgreSQL 13 or older it does not start; with one newer than 17 it starts and leaves a warning in the log. The rest is in [Configuration](configuration.md#database).

## Backups

With PostgreSQL the backup has **two parts**, and you need both:

1. **The database**, with `pg_dump` or with your provider's automatic backups. `ocicat backup` does **not** copy it: if you run it on its own, it explains how to do it and exits with code 2.
2. **`secret.key` and the files** (attachments and logos), with `ocicat backup --files-only`. Without `secret.key`, the stored secrets (webhooks, GitHub integrations, the mail password, the license key) cannot be read.

### Make the backup

With Ocicat's compose file, from the `deploy/` folder and with Ocicat running:

```sh
(umask 077; docker compose exec -T db pg_dump -Fc -U ocicat ocicat > ocicat-$(date +%Y%m%d-%H%M%S).dump)
docker compose exec ocicat ocicat backup --files-only
```

The first command leaves the database in a file `ocicat-<date>.dump` in the folder you are in (if you changed `POSTGRES_USER` or `POSTGRES_DB`, change them here too). The `umask 077` makes it readable only by your user (permissions 0600, like the backups of `ocicat backup`): it holds the passwords (hashed) and the encrypted secrets, the license key among them: reading them takes the installation's `secret.key`, which goes in the `--files-only` backup. The second one creates `/data/backups/<stamp>/` with `secret.key`, `files/`, the module from Administration → License (if there is one) and a `manifest.json`, the same as a normal backup but without the database. Ocicat keeps the 7 most recent `--files-only` backups.

With an external PostgreSQL, run `pg_dump` from a machine that can reach the server (the `pg_dump` version has to be the same as the server's or newer):

```sh
(umask 077; pg_dump -Fc -h db.example.com -U ocicat -f ocicat-20261116-060236.dump ocicat)
```

`pg_dump` asks you for the password; for a `cron`, keep it in `~/.pgpass` instead of writing it in the command. If you use `sslmode`, put it in front: `(umask 077; PGSSLMODE=verify-full pg_dump …)`. If your provider makes automatic backups (with point-in-time recovery), you can use them instead of `pg_dump`; the `--files-only` part is still needed.

A daily backup at 3:00 with `cron` (change the path to yours):

```
0 3 * * * cd /path/to/ocicat/deploy && (umask 077; docker compose exec -T db pg_dump -Fc -U ocicat ocicat > "$HOME/ocicat-$(date +\%Y\%m\%d).dump") && docker compose exec -T ocicat ocicat backup --files-only >> "$HOME/ocicat-backup.log" 2>&1
```

As with SQLite, **get the backups off the server** regularly and keep them where only you have access: they hold `secret.key` and the database with everyone's passwords (hashed). How to take the folder out of `/data/backups` is in [Backups](backups-and-upgrades.md#get-the-backup-off-the-server).

### Restore

Restoring the database **replaces everything it holds**. Do it with Ocicat stopped and on an **empty** database (if you restore on top of a database with data, `pg_restore` fails half-way).

With Ocicat's compose file, from the `deploy/` folder (change the file and folder names to yours):

```sh
docker compose stop ocicat
docker compose exec -T db dropdb -U ocicat ocicat
docker compose exec -T db createdb -U ocicat ocicat
docker compose exec -T db pg_restore --no-owner --exit-on-error -U ocicat -d ocicat < ocicat-20261116-060236.dump
docker compose run --rm --no-deps ocicat ocicat restore --files-only /data/backups/20261116-060236
docker compose start ocicat
```

- `dropdb` deletes the current database. If you would rather keep it, make a `pg_dump` of what is there first.
- `pg_restore` with `--no-owner` leaves everything owned by Ocicat's user, and with `--exit-on-error` it stops at the first error instead of silently leaving a half-done database.
- `ocicat restore --files-only` only puts in the `secret.key`, `files/` and module from the backup; what was there stays in `/data/before-restore-<stamp>/`. It refuses with Ocicat running, and also if the folder is not a `--files-only` backup (a full SQLite backup is restored with `ocicat restore`, without the option).

With an external PostgreSQL it is the same: stop Ocicat, empty the database (drop it and create it with the same owner, or create another one and change `OCICAT_DATABASE_URL`), restore with `pg_restore --no-owner --exit-on-error -h <host> -U <user> -d <database> <file>.dump`, restore the files with `ocicat restore --files-only <folder>` and start Ocicat.

Always use the database and the files **from the same moment** (the two backups of the same night). A database newer than the files will have attachments that cannot be found.

## Upgrade

With SQLite, Ocicat saves a copy of the database before each migration. **With PostgreSQL there is no copy beforehand**: Ocicat updates the database directly and says so in the log. So, before upgrading, make the backup above (`pg_dump` and `ocicat backup --files-only`) and then:

```sh
docker compose pull && docker compose up -d
```

A database from a **newer** version than the image's is not opened: Ocicat stops with a message instead of damaging it.
