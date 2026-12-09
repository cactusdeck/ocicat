[Español](../es/mcp/other-client.md)

# Connect another client

Any client that speaks MCP can use your Ocicat: directly over HTTP, or through the stdio bridge when it only speaks stdio.

## Requirements

- An Ocicat reachable over **https**.
- Your Ocicat account and a [personal token](README.md#signing-in-or-using-a-token), unless your client can sign in by itself.

## Over HTTP

A client that speaks MCP over HTTP needs the address:

```
https://{your-domain}/mcp
```

and, if it does not sign in, this header with your token:

```
Authorization: Bearer <YOUR_TOKEN>
```

Replace `<YOUR_TOKEN>` with your token.

## With the stdio bridge

A client that only speaks stdio can run the bridge, `ocicat-mcp`, which needs Node 22 or later. The simplest form, without a token:

```sh
npx ocicat-mcp --url https://{your-domain}/mcp
```

With a token, give it through the environment: that way it never shows in a process list.

```sh
OCICAT_TOKEN=<YOUR_TOKEN> npx ocicat-mcp --url https://{your-domain}/mcp
```

The bridge accepts `http://` only for `localhost`; for another host it asks for `--allow-http` and warns that the token travels unencrypted. Run `npx ocicat-mcp --help` for every option.

## Tokens with limits

For an agent that runs on its own, create a token that can only do what it needs, in **Settings → Agents & MCP → Create token**:

- **Read only** for an agent that reports and does not change anything.
- **Only some projects**, so it never sees the rest.
- An **expiry**: a CI job rarely needs a token that never expires.

One token per agent or machine: when you stop trusting one, you revoke it and the others keep working.

## If it does not work

- Press **Test connection** in Ocicat, under **Settings → Agents & MCP**.
- A `401` answer means the token is wrong, revoked or expired. A token that is read only cannot create or change anything: the agent gets an error when it tries.
