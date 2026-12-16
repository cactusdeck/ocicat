[Español](../es/mcp/README.md)

# Connect an AI agent (MCP)

Ocicat speaks MCP (the Model Context Protocol): an AI agent can search, read and create tasks, move them and comment on them, with **your own permissions** and nothing more. These guides show how to connect each client to your installation.

Terms used here: workspace, project, task, cycle, milestone.

## What you need

- A running Ocicat reached through **https**. Services such as claude.ai call your installation from the internet, so `localhost` does not work for them. It does work for Claude Code, Cursor and other clients on the same machine.
- Your own Ocicat account.
- The **MCP address** of your installation: `https://{your-domain}/mcp`. Replace `{your-domain}` with the domain you installed Ocicat on. The Ocicat screen **Settings → Agents & MCP** shows the exact address and, per client, the same blocks these guides give.

## Pick your client

| Client                     | Guide                               |
| -------------------------- | ----------------------------------- |
| claude.ai (in the browser) | [claude.ai](claude-ai.md)           |
| Claude Desktop             | [Claude Desktop](claude-desktop.md) |
| Claude Code (terminal)     | [Claude Code](claude-code.md)       |
| Cursor                     | [Cursor](cursor.md)                 |
| VS Code                    | [VS Code](vscode.md)                |
| Windsurf                   | [Windsurf](windsurf.md)             |
| Any other client           | [Other client](other-client.md)     |

## Signing in or using a token

Most clients **sign you in** the first time: they open Ocicat in the browser, you sign in, choose what access to give, and nothing else is needed. This is the easiest way and the one the guides use first.

A client that cannot sign in by itself needs a **personal token**. Create one in **Settings → Agents & MCP → Create token**:

- **Access.** _Read only_ can search and read tasks and changes nothing. _Read and write_ also creates and edits tasks and comments.
- **Projects.** Every project you can see, or only the ones you pick.
- **Expires.** After a number of days, after one year, or never.

The token is shown **once**, when you finish: copy it then. You can revoke it at any time from the same screen, and any agent using it stops working right away. Treat it like a password.

When you reset or change your password, or an administrator disables your account, your tokens and the sign-ins of your agents end for good: create new tokens and sign the agents in again.

Disabling an account also revokes, for good, the tokens that person created for agent members of a workspace (the agents stay enabled and keep the tokens others created). A token created with Ocicat 1.0.0 has no recorded creator and is not revoked this way. While any of them is still live, **Settings → Agent members** shows a notice that lists them, with their agent and when each was made and last used: if someone you have disabled made any of them, revoke it there (one by one, or all at once).

## Check that it works

On **Settings → Agents & MCP**, press **Test connection** and use the client: it shows up in the list as connected, and "Works" appears after the first tool it uses.
