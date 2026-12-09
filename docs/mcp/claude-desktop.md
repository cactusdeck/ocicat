[Español](../es/mcp/claude-desktop.md)

# Connect Claude Desktop

Claude Desktop connects to your Ocicat in the same way claude.ai does. If you prefer a local bridge, there is a second way using a token.

## Requirements

- An Ocicat reachable over **https**.
- Claude Desktop, with the option to add custom connectors.
- Your Ocicat account. The first way needs no token. The second needs a [personal token](README.md#signing-in-or-using-a-token) and Node 22 or later.

## Steps

1. In Claude Desktop open **Settings → Connectors → Add custom connector**.
2. Paste the MCP address of your installation:

   ```
   https://{your-domain}/mcp
   ```

3. Confirm, sign in to Ocicat in the browser when it asks and choose what access to give.

## With the stdio bridge

If you cannot add a connector, Claude Desktop can start the Ocicat bridge itself. Edit its `claude_desktop_config.json` (on macOS in `~/Library/Application Support/Claude/`, on Windows in `%APPDATA%\Claude\`) and add the server:

```json
{
	"mcpServers": {
		"ocicat": {
			"command": "npx",
			"args": ["-y", "ocicat-mcp", "--url", "https://{your-domain}/mcp"],
			"env": { "OCICAT_TOKEN": "<YOUR_TOKEN>" }
		}
	}
}
```

Replace `<YOUR_TOKEN>` with your token and restart Claude Desktop. The token goes in the environment so it never shows in a process list.

## If it does not work

- Press **Test connection** in Ocicat, under **Settings → Agents & MCP**.
- With the bridge, run `npx ocicat-mcp --help` in a terminal to check that Node and the bridge start.
