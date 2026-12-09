[Español](../es/mcp/claude-ai.md)

# Connect claude.ai

Add your Ocicat to claude.ai as a custom connector and Claude can work on your tasks in a conversation.

## Requirements

- An Ocicat reachable from the internet over **https**. claude.ai cannot reach `localhost` or a private network.
- A claude.ai plan that allows custom connectors. If you do not see the option, check your plan or ask the owner of your organization.
- Your Ocicat account. You do not need a token.

## Steps

1. In claude.ai open **Settings → Connectors → Add custom connector**.
2. Paste the MCP address of your installation:

   ```
   https://{your-domain}/mcp
   ```

3. Confirm. claude.ai opens Ocicat in the browser: sign in and choose what access to give.
4. Back in claude.ai, enable the connector in your conversation and ask for something, for example "list the open tasks of my project".

## If it does not work

- Open the address in a browser: it must answer from the internet and use a valid https certificate.
- Press **Test connection** in Ocicat, under **Settings → Agents & MCP**, to see whether the connection arrived.
- To limit what Claude can do, give it read-only access when Ocicat asks which access to give.
