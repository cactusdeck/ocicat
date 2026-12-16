[Español](../es/install/README.md)

# Install Ocicat

Ocicat is a task board you install on your own server. These guides take you from an empty server to a working Ocicat with https, step by step and without taking anything for granted.

Terms these guides use, with their name in the Spanish interface:

| Term      | In Spanish |
| --------- | ---------- |
| workspace | «espacio»  |
| project   | «proyecto» |
| task      | «tarea»    |
| cycle     | «ciclo»    |
| milestone | «hito»     |
| label     | «etiqueta» |
| epic      | «épica»    |
| board     | «tablero»  |
| inbox     | «bandeja»  |
| license   | «licencia» |

- **This page**: requirements, installation and first sign-in.
- [Platforms](platforms.md): Coolify, Easypanel and Railway.
- [Without Docker](without-docker.md): Node 22 as a service (systemd or PM2) behind Caddy or Nginx.
- [Backups and upgrades](backups-and-upgrades.md): how to keep your data safe and how to move to a new version.
- [Configuration](configuration.md): mail, signing in with Google or GitHub, S3 storage and the rest of the settings.
- [PostgreSQL](postgresql.md): using a PostgreSQL server instead of the SQLite file, and how to back it up.
- [Troubleshooting](troubleshooting.md): what to look at when something does not work.
- [License and module](../license.md): the license key and the signed module you upload in Administration.
- Once Ocicat is running, the integration guides: [Webhooks](../integrations/webhooks.md), [GitHub](../integrations/github.md), [Import from Jira, Linear and Trello](../integrations/import.md) and [Export](../integrations/export.md).

## What you need

1. **A server (VPS)** with at least **1 GB of memory** and Linux. Ocicat at rest uses about 90 MB of memory (measured inside the container); the rest is for the system and for Docker.
2. **A domain** (or a subdomain, such as `board.example.com`) with an **A record** (the DNS entry that ties a name to an IP address; you create it in your domain provider's panel) pointing at the server's IP address. Do it before installing: the https certificate is requested at startup and needs the domain to already reach the server.
3. **Docker** with the Compose plugin. If you do not have it, the install assistant offers to install it.
4. **Ports 80 and 443** free on the server and open in the firewall (and in your provider's panel, if it has one).

> **Before you start:** the assistant downloads the published image (`ghcr.io/cactusdeck/ocicat`) by itself. To use an image you built instead, build it with [Build the image from the source](#build-the-image-from-the-source) **before** running the assistant, and pass it like this: `OCICAT_IMAGE=ocicat:local sh install.sh` (the assistant saves it in `.env`). With `sudo`, the order is `sudo OCICAT_IMAGE=ocicat:local sh install.sh`.

## Install with the assistant (the easiest way)

On the server, go into the `deploy/` folder of the Ocicat source and run:

```sh
sh install.sh
```

The assistant:

1. Checks that Docker and `docker compose` work. If they are missing, it offers you the official installer (`https://get.docker.com`) and **only runs it if you answer yes** (`y` or `yes`).
2. Asks for the domain. You can type it any way you like (`https://Board.Example.com/`): it keeps `board.example.com`.
3. Checks that the domain resolves. If it does not, it warns you and asks whether to go on.
4. Asks for an email address for certificate notices (optional).
5. Writes the `.env` file (readable only by its owner) and starts Ocicat with `docker compose up -d`.
6. Waits up to 2 minutes for `https://<your domain>/api/v1/health` to answer.
7. Shows you the **setup link** and the MCP address (the one you will use to connect an AI assistant; explained further down).

If a `.env` already exists, it asks before touching it, saves the old one as `.env.bak-<date>` and **changes only** `OCICAT_DOMAIN` and `ACME_EMAIL`: the rest of your settings (mail, S3, image…) stay as they were.

The assistant reads your answers from the terminal, so you can also run it with `curl … | sh` from the `deploy/` folder; but it needs `docker-compose.yml` and `Caddyfile` in that folder, so the normal way is to run it from there with `sh install.sh`.

To automate it (no questions):

```sh
sh install.sh --domain board.example.com --email me@example.com --yes
```

With `--yes` the assistant never installs Docker on its own and, if there is already a `.env`, it saves a copy of it and changes only those two keys.

If something fails, the assistant names the three most likely causes (DNS pointing somewhere else, ports 80 and 443 closed, Cloudflare proxy turned on) and the command to see what Caddy says. More detail in [Troubleshooting](troubleshooting.md).

## Install by hand

The same thing the assistant does, without it. In the `deploy/` folder:

```sh
cp .env.example .env
```

Open `.env` and change `OCICAT_DOMAIN` to your domain, **without `https://` or a trailing slash** (for example `board.example.com`). If you like, put an email address in `ACME_EMAIL`. Do not use `localhost` as the domain on a machine that other devices can reach: Ocicat would then ask for no setup link (see [Troubleshooting](troubleshooting.md#the-installation-does-not-ask-for-a-setup-link)). Then:

```sh
docker compose up -d
```

Ocicat opens no port to the outside: only Caddy (which provides https) reaches it over Docker's internal network. Caddy requests the certificate at startup.

### The Ocicat image

`docker-compose.yml` uses the published image `ghcr.io/cactusdeck/ocicat:1.0` (amd64 and arm64), and `docker compose up -d` downloads it by itself. The `1.0` tag follows every 1.0.x update; moving to 1.1 is a change you make yourself (see [Upgrade](backups-and-upgrades.md#upgrade)). If you prefer to build the image yourself, see the next section.

## Build the image from the source

In the root folder of the source (the one with the `Dockerfile`):

```sh
docker build -t ocicat:local --build-arg OCICAT_VERSION=local .
```

Then, in `deploy/.env`, add this line and start as usual:

```
OCICAT_IMAGE=ocicat:local
```

Building it takes a few minutes the first time.

## First sign-in

On a new installation, Ocicat writes a line like this to its log:

```
To set up Ocicat, open: https://board.example.com/setup?token=…
```

The assistant shows it to you when it finishes. If you installed by hand, you see it with:

```sh
docker compose logs ocicat
```

Open that link in the browser and create the first account (it will be the administrator). Keep in mind:

- The link is **single use per startup**: if Ocicat restarts before you use it, a different one appears in the log.
- Without that link nobody can set up the installation, even if they know the address. That way nobody gets there before you if the server is already on the internet.
- Once the account is created, you no longer need it.

## Connect claude.ai (MCP)

MCP is the standard that AI assistants (such as Claude) use to work with the tools of other applications. With it, the assistant can read and create tasks in your Ocicat. The address is always:

```
https://<your domain>/mcp
```

In claude.ai, in the connector settings, add a custom connector with that address and authorize access when Ocicat asks you to by signing in. What the assistant is allowed to do is what your account is allowed to do. For Claude Desktop, Claude Code, Cursor, VS Code, Windsurf and other clients, see the [MCP guides](../mcp/README.md).

If it does not connect, see [Troubleshooting](troubleshooting.md#the-mcp-does-not-connect-from-claudeai).
