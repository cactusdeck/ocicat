<p align="center">
  <img src="docs/images/ocicat-mark.svg" alt="Ocicat" width="96" height="96">
</p>

# Ocicat

[Español](README.es.md) · [Product page](https://cactusdeck.com/ocicat/) · [Live demo](https://ocicat.cactusdeck.com)

Ocicat is a self-hosted board for planning and tracking work, in the spirit of Jira and Linear. It is open source (AGPL-3.0) and designed to run on a small server: one container, your own domain, your data.

Status: version 1.0. The image is published as `ghcr.io/cactusdeck/ocicat:1.0` (amd64 and arm64). What's new and everything else about the product: [cactusdeck.com/ocicat](https://cactusdeck.com/ocicat/).

![A project's board in Ocicat: tasks in columns, with labels, owners and due dates](docs/images/demo-board-en.png)

## What it does

- **Plan and track.** Workspaces and projects with a board, a list, a backlog, a timeline and a calendar; cycles, milestones and a roadmap; labels, priorities, epics, comments and an inbox.
- **Works with AI agents.** Ocicat speaks MCP: an agent such as Claude can search, create, move and comment on tasks, with your own permissions. [Connect one](docs/mcp/README.md).
- **Fits your tools.** Signed webhooks, a GitHub integration, import from Jira, Linear and Trello, and a full export.
- **Small and fast.** About 90 MB of memory at rest, measured inside the container. The budgets are tested: a first load under 250 KB of JavaScript, a board of a thousand tasks in under a second.
- **SQLite or PostgreSQL.** SQLite out of the box; PostgreSQL 16 when you want it.
- **English and Spanish** interface, light and dark themes.

You can try it without installing anything: the [live demo](https://ocicat.cactusdeck.com) runs entirely in your browser and keeps its data there.

## Install in 5 minutes

You need a small Linux server (1 GB of memory), a domain with an A record pointing at it, and Docker. On the server:

```sh
git clone https://github.com/cactusdeck/ocicat.git
cd ocicat/deploy
sh install.sh
```

The assistant asks for your domain, writes the configuration, starts Ocicat behind Caddy (automatic https) and prints the setup link. For Coolify, Easypanel or Railway, which put their own https in front, use `deploy/docker-compose.platform.yml`. The step-by-step guides are in [docs/install/](docs/install/README.md).

## Connect an AI agent

Ocicat's MCP address is `https://{your-domain}/mcp`. Most clients sign you in the first time; a token is for those that cannot.

![The scripted agent of the demo creating three tasks over MCP](docs/images/demo-agent-en.png)

One guide per client: [claude.ai](docs/mcp/claude-ai.md), [Claude Desktop](docs/mcp/claude-desktop.md), [Claude Code](docs/mcp/claude-code.md), [Cursor](docs/mcp/cursor.md), [VS Code](docs/mcp/vscode.md), [Windsurf](docs/mcp/windsurf.md) and [any other client](docs/mcp/other-client.md), with the stdio bridge `npx ocicat-mcp --url https://{your-domain}/mcp`.

## Documentation

- [Installation](docs/install/README.md): install, configuration, backups and upgrades, PostgreSQL, platforms and troubleshooting; also [without Docker](docs/install/without-docker.md).
- [MCP guides](docs/mcp/README.md): connect an AI agent, one guide per client.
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
OCICAT_E2E_IMAGE=ghcr.io/cactusdeck/ocicat@sha256:… pnpm e2e  # on the published image, pulled first (every spec but license.spec.ts); a local build (Id or tag, labelled with this commit) needs OCICAT_E2E_IMAGE_LOCAL=1
OCICAT_PERF_DB=postgres pnpm check:perf
pnpm check:rss --postgres           # also --docker --postgres: the image and a postgres:16 on a Docker network
pnpm check:docker --postgres        # also deploy/docker-compose.postgres.yml
```

## Configuration notes

- `OCICAT_TRUST_PROXY` decides whether the client address comes from the right-most `X-Forwarded-For` hop (used for rate limits). **Set it on every installation**: `0` if people reach Ocicat directly (also on a private network), `1` if a proxy is the only way in. Unset (the default) trusts the header whenever the connection comes from a loopback or private address, which is how a reverse proxy on the same host or network (Caddy, Coolify, Easypanel) reaches Ocicat, but also how any other machine or container on that network does: those can then choose the address their requests count under, get around the per-address limits or use up someone else's. See [Configuration](docs/install/configuration.md#ocicat_trust_proxy).
- `OCICAT_MIN_FREE_MB` (default 512) is the free space an upload to disk must leave on the volume; lower it only on small volumes.
- On a fresh instance with a public `OCICAT_PUBLIC_URL`, Ocicat prints one line at boot, `To set up Ocicat, open: <OCICAT_PUBLIC_URL>/setup?token=<token>`, and setup only works through that link. The token lives in memory and changes on every restart. With a `localhost` URL (development) no token is needed, and Ocicat listens on `127.0.0.1` only (in the Docker image, on the port the container publishes).

## Contributing

Bug reports, ideas and pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md). Code is merged only from people who have signed the [contributor license agreement](CLA.md) ([Spanish version](CLA.es.md)); you sign once, with a comment on your first pull request.

## License

GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE).
