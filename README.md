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
```

## License

GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE).
