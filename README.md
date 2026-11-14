# Pulso

Pulso is a self-hosted board for planning and tracking work, in the spirit of Jira and Linear. It is open source (AGPL-3.0) and designed to run on a small server.

Status: under construction. Nothing is released yet.

## Development

Requirements: Node 22 and pnpm 10.

```sh
pnpm install
pnpm dev        # API server and web dev server together
pnpm test       # unit and integration tests
pnpm start      # build everything and serve the web app from the server (needs PULSO_PUBLIC_URL)
pnpm exec playwright install chromium   # once, for the end-to-end tests
pnpm e2e        # build, then run the end-to-end tests
pnpm check:bundle && pnpm check:rss     # size (250 KB gzip) and memory (300 MB) budgets
pnpm check:perf    # a thousand tasks: board < 1 s, a move < 100 ms (needs the build; runs apart from e2e)
```

## Configuration notes

- `PULSO_TRUST_PROXY` decides whether the client address comes from the right-most `X-Forwarded-For` hop (used for rate limits). Unset (the default) trusts it only when the connection comes from a loopback or private address, which is how a reverse proxy on the same host or network (Caddy, Coolify, Easypanel) reaches Pulso. `1` always trusts the header, `0` never does. Set `1` only if the proxy is the sole way in; set `0` if Pulso is reachable directly from the internet and a private-network peer should not be believed.
- On a fresh instance with a public `PULSO_PUBLIC_URL`, Pulso prints one line at boot, `Para configurar Pulso abre: <PULSO_PUBLIC_URL>/setup?token=<token>`, and setup only works through that link. The token lives in memory and changes on every restart. With a `localhost` URL (development) no token is needed.

## License

GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE).
