# ocicat-mcp

A stdio bridge for MCP clients that cannot speak HTTP: it relays the Model Context Protocol to
the `/mcp` endpoint of an [Ocicat](https://cactusdeck.com/ocicat/) installation. Clients that
speak HTTP connect to that endpoint directly and do not need it.

It needs Node 22 or later.

```sh
npx ocicat-mcp --url https://ocicat.example.com/mcp
```

Without a token, the bridge opens your browser so you can sign in to Ocicat and approve the
client. The approval is kept in `~/.config/ocicat-mcp/`, one file per address: another
installation on the same host, or the same host over another scheme or port, never gets it.
With a personal token of your Ocicat account, pass it in the environment, not as an argument
(an argument shows in the process list):

```sh
OCICAT_TOKEN=<your token> npx ocicat-mcp --url https://ocicat.example.com/mcp
```

| Option         | What it does                                                                               |
| -------------- | ------------------------------------------------------------------------------------------ |
| `--url`        | The installation: its full `/mcp` address or just its origin                               |
| `--token`      | An API token (prefer `OCICAT_TOKEN`)                                                       |
| `--allow-http` | Accept plain `http://` to a host that is not this machine (the token travels in the clear) |

Guides for each client: <https://cactusdeck.com/ocicat/mcp/>. Source code:
<https://github.com/cactusdeck/ocicat> (`packages/mcp-bridge`).

License: AGPL-3.0-only (`LICENSE`).
