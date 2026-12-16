[Español](../es/install/without-docker.md)

# Install without Docker

Running Ocicat straight on a Linux server, with Node instead of Docker, is supported. You build it from the source, run it as a service (systemd or PM2) and put a reverse proxy in front for https.

> **What is measured, and where:** the memory budget (under 300 MB) and the performance checks are measured in the published image. This guide gives the server the same settings the image uses (the memory lines of the configuration file below), but on another system the figures can differ. If you do not need to avoid Docker, the [usual installation](README.md) is simpler.

## What you need

1. **A Linux server** with at least **1 GB of memory**.
2. **Node 22** (22.x; `node -v` says `v22.…`), from your distribution, from NodeSource or with a version manager. It brings Corepack, which installs the right pnpm.
3. **Git**, to get the source.
4. **A domain** with an A record pointing at the server, and **ports 80 and 443** open, for the https certificate.
5. **A reverse proxy**: Caddy (it gets the certificate by itself) or Nginx (with Certbot).

## Get the source and build it

As a user with `sudo`:

```sh
sudo git clone https://github.com/cactusdeck/ocicat.git /opt/ocicat
cd /opt/ocicat
sudo git checkout v1.0.1
sudo corepack enable
sudo pnpm install --frozen-lockfile
sudo pnpm --filter @ocicat/server --filter @ocicat/web build
```

Use the newest `v1.0.x` tag instead of `v1.0.1`. The first time, Corepack asks whether to download pnpm: answer yes. The build leaves the server in `apps/server/dist/` (`main.js` and the `cli.js` of `ocicat backup` and `ocicat restore`) and the web interface in `apps/web/dist/`.

## A user and a data folder

Ocicat runs as a user of its own, with its data in a folder only it can read:

```sh
sudo useradd --system --home-dir /var/lib/ocicat --shell /usr/sbin/nologin ocicat
sudo mkdir -p /var/lib/ocicat
sudo chown ocicat:ocicat /var/lib/ocicat
sudo chmod 700 /var/lib/ocicat
```

## The configuration file

Create `/etc/ocicat.env` (change the domain to yours):

```sh
NODE_ENV=production
OCICAT_PUBLIC_URL=https://board.example.com
OCICAT_DATA_DIR=/var/lib/ocicat
OCICAT_WEB_DIR=/opt/ocicat/apps/web/dist
PORT=3000
OCICAT_TRUST_PROXY=1
MALLOC_ARENA_MAX=2
MALLOC_MMAP_THRESHOLD_=65536
NODE_OPTIONS=--max-old-space-size=512
```

And make it readable only by root and Ocicat's user (mail and database passwords go here later):

```sh
sudo chown root:ocicat /etc/ocicat.env
sudo chmod 640 /etc/ocicat.env
```

- `OCICAT_PUBLIC_URL` is the https address people open; `OCICAT_TRUST_PROXY=1` makes Ocicat take the visitor's address from the proxy in front.
- The last three lines are the image's memory settings: fewer allocator arenas and a cap on Node's heap.
- Every other setting (mail, PostgreSQL, S3, signing in with Google or GitHub) goes in this same file: see [Configuration](configuration.md). For PostgreSQL, see [PostgreSQL](postgresql.md).

Ocicat listens on all of the server's addresses on `PORT`: let only 80 and 443 through the firewall, so that people reach it through the proxy.

## Run it as a service

### With systemd

Create `/etc/systemd/system/ocicat.service`:

```ini
[Unit]
Description=Ocicat
After=network-online.target
Wants=network-online.target

[Service]
User=ocicat
Group=ocicat
WorkingDirectory=/opt/ocicat
EnvironmentFile=/etc/ocicat.env
ExecStart=/usr/bin/node apps/server/dist/main.js
Restart=on-failure
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
```

If `which node` says another path than `/usr/bin/node`, use that one in `ExecStart`. Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now ocicat
journalctl -u ocicat -n 20
```

The log shows `Ocicat 1.0.1 listening on port 3000` and the **setup link** (`To set up Ocicat, open: https://…/setup?token=…`). Open it once the proxy below is working. A new link is made at each start until Ocicat is set up.

### With PM2

If you already use PM2, create `/opt/ocicat/ecosystem.config.cjs` with the same values as `/etc/ocicat.env`:

```js
module.exports = {
	apps: [
		{
			name: "ocicat",
			script: "apps/server/dist/main.js",
			cwd: "/opt/ocicat",
			kill_timeout: 15000,
			env: {
				NODE_ENV: "production",
				OCICAT_PUBLIC_URL: "https://board.example.com",
				OCICAT_DATA_DIR: "/var/lib/ocicat",
				OCICAT_WEB_DIR: "/opt/ocicat/apps/web/dist",
				PORT: "3000",
				OCICAT_TRUST_PROXY: "1",
				MALLOC_ARENA_MAX: "2",
				MALLOC_MMAP_THRESHOLD_: "65536",
				NODE_OPTIONS: "--max-old-space-size=512",
			},
		},
	],
};
```

Start it as Ocicat's user (`sudo -u ocicat pm2 start /opt/ocicat/ecosystem.config.cjs`), then `pm2 save` and `pm2 startup` so it comes back after a reboot. `pm2 logs ocicat` shows the setup link.

**One process only.** Do not use PM2's cluster mode or several instances: one data folder (or one PostgreSQL database) belongs to one running Ocicat.

## https with a reverse proxy

### Caddy

Caddy gets and renews the certificate by itself. In `/etc/caddy/Caddyfile`:

```
board.example.com {
	@compress not path /mcp* /api/* /oauth/*
	encode @compress zstd gzip
	reverse_proxy 127.0.0.1:3000
}
```

Then `sudo systemctl reload caddy`. The compression line leaves out the API, the sign-in pages and the MCP stream, as the Docker installation does.

### Nginx

With a certificate from Certbot (`sudo certbot certonly --nginx -d board.example.com`), in a file of `/etc/nginx/conf.d/`:

```nginx
map $http_upgrade $connection_upgrade {
	default upgrade;
	"" close;
}

server {
	listen 80;
	server_name board.example.com;
	return 301 https://$host$request_uri;
}

server {
	listen 443 ssl;
	http2 on;
	server_name board.example.com;
	ssl_certificate /etc/letsencrypt/live/board.example.com/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/board.example.com/privkey.pem;
	add_header Strict-Transport-Security "max-age=31536000" always;
	client_max_body_size 30m;

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_http_version 1.1;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto https;
		proxy_set_header Upgrade $http_upgrade;
		proxy_set_header Connection $connection_upgrade;
		proxy_buffering off;
		proxy_read_timeout 1h;
	}
}
```

Then `sudo nginx -t && sudo systemctl reload nginx`. The `Upgrade` lines carry the live updates (WebSocket), `proxy_buffering off` lets the MCP stream through without holding its events back, and `client_max_body_size` lets attachments and imports of up to 25 MB in.

Check it from the server and from outside:

```sh
curl -s http://127.0.0.1:3000/api/v1/health
curl -s https://board.example.com/api/v1/health
```

Both answer `{"ok":true,"database":"sqlite"}` (or `postgres`). Then open the setup link and continue with [First sign-in](README.md#first-sign-in).

## Backups

The `ocicat backup` and `ocicat restore` commands are `apps/server/dist/cli.js`; they read the same configuration file. A backup, as Ocicat's user:

```sh
sudo -u ocicat sh -c 'set -a; . /etc/ocicat.env; set +a; exec node /opt/ocicat/apps/server/dist/cli.js backup'
```

It leaves the backup in `/var/lib/ocicat/backups/<stamp>`. A daily one at 3:00, in root's crontab (`sudo crontab -e`):

```sh
0 3 * * * sudo -u ocicat sh -c 'set -a; . /etc/ocicat.env; set +a; exec node /opt/ocicat/apps/server/dist/cli.js backup' >> /var/log/ocicat-backup.log 2>&1
```

What a backup holds, how to copy it off the server and how to restore it are the same as with Docker: see [Backups and upgrades](backups-and-upgrades.md). The restore runs with Ocicat stopped (`sudo systemctl stop ocicat`), with `restore /var/lib/ocicat/backups/<stamp>` in place of `backup` in the command above, and then `sudo systemctl start ocicat`.

## Upgrade

Make a backup first, then get the new version, build it and restart:

```sh
cd /opt/ocicat
sudo git fetch --tags
sudo git checkout v1.0.1
sudo pnpm install --frozen-lockfile
sudo pnpm --filter @ocicat/server --filter @ocicat/web build
sudo systemctl restart ocicat
```

(With PM2, `sudo -u ocicat pm2 restart ocicat` instead of the last line.) Ocicat applies the database changes when it starts and saves a copy of the database before each one, as in [Upgrade](backups-and-upgrades.md#upgrade). Moving to 1.1 is a change you make yourself, with its notes in hand: see [Moving from 1.0 to 1.1](backups-and-upgrades.md#moving-from-10-to-11).
