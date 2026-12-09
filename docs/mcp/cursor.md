[Español](../es/mcp/cursor.md)

# Connect Cursor

Cursor reads its MCP servers from an `mcp.json` file.

## Requirements

- Cursor installed.
- An Ocicat reachable over **https**, or on `localhost` if Cursor runs on the same machine.
- Your Ocicat account. A token is optional.

## Steps

1. In Ocicat, open **Settings → Agents & MCP**, choose the **Cursor** tab and press **Install in Cursor**: Cursor opens and adds the server. If you prefer to do it by hand, continue with the next steps.
2. Open your `mcp.json` file: `~/.cursor/mcp.json` for every project, or `.cursor/mcp.json` inside one project.
3. Add the server:

   ```json
   {
     "mcpServers": {
       "ocicat": {
         "url": "https://{your-domain}/mcp"
       }
     }
   }
   ```

4. Save. In Cursor's settings, under MCP, the **ocicat** server appears: turn it on and sign in when it asks.

## With a token

If your Cursor cannot sign in, create a [personal token](README.md#signing-in-or-using-a-token) and add the header:

```json
{
	"mcpServers": {
		"ocicat": {
			"url": "https://{your-domain}/mcp",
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
- Check that the JSON is valid: a trailing comma is enough to make Cursor ignore the file.
