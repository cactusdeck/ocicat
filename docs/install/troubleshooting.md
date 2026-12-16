[Español](../es/install/troubleshooting.md)

# Troubleshooting

Always start by looking at what the logs say (in the `deploy/` folder):

```sh
docker compose logs ocicat
docker compose logs caddy --tail 50
```

## The assistant says Ocicat does not answer

The three most likely causes, in order:

1. **DNS points somewhere else.** Your domain's A record has to carry this server's IP. Recent changes take a while to spread (from minutes to a few hours).
2. **Ports 80 and 443 are closed.** Caddy needs them to request and renew the certificate. Open them in the server's firewall and in your provider's panel, if it has one. Also check that no other program (another web server) is using them.
3. **The Cloudflare proxy is on** (orange cloud). Set it to “DNS only” (grey cloud) and **leave it like that**. With the proxy on, Caddy sees Cloudflare's addresses instead of each person's, and Ocicat limits sign-in attempts per address: everyone coming in through the same Cloudflare point shares one limit, and someone failing on purpose can lock them out. Turning it on first requires configuring Cloudflare's addresses as trusted proxies in the `Caddyfile` (`trusted_proxies`), which this guide does not cover.

## The certificate is not issued

Look at `docker compose logs caddy --tail 50`: Caddy says what failed. The causes are almost always the ones above. Caddy retries on its own, but certificate providers limit failed attempts: do not keep restarting; fix the cause and wait.

If you change the domain in `.env`, apply it with `docker compose up -d`.

## The browser says the certificate is not trusted

With a real domain, Caddy uses public certificates and this should not happen: look for the cause in the Caddy log. Only in local tests (a domain such as `localhost`) does Caddy sign with its own internal authority, which the browser does not know.

## The MCP does not connect from claude.ai

The MCP is the connection that lets an AI assistant use Ocicat (read and create tasks); its address is your Ocicat's, ending in `/mcp`.

- The address is `https://<your domain>/mcp`, with `/mcp` at the end and `https`.
- It has to be **reachable from the internet**: claude.ai connects from its servers, not from your computer. An Ocicat on a private network or on `localhost` will not do.
- The certificate has to be valid and public (see above).
- After you add the connector, claude.ai takes you to Ocicat so you can sign in and authorize. If that page does not open, check that `OCICAT_PUBLIC_URL` is exactly the address you use to get in: the sign-in addresses are built from it.
- If you use Cloudflare, leave it on “DNS only” (see above); with the proxy on, also check that it does not recompress or hold back `/mcp`.

## “Cannot write to OCICAT_DATA_DIR (/data)”: the volume has the wrong permissions

The container exits with code 1 and the message ends with the command that fixes it. It happens when the volume folder is owned by root (for example, a volume created by hand or restored). Ocicat does not run as root: its user is `10001`. Run what the message says:

```
sudo chown -R 10001:10001 <volume folder>
```

and start again with `docker compose up -d`. If you use a normal Docker volume (`ocicat-data`), you should not need this.

## Ocicat keeps restarting

Look at `docker compose logs ocicat`: it says why it exits. The usual causes:

- **A badly written variable**: the message says which one and how to fix it.
- **S3 badly configured**: the message starts with “Cannot use the S3 storage” and gives the code ([Configuration](configuration.md#s3-storage)).
- **An interrupted restore**: “A restore was interrupted half-way…”. The container restarts in a loop until you resolve it: see [Interrupted restore](backups-and-upgrades.md#interrupted-restore-the-restore-in-progress-file).
- **A database from a newer version**: you have downgraded. Go back to the previous version or restore a backup.

## The installation does not ask for a setup link

If `OCICAT_PUBLIC_URL` is a `localhost` (or `127.0.0.1`) address, Ocicat **does not ask** for the setup link and anyone who reaches that address can create the first account. It is meant only for development on your own computer, so Ocicat then listens on `127.0.0.1` only and other machines on your network cannot reach it. In the Docker image it listens on every interface inside the container, and the published port decides who reaches it: publish it on `127.0.0.1` (`-p 127.0.0.1:3000:3000`), not on every address of your machine. **Never expose a `localhost` installation to the internet.** On a server, always use your domain with https.

The installation with Caddy (`deploy/docker-compose.yml`) is different: Caddy publishes ports 80 and 443 on every address of the machine, and the app container is the Docker image, so it does not limit itself to `127.0.0.1`. With `OCICAT_DOMAIN=localhost`, anyone who can reach this machine over the network and names `localhost` as the host in the request (any HTTP tool can) reaches Ocicat with no setup link and can create the first account. Do not use `OCICAT_DOMAIN=localhost` on a machine that other devices can reach; use your domain, or block ports 80 and 443 from the network until the first account exists.

If you do not see the `To set up Ocicat, open:` line on an installation with a domain, either it is already set up (the line only appears while the first account is still missing), or the log is long: search for it with `docker compose logs ocicat`.

## A webhook to an address that does not answer slows Ocicat down

A webhook is a notice Ocicat sends to another web address when something changes. If it points to a name whose DNS never answers, Ocicat stops waiting after 5 seconds, but the system keeps one of its internal “lanes” (threads) for looking up names busy with that query. Several at once can slow down sign-ins and disk access. This is rare. The solution is to **fix the webhook's address**. As an advanced setting, you can give Node more threads by putting in `.env`:

```
UV_THREADPOOL_SIZE=8
```

## A webhook to another service on your network is rejected

For security, Ocicat does not send webhooks to private addresses, to `http://` or to itself (its own public domain included). An address on the Docker network, such as `caddy`, counts as private. Whoever administers the installation can mark an address as “Local network” if they really want to allow it; anyone who does not only sees “That address cannot be used”.

## The disk is filling up

Ocicat refuses file uploads when less than `OCICAT_MIN_FREE_MB` is free (512 MB by default) and says so. Free up space, delete old backups in `/data/backups` or `/data/before-restore-*` that you no longer need, or move the attachments to S3 ([Configuration](configuration.md#moving-from-disk-to-s3)).

## Someone cannot sign in: “Too many attempts”

Ocicat slows down repeated failed sign-ins. Each limit answers “Too many attempts” (429) until its time passes; nobody needs to unlock anything:

- **5 failures for one account from one address**, every 15 minutes. That account can still sign in from another address.
- **100 failures from one address**, whatever the accounts, every 15 minutes. Successful sign-ins do not count, nor attempts already refused by another of these limits, so an office behind one address is not affected by its own people.
- **30 failures for one account from all addresses together**, every 5 minutes. It slows down someone trying passwords from many addresses at once. While it lasts, the account cannot sign in from any address either, for at most 5 minutes after the attempts stop. Only from new places, though: a network (an IPv4 /24 or an IPv6 /48) where the account signed in successfully in the last 30 days is exempt (except for the attempts the first limit cannot count, see below), so its owner can still get in from home or the office. As a side effect, someone on such a network who never reaches this limit can tell that the account has signed in from there. Ocicat keeps that list in memory: after a restart, each network counts again as new until the next successful sign-in from it. These per-account counters are a fixed table of 65,536 that never drops one to make room for others, however many accounts or networks are counted; two accounts that happen to share a counter share its limit.
- **1,000 addresses counted from one network** (an IPv4 /24 or an IPv6 /48) in each per-address limit, and 1,000 account-and-address pairs in the first one. Past that, new addresses from that network get “Too many attempts” until its oldest ones end; other networks are not affected. A new pair is let through instead, without being counted in the first limit: the attempt counts toward the 30-per-account limit, even from a network the account signed in from, so those attempts stay within 30 every 5 minutes. When many networks together fill a limit (50,000 counters), the network with the most counters gives up its oldest one, which ends that count early: someone with 50 or more networks can restart the per-address counters of their own addresses that way, but never the per-account one.

The address is the one Ocicat sees according to [`OCICAT_TRUST_PROXY`](configuration.md#ocicat_trust_proxy): if it does not trust your proxy, everyone shares the proxy's address and its limits, so 100 failures among all your people block sign-in for all of them for 15 minutes.
