[Español](../es/mcp/claude-code.md)

# Connect Claude Code

Claude Code, the terminal client, adds your Ocicat with one command.

## Requirements

- Claude Code installed.
- An Ocicat reachable over **https**, or on `localhost` if Claude Code runs on the same machine.
- Your Ocicat account. A token is optional.

## Steps

1. Run this command in your terminal:

   ```sh
   claude mcp add --transport http ocicat https://{your-domain}/mcp
   ```

2. Start Claude Code and run `/mcp`: choose **ocicat** and sign in. Claude Code opens the browser; you sign in to Ocicat and choose what access to give.
3. Ask for something, for example "what tasks are assigned to me?".

## With a token

If you would rather not sign in through the browser, create a [personal token](README.md#signing-in-or-using-a-token) and add the header:

```sh
claude mcp add --transport http ocicat https://{your-domain}/mcp --header "Authorization: Bearer <YOUR_TOKEN>"
```

Replace `<YOUR_TOKEN>` with your token. To change the connection, remove it first with `claude mcp remove ocicat` and add it again.

## If it does not work

- `claude mcp list` shows whether the server is connected.
- Press **Test connection** in Ocicat, under **Settings → Agents & MCP**.
