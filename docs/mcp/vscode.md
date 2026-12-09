[Español](../es/mcp/vscode.md)

# Connect VS Code

VS Code reads its MCP servers from an `mcp.json` file.

## Requirements

- VS Code with MCP support (agent mode in Copilot Chat).
- An Ocicat reachable over **https**, or on `localhost` if VS Code runs on the same machine.
- Your Ocicat account. A token is optional.

## Steps

1. In Ocicat, open **Settings → Agents & MCP**, choose the **VS Code** tab and press **Install in VS Code**: VS Code opens and offers to add the server. If you prefer to do it by hand, continue with the next steps.
2. Open the command palette and run **MCP: Open User Configuration**, or create `.vscode/mcp.json` in a project.
3. Add the server:

   ```json
   {
     "servers": {
       "ocicat": {
         "type": "http",
         "url": "https://{your-domain}/mcp"
       }
     }
   }
   ```

4. Save, start the **ocicat** server from the link that appears above it and sign in when it asks.

## With a token

If you cannot sign in, create a [personal token](README.md#signing-in-or-using-a-token) and add the header:

```json
{
	"servers": {
		"ocicat": {
			"type": "http",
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
- In VS Code, run **MCP: List Servers** to see the state and the log of the server.
