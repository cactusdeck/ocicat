# Ocicat

Ocicat is a self-hosted board for planning and tracking work, in the spirit of Jira and Linear. It is open source (AGPL-3.0) and designed to run on a small server.

Status: version 1.0. The image is published as `ghcr.io/cactusdeck/ocicat:1.0` (amd64 and arm64). What's new and everything else about the product: [cactusdeck.com/ocicat](https://cactusdeck.com/ocicat/).

## Installation

With Docker, on a server with a domain pointing at it: copy `deploy/.env.example` to `deploy/.env`, set the domain, and `docker compose up -d` in `deploy/` starts Ocicat behind Caddy (automatic https). For Coolify, Easypanel or Railway, which put their own https in front, use `deploy/docker-compose.platform.yml`. The step-by-step guides are in [docs/install/](docs/install/README.md).

## Documentation

- [Installation](docs/install/README.md): install, configuration, backups and upgrades, PostgreSQL, platforms and troubleshooting.
- [Integrations](docs/integrations/webhooks.md): [webhooks](docs/integrations/webhooks.md), [GitHub](docs/integrations/github.md), [import](docs/integrations/import.md) and [export](docs/integrations/export.md).
- [License and module](docs/license.md), and [extensions](docs/extensions.md) for module authors.

Spanish documentation: [docs/es/](docs/es/install/README.md).

## Development

Requirements: Node 22 and pnpm 10.

```sh
pnpm install
pnpm dev        # API server and web dev server together
pnpm test       # unit and integration tests
pnpm start      # build everything and serve the web app from the server (needs OCICAT_PUBLIC_URL)
pnpm exec playwright install chromium   # once, for the end-to-end tests
pnpm e2e        # build, then run the end-to-end tests (SQLite chains and the light-es-pg chain on PostgreSQL)
pnpm check:bundle && pnpm check:rss     # size (250 KB gzip) and memory (300 MB) budgets
pnpm check:rss --docker   # the memory budget in the Linux image (docker build -t ocicat:check --build-arg OCICAT_VERSION=local . first); on macOS plain check:rss only informs
pnpm check:perf    # a thousand tasks: board < 1 s, a move < 100 ms (needs the build; runs apart from e2e)
pnpm check:docker  # builds the image as ocicat:check and checks it, alone and behind Caddy (needs Docker)
```

PostgreSQL in the tests. The checks that need a real one use `OCICAT_TEST_PG_URL` (a superuser URL of a PostgreSQL for tests) or, without it, start a throwaway `postgres:16` in Docker and remove it at the end:

```sh
pnpm --filter @ocicat/core test:pg        # core's tests on PostgreSQL in PGlite (no server; same for the server package)
pnpm --filter @ocicat/core test:postgres  # through postgres-js against OCICAT_TEST_PG_URL (CI's postgres job)
OCICAT_E2E_DB=sqlite pnpm e2e        # sqlite | postgres | all (unset: all when Docker or OCICAT_TEST_PG_URL is there)
OCICAT_PERF_DB=postgres pnpm check:perf
pnpm check:rss --postgres           # also --docker --postgres: the image and a postgres:16 on a Docker network
pnpm check:docker --postgres        # also deploy/docker-compose.postgres.yml
```

## Configuration notes

- `OCICAT_TRUST_PROXY` decides whether the client address comes from the right-most `X-Forwarded-For` hop (used for rate limits). Unset (the default) trusts it only when the connection comes from a loopback or private address, which is how a reverse proxy on the same host or network (Caddy, Coolify, Easypanel) reaches Ocicat. `1` always trusts the header, `0` never does. Set `1` only if the proxy is the sole way in; set `0` if Ocicat is reachable directly from the internet and a private-network peer should not be believed.
- `OCICAT_MIN_FREE_MB` (default 512) is the free space an upload to disk must leave on the volume; lower it only on small volumes.
- On a fresh instance with a public `OCICAT_PUBLIC_URL`, Ocicat prints one line at boot, `To set up Ocicat, open: <OCICAT_PUBLIC_URL>/setup?token=<token>`, and setup only works through that link. The token lives in memory and changes on every restart. With a `localhost` URL (development) no token is needed.

## License

GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE).
