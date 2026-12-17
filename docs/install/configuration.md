[Español](../es/install/configuration.md)

# Configuration

Ocicat is configured **with environment variables** (mail can also be configured from the application itself, see [Mail](#mail)). With the Caddy installation (`deploy/docker-compose.yml`) you set them in the `.env` file of the `deploy/` folder; on a platform, in the variables panel. After changing one, apply the change:

```sh
docker compose up -d
```

If a variable is badly written, Ocicat does not start and says in one line which one and how to fix it (see it with `docker compose logs ocicat`). Leave the variables you do not use commented out or absent.

## What is already set

With `docker-compose.yml` you do not have to touch these; they are explained so you know what they do.

| Variable            | What it does                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_DOMAIN`     | The domain, without `https://` or a slash. Caddy reads it and the compose file turns it into `OCICAT_PUBLIC_URL`. Only in the installation with Caddy.                                                                                                                                                                                                |
| `ACME_EMAIL`        | Email address for certificate notices. It can be empty. Only with Caddy.                                                                                                                                                                                                                                                                              |
| `OCICAT_IMAGE`      | Ocicat image. `ghcr.io/cactusdeck/ocicat:1.0` by default. Use it to pin an exact version (`:1.0.0`) or for an image built locally (`ocicat:local`).                                                                                                                                                                                                   |
| `OCICAT_PUBLIC_URL` | The https address people open Ocicat with, with no path and no trailing slash (`https://board.example.com`). With Caddy the compose file sets it; on a platform you set it. It is used for the links in emails, the MCP, signing in with Google or GitHub, and to check where live connections come from. `http://` is only allowed with `localhost`. |
| `PORT`              | Port Ocicat listens on inside the container. `3000` by default. If you change it, the proxy (Caddy or your platform) has to point at the new one.                                                                                                                                                                                                     |
| `OCICAT_DATA_DIR`   | Data folder. The image sets it to `/data`. Do not change it.                                                                                                                                                                                                                                                                                          |
| `OCICAT_WEB_DIR`    | Folder of the web interface. The image sets it to `/app/web`. Do not change it.                                                                                                                                                                                                                                                                       |
| `OCICAT_IN_DOCKER`  | The image sets it; **do not change it**. It makes error messages give Docker hints.                                                                                                                                                                                                                                                                   |

## Database

By default Ocicat keeps its data in a SQLite file, `/data/ocicat.db`, and nothing needs configuring. If you would rather have a **PostgreSQL** server (14 to 17), set `OCICAT_DATABASE_URL`. A new installation starts empty and with **its own data folder**: Ocicat does not move data from SQLite to PostgreSQL, and does not start with a database that is not that of its data folder (it notes it in `/data/database.json`) so that the cleanup does not delete its files. How to create the database, the compose file with PostgreSQL included and the backups are in the [PostgreSQL](postgresql.md) guide.

| Variable                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_DATABASE_URL`   | The PostgreSQL database, as an address: `postgres://user:password@host:5432/ocicat` (`postgresql://` also works). To encrypt the connection add `?sslmode=require`, or `?sslmode=verify-full` to check the certificate too. If the password has special characters (`@`, `/`, `:`, `#`), write them encoded (for example `@` is `%40`). Empty or unset: SQLite. Any other scheme → Ocicat does not start.                                                                                                                                                                                          |
| `OCICAT_DATABASE_POOL`  | How many connections Ocicat opens to PostgreSQL at once. `10` by default; between `2` and `50`. Ocicat uses one more, separately, for the lock explained below.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `OCICAT_ADOPT_DATABASE` | The single-use code (12 characters) Ocicat's message gives when it refuses to start with a database that is not that of its data folder. With it, the folder becomes that of the database being opened (the other installation's files will be deleted). Any other value adopts nothing. The code includes a random value kept in `/data/.adopt-nonce`, which is deleted on adopting: after that it does nothing, not even if a backup is restored or `database.json` is deleted. Remove it. See [The data folder belongs to one database](postgresql.md#the-data-folder-belongs-to-one-database). |

At startup, Ocicat:

- **Tries the connection up to 3 times in about 10 seconds.** If the server does not answer, or rejects the user or the password (that is not retried), Ocicat does not start and says in one line which server (`host:port/database`) and why. **It never shows the full address or the password.**
- **Takes a lock so as to be the only Ocicat on that database.** Ocicat runs as a single process: a second Ocicat with the same `OCICAT_DATABASE_URL` refuses to start (“Another Ocicat is already using this database”) until the first one stops. That is why the connection has to be a session one: directly to PostgreSQL or to a PgBouncer in “session” mode. Poolers in “transaction” mode are not supported.
- **Checks the version:** with PostgreSQL 13 or older it does not start; with one newer than 17 it starts and leaves a warning in the log.
- **Updates the database** if the Ocicat version is new. With PostgreSQL it **does not make the copy beforehand** that it makes with SQLite (it says so in the log): make your backups with `pg_dump` or with your provider's, and `ocicat backup --files-only` for `secret.key` and the files ([PostgreSQL](postgresql.md#backups)).

`GET /api/v1/health` answers `{"ok":true,"database":"postgres"}` (or `"sqlite"`): it says which database it uses, but not where it is. While Ocicat is shutting down it answers **503**, like every other new request.

## Mail

It is used for invitations, for password recovery and for email notifications. Without mail, Ocicat works, but those things do not. There are two ways to configure it; use **one**.

### From the screen (recommended)

Sign in as an installation administrator and open **Administration → Email**. Fill in the server, the port, the security (**TLS** on port 465, **STARTTLS** on 587, or **None**), the username, the password and the sender address and name, and save. The change applies from the next email on, with no restart. The **“Send test email”** button sends a message to your own address and the screen says whether it went out or what the server answered (without showing the password).

The password is stored encrypted with the installation's key (`/data/secret.key`; keep it with your backups) and is never shown again: the screen only says whether there is one. If you leave the field empty when saving, the previous one is kept. **Remove settings** leaves the installation without mail.

### With environment variables

If you set `OCICAT_SMTP_URL`, **the environment wins**: the screen shows the server as “Set by the environment”, read-only and without the password, and does not let you save another one; the test button keeps working. To go back to the screen, remove these variables and restart.

| Variable           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_SMTP_URL`  | Mail server, as an address: `smtps://user:password@smtp.example.com:465` (TLS) or `smtp://user:password@smtp.example.com:587` (STARTTLS, required: if the server does not offer it, the email is not sent). Only for a server on this same machine (`localhost`, `127.0.0.1` or `[::1]`, such as a test mail catcher) does `smtp://` send without encryption. To send without encryption to a server on another host, leave this variable unset and choose **None** in **Administration → Email**. It has to start with `smtp://` or `smtps://`; otherwise Ocicat does not start. If the password has special characters (`@`, `/`, `:`), write them encoded (for example `@` is `%40`). |
| `OCICAT_MAIL_FROM` | Sender: `Ocicat <no-reply@example.com>`. **Required if you set `OCICAT_SMTP_URL`.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The address cannot carry options that change encryption: if its query (after `?`) has `secure`, `requireTLS`, `ignoreTLS`, `opportunisticTLS`, `service` or any `tls.` option, Ocicat does not start. `smtps://` always means TLS and `smtp://` STARTTLS, which is also what **Administration → Email** shows. For another kind of connection, leave `OCICAT_SMTP_URL` unset and choose it in **Administration → Email**.

## Sign in with Google or GitHub

It is optional. Each service needs **both variables**; if one is missing, that button does not appear.

| Variable                      | What it does          |
| ----------------------------- | --------------------- |
| `OCICAT_GOOGLE_CLIENT_ID`     | Google client ID.     |
| `OCICAT_GOOGLE_CLIENT_SECRET` | Google client secret. |
| `OCICAT_GITHUB_CLIENT_ID`     | GitHub client ID.     |
| `OCICAT_GITHUB_CLIENT_SECRET` | GitHub client secret. |

When you create the application in Google (Google Cloud console, “Credentials”, OAuth client of type “Web application”) or in GitHub (“Settings”, “Developer settings”, “OAuth Apps”), you are asked for the **return URL** (also called “redirect URI” or “callback”). It has to be exactly:

- Google: `<OCICAT_PUBLIC_URL>/api/v1/auth/oauth/google/callback`
- GitHub: `<OCICAT_PUBLIC_URL>/api/v1/auth/oauth/github/callback`

For example, `https://board.example.com/api/v1/auth/oauth/google/callback`. If it does not match to the character, the service rejects the sign-in.

## S3 storage

By default attachments are stored on disk, inside `/data/files`. If you would rather use an S3-compatible service (a kind of internet file storage many providers offer: AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces, Wasabi, MinIO…), set these variables. **The first four are required as soon as you set any of the `OCICAT_S3_*`.**

| Variable                      | What it does                                                                                                                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_S3_ENDPOINT`          | The service's server, only `https://host`, with no path (`https://s3.eu-west-1.amazonaws.com`).                                                                                                                                                                  |
| `OCICAT_S3_BUCKET`            | The bucket name (the place where the S3 service keeps the files, like a root folder). It has to exist already.                                                                                                                                                   |
| `OCICAT_S3_ACCESS_KEY_ID`     | Access key ID.                                                                                                                                                                                                                                                   |
| `OCICAT_S3_SECRET_ACCESS_KEY` | Access key secret. Keep it only in `.env` or in your platform's panel.                                                                                                                                                                                           |
| `OCICAT_S3_REGION`            | Region. `auto` by default, which works for R2 and most others. **On AWS you have to set it** (`eu-west-1`…).                                                                                                                                                     |
| `OCICAT_S3_PREFIX`            | Folder inside the bucket. `ocicat/` by default. No `.` or `..`.                                                                                                                                                                                                  |
| `OCICAT_S3_PATH_STYLE`        | `1`: the bucket goes in the path (`https://host/bucket/…`). `0`: it goes in the host name (`https://bucket.host/…`). The default is `0` only on `amazonaws.com` and `1` everywhere else. **An AWS bucket with dots in its name needs `OCICAT_S3_PATH_STYLE=1`.** |

Key permissions: it needs **`s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and also `s3:ListBucket`** (the cleanup of orphaned files walks the bucket). Having them on the bucket (and the prefix, if you change it) is enough.

At startup, Ocicat tests the storage (lists, writes, reads and deletes a test file). If something fails, **it does not start** and says which: `403 AccessDenied (list)` means a permission is missing, `404 NoSuchBucket` that the bucket does not exist, `ECONNREFUSED` that it cannot reach the server.

With S3 the minimum free disk space (`OCICAT_MIN_FREE_MB`) does not apply, and **Ocicat's backup does not include the attachments**: the bucket needs its own backup or versioning ([Backups](backups-and-upgrades.md#what-it-does-not-include)).

### Moving from disk to S3

Ocicat **does not move** the attachments already on disk for you: once S3 is on it starts storing and reading in the bucket, and the old files in `/data/files` are no longer found. The simplest thing is to turn S3 on **before** there are any attachments. If there already are:

1. Make a backup ([Backups](backups-and-upgrades.md)).
2. Copy each file in `/data/files/<two letters>/<identifier>` to the bucket under the name `<OCICAT_S3_PREFIX><identifier>` (all together, without the two-letter folders), with your provider's tool.
3. Set the `OCICAT_S3_*` variables and restart with `docker compose up -d`.
4. Check that an old attachment opens. Only then delete `/data/files`.

## Behind a proxy

### `OCICAT_TRUST_PROXY`

Ocicat needs to know the real address of whoever connects (to limit sign-in attempts and requests per address). Behind a proxy, that address arrives in the `X-Forwarded-For` header, and Ocicat takes the right-most entry, the one the proxy in front of it added. Whoever Ocicat trusts with this header can choose the address their requests count under. **Set this variable on every installation**, according to how Ocicat is reached:

- **`0`**: never trusts the header. Set it when people reach Ocicat directly, without a proxy in front, also on a private network (an office server opened by its address).
- **`1`**: always trusts it. **Set it only if the proxy is the only way to reach Ocicat** and you trust it. This is what `docker-compose.yml` does with Caddy, because Ocicat opens no port to the outside. It is also the value for a platform (Coolify, Easypanel, Railway), whose proxy is the only way in to the container.
- **Unset** (empty, the default): trusts the header only when the connection comes from a loopback or private address (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`), which is how a proxy on the same host or network arrives. It works without configuration behind a platform, but it trusts **anything** that connects from those networks, not only the proxy.

What goes wrong when the value does not match:

- With `1` and Ocicat exposed without a proxy, anyone can make up their address and get around the limits.
- Unset, with people or other services reaching Ocicat directly from a private network or the same host (computers on the office network, another container), each of them can choose the address their requests count under: they can get around the per-address limits, or count their attempts against someone else's address and lock that person out for a while. Set `0` there.
- With `1` or unset behind a proxy, the same holds for anything other than the proxy that can reach Ocicat's port: keep that port reachable only by the proxy.

## Session cookie

The name of the session cookie comes **only from `OCICAT_PUBLIC_URL`**, never from what the request says (`Host`, `X-Forwarded-Proto`):

- **With `https://`** the session goes in `__Host-ocicat_session`, with `Secure`, `Path=/` and no `Domain`. The browser does not let another site set it or overwrite it, not even a sibling subdomain (`blog.example.com` next to `board.example.com`). An `ocicat_session` cookie without the prefix does not count as a session on https, even if it arrives: Ocicat ignores it (and on sign-out deletes the one its own domain may have left).
- **With `http://localhost`** (development) it goes in `ocicat_session`, because browsers reject a `__Host-` cookie that is not `Secure`. There a sibling subdomain could plant a cookie with that name, but `http://` is only allowed on `localhost`.
- **The Google/GitHub sign-in state** follows the same rule. On https it is `__Host-ocicat_oauth` (Secure, `Path=/`, no `Domain`, 10 minutes), so a sibling subdomain cannot plant the sign-in someone started in their own browser into yours and sign you in to their account; a plain `ocicat_oauth` is ignored there. With `http://localhost` it is the plain `ocicat_oauth`, on `/api/v1/auth/oauth` only. Ocicat never hands it to a module.
- Behind a proxy that terminates https (Caddy or a platform) there is nothing to adjust: the public address is what counts.
- **Switching between `http://` and `https://` changes the name**: everyone has to sign in again once.

## Time zone

### `OCICAT_TIMEZONE`

The time zone Ocicat uses to decide which day is "today" for **cycles** and at what time the **daily summary** email goes out: a cycle closes and its unfinished tasks move to the next one when its last day has ended in that zone, and each person's summary goes out at the time they chose, counted in that zone. It is an IANA zone name, such as `America/Guayaquil`, `America/Mexico_City` or `Europe/Madrid`. `UTC` by default.

Set it to your team's zone: with `UTC`, a cycle that ends on Friday would be rolled over on Friday afternoon in the Americas. If the name does not exist, Ocicat does not start and says so in one line. Changing it rewrites nothing: the next check (every 15 minutes) uses the day of the new zone.

## Module and license

### `OCICAT_EXTENSION_DISABLED`

With `1`, Ocicat starts without loading the module it has stored in the data folder (and does not activate one uploaded in the meantime): it is there to get Ocicat started if a module keeps it from working properly. The module and its data stay where they are, and the license screen says it is turned off. Unset, empty or `0`, Ocicat loads it as usual. Any other value and Ocicat does not start and says so in one line.

## Disk

### `OCICAT_MIN_FREE_MB`

Free space, in megabytes, that must remain on the volume after each file upload to disk. `512` by default. If less would remain, Ocicat rejects the upload with a notice instead of filling the disk. `0` removes the minimum. Lower it only on small volumes. It does not apply with S3.

## Memory

### `MALLOC_ARENA_MAX` and `MALLOC_MMAP_THRESHOLD_`

The image already sets them: `MALLOC_ARENA_MAX=2` and `MALLOC_MMAP_THRESHOLD_=65536`. They do not belong to Ocicat but to the Linux memory allocator (glibc), which is why they do not start with `OCICAT_`. The trailing underscore of `MALLOC_MMAP_THRESHOLD_` is part of the name.

- `MALLOC_ARENA_MAX=2`: two memory zones (“arenas”) for the whole process, instead of up to eight per core.
- `MALLOC_MMAP_THRESHOLD_=65536`: blocks of 64 KB or more (chunks of files, exports, uploads) are requested separately and go back to the system as soon as they are freed.

With them, Ocicat stays below 300 MB of memory even during a large import or export; without them it takes about 80–100 MB more. Changing or removing them puts no data at risk: it only changes how much memory the process holds on to. If you run Ocicat **without this image** (another image based on Debian or Ubuntu, or Node directly on Linux), set them yourself in the environment to get the same; on an image with a different C library (Alpine) they have no effect.

### `NODE_OPTIONS`

The image sets `NODE_OPTIONS=--max-old-space-size=512`: the memory of Ocicat's JavaScript objects is capped at 512 MB. With that cap, Node collects garbage more often and memory grows to at most one and a half times what is really in use. Without it, on a machine with lots of memory, Node lets garbage grow up to four times before collecting it. With PostgreSQL, a large import used to reach about 300 MB that way; with the cap it stays below 250 MB.

Ocicat uses far less than that cap: in the memory test, with an import of 10,000 tasks running, its live data does not go over about 70 MB. There is no need to raise it. If you set your own `NODE_OPTIONS`, it replaces the image's: add `--max-old-space-size=512` to yours. If it lacks it, Ocicat starts anyway and leaves a warning in the log, without changing your value. If you run Ocicat without this image, set it yourself in the environment.

## Public link

A board can be published **read-only** with a link: whoever has it sees the board without an account and without signing in. There is nothing to configure on the server; this section explains who can do it, what is visible and how to cut it off.

### Who can create it

**Workspace admins** (and installation administrators), in **Project settings → Share**. Members and guests do not see that tab, and agent tokens (MCP and API) cannot create, see or turn off a link. There is **one active link per project**, of the form `<OCICAT_PUBLIC_URL>/public/<code>`.

The link belongs to the project, not to whoever created it: it keeps working even if that person leaves the workspace or stops being an admin. Any workspace admin sees it under Share and can change it or turn it off.

### What is visible

- Of the project: the name, the prefix, the color and the icon.
- The columns: the project's statuses, in their order and with their color.
- The cards: the reference (`WEB-12`), the title, the type, the priority, the labels, the due date and the progress of the sub-tasks. Up to **200 per column**, in board order, with the column's total (“and 37 more”).

**Nothing else is visible**: not the people (assignees, authors or whoever created it), nor descriptions, comments, attachments, custom fields, cycles, milestones or the board background. Cards do not open. The page receives no live changes: it asks for the board again **every minute** while it is in view (with the tab hidden it asks for nothing).

### How to cut it off

- **“Change link”**: the current one stops working at that moment and another is created. Use it if the link reached someone it should not have or you suspect it was copied.
- **“Turn off”**: the board can no longer be seen. You can create another whenever you like (it will be a different address).
- **Archiving the project** turns the link off while it is archived; restoring it makes the same one work again. If you do not want it to come back, turn it off: with the project archived, the **Settings** tab leads only to **Share**, where the link is shown and can be turned off (creating or changing one waits until you restore it). On restore, Ocicat tells whoever administers it if the link works again.

A page already open notices on its next refresh (one minute at most). A link that was turned off or changed, that belongs to an archived or deleted project, or that never existed, answers **exactly the same** (“This link doesn't exist or is no longer active”, a 404 identical to that of any nonexistent address): nobody can tell whether a link ever existed.

### Privacy

- **The address is the key.** Whoever has it sees the board: share it as you would share a password. The code is 32 random bytes (256 bits): it cannot be guessed.
- **Ocicat does not write it anywhere.** It keeps only a fingerprint of the code (to recognize it) and a copy encrypted with `/data/secret.key` (to show it to you again under Share). If an error forces the path into the log, it appears as `/public/[token]` (the page) or `/api/v1/public/boards/[token]` (the API), and the administration events say a link was created or turned off, without the address.
- **Without `secret.key`** (for example, after restoring a backup without it), the link keeps working but Share can no longer show it: it says it is active and cannot be shown. Change it or turn it off.
- **Search engines do not index it**: the page and the API answer with `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`, and the page also carries its `<meta name="robots">`. Nor does it pass the address on to other websites: `Referrer-Policy: no-referrer`.
- **The session does not travel**: even if whoever opens it is signed in to Ocicat, the page asks for the board without their cookie.
- **Your proxy's access log does keep it.** Caddy, your platform's proxy or a service in front (such as Cloudflare) record every requested address, code included. If more people read those logs, they are sent to another service or they are kept for a long time, bear it in mind: “Change link” makes any recorded address useless.
- **It cannot be embedded** in another page (in an `iframe`, in Notion for example): Ocicat prevents it on all its pages. For an office screen, open the link directly in the browser.

### Per-address limits

Each IP address has two limits, counted separately:

- **600 reads every 15 minutes** of links that work. With the refresh every minute, that covers about 40 tabs open from the same address. Past it, the page keeps showing the last thing it loaded, with a discreet notice, and tries again the next minute.
- **30 nonexistent codes every 15 minutes.** From the 31st on, that address gets “Too many visits from your connection” (429) until the 15 minutes pass. This slows the noise of someone trying addresses at random, but **it is not what protects the link** (the code does, being impossible to guess). Ocicat looks the code up **before** counting the failure: from an address already blocked, a good link still opens, and each attempt still costs the database one query (a fast one, by index).

The address is the one Ocicat sees according to [`OCICAT_TRUST_PROXY`](#ocicat_trust_proxy). If Ocicat does not trust your proxy, all visitors arrive with the proxy's address and **share** both limits: the 600 reads then cover about 40 open screens in total, and someone trying 30 fake codes blocks everyone who opens a wrong link. Check that the proxy is properly configured if you are going to leave the board open on many screens.

## Sign-in screen image

In **Administration → Appearance**, the installation administrator can put their own image next to the sign-in card. Together with the logo and the accent color that already exist, it is what makes the entry screens yours (there is no separate background color: the color is the accent).

The backgrounds, borders and gray text take a soft shade of the accent, so an orange accent gives warm grays and a blue one cool grays. To use neutral grays instead, uncheck **Tint backgrounds with the accent**, right under the accent. It is on by default; a workspace inherits the installation's choice until it changes it in its own **Settings → Appearance** (“Use the installation's” goes back to inheriting). Mails follow the installation's choice.

- **Format**: PNG, JPEG or WebP, **up to 2 MB** (logos are still up to 512 KB) and **up to 8000 × 8000 pixels** (logos and the favicon too: all of them are seen without a session). The size is read from the file header; if it cannot be read, the image is not accepted. It is recognized by its content, not by the file name; SVG and GIF are not accepted.
- **Where it is seen**: on every screen without a session (sign in, create the installation, recover the password, accept an invitation, verify the email, unsubscribe from notifications) and on the one that authorizes an agent's connection. It is the same for all workspaces.
- **Only on wide screens**: from 900 px wide, the image takes the left side and the card the right. On a phone or a narrow window it is neither shown **nor downloaded**. It is decorative: it has no text on top, so it does not change the card's contrast.
- **It is public**, like the logos: it is served at `/brand/<id>` without a session, so that someone who has not signed in yet can see it. Do not upload anything that must not be seen outside. A JPEG photo may carry hidden data (EXIF), such as the place it was taken: strip it before uploading.
- **Backups**: it travels with the logos, in `files/` or in your S3 bucket ([Backups](backups-and-upgrades.md)).
- **If its file disappears** (for example, after restoring the database without `files/`), the screen shows a flat color in its place and keeps working. Upload it again or remove it in Appearance.

Without an image, the entry screens stay as they were: the card centered.

## Loading animation

When something takes a while to load (opening the app, changing screens, a task in the side panel), Ocicat shows its cat assembling piece by piece in the accent color. In **Administration → Appearance**, the installation administrator can replace it with an image of their own, under **Loading animation**, and see it play in the preview before saving.

- **Format**: an animated GIF, WebP or PNG (APNG), or a still PNG, JPEG or WebP, **up to 1 MB** and **up to 8000 × 8000 pixels** (for a GIF, each frame counts too). It is recognized by its content, not by the file name. SVG and Lottie are not accepted. GIF is accepted **only here**: a GIF uploaded as the loading animation cannot be chosen as a logo, the favicon or the sign-in image.
- **When it shows**: like the cat, only when a load lasts more than 300 ms; once shown, it stays about a second, so it never flashes.
- **Per workspace**: each workspace can choose its own in **Settings → Appearance**, or inherit the installation's (“Use the installation's” goes back to inheriting). A workspace's animation shows in the loads inside that workspace. Opening the app, and every screen before signing in, always show the installation's: before the JavaScript arrives, the page itself already carries it.
- **Less motion**: if the person asked their system for reduced motion, the animation is not played: the still logo shows instead, pulsing gently.
- **It is public**, like the logos: it is served at `/brand/<id>` without a session. It travels with the logos in backups.

Without an image, the cat stays.

## For tests only

These two variables exist for Ocicat's automated tests (the mail end-to-end ones), which cannot wait for minutes. **Do not set them on a real installation**: without them, Ocicat uses the values meant for real use. If one is not a valid integer, Ocicat does not start and says so in one line.

| Variable               | What it does                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OCICAT_MAIL_DELAY_MS` | How long a notification waits in the outbox to go out grouped with others, in milliseconds. `120000` (2 minutes) by default. `0` or more.        |
| `OCICAT_MAIL_EVERY_MS` | How often Ocicat checks the pending mail and the daily summaries that are due, in milliseconds. `30000` (30 seconds) by default. `1000` or more. |
