[Español](../es/mcp/windsurf.md)

# Connect Windsurf

Windsurf reads its MCP servers from an `mcp_config.json` file.

## Requirements

- Windsurf installed.
- An Ocicat reachable over **https**, or on `localhost` if Windsurf runs on the same machine.
- Your Ocicat account. A token is optional.

## Steps

1. Open your `mcp_config.json` file: in Windsurf, open the Cascade panel and its MCP settings, which has a button to edit the file (it lives in `~/.codeium/windsurf/`).
2. Add the server:

   ```json
   {
     "mcpServers": {
       "ocicat": {
         "serverUrl": "https://{your-domain}/mcp"
       }
     }
   }
   ```

3. Save and refresh the MCP list in Windsurf. Sign in when it asks.

## With a token

If you cannot sign in, create a [personal token](README.md#signing-in-or-using-a-token) and add the header:

```json
{
	"mcpServers": {
		"ocicat": {
			"serverUrl": "https://{your-domain}/mcp",
			"headers": {
				"Authorization": "Bearer <YOUR_TOKEN>"
			}
		}
	}
}
```

Replace `<YOUR_TOKEN>` with your token.

## If it does not work

- Press **Test connection** in Ocicat, under **Settings → Agents & MCP**.
- Check that the JSON is valid.
