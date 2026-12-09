[Español](../es/integrations/github.md)

# GitHub

Connect a GitHub repository and the pull requests and commits that name a task (for example `OCI-12`) are linked on its card. If you want, opening or merging the pull request also moves the task.

There is nothing to install on GitHub and no access to your code to give: GitHub sends its notices to an address on your Ocicat, signed with a secret only the two of you know. Ocicat does not call GitHub and stores neither the code nor the contents of the commits, only the title, the state, the author and the link.

## Connect a repository

A workspace admin does it, from the browser.

1. In Ocicat, open Settings → Integrations → GitHub and press **Connect a repository**. Give it a name you will recognize, for example `acme/web`.
2. Ocicat shows you the **events address** and a **secret**. The secret is shown **only once**: copy both now. The address has this form, and starts with your Ocicat's public address (`OCICAT_PUBLIC_URL`):

   ```
   https://board.example.com/api/v1/integrations/github/<id>/events
   ```

3. On GitHub, open the repository and go to **Settings → Webhooks → Add webhook**.
4. In **Payload URL** paste the events address.
5. In **Content type** choose **application/json**.
6. In **Secret** paste the secret.
7. Under “Which events would you like to trigger this webhook?” choose **Let me select individual events** and tick **Pull requests** and **Pushes**.
8. Press **Add webhook**. GitHub sends a test (`ping`): in Ocicat you will see the time of the **last event received**.

Ocicat's address has to be reachable from the internet (GitHub calls your server). A workspace can connect up to **20** repositories.

To change the secret, use **Rotate secret** in Ocicat: the old one stops working at once and GitHub cannot deliver until you paste the new one in the repository's webhook (Settings → Webhooks → edit → **Update webhook**).

## How tasks are linked

Ocicat looks for task keys, such as `OCI-12`, in:

- the **title** and the **description** of the pull request;
- the name of its **branch**;
- the **message** of each commit that is pushed.

Rules:

- The key can be in upper or lower case (`pul-12` works) and has to belong to a project of the workspace that is not archived. The previous keys of a project whose key you changed work too.
- `OCI-123` does not count as `OCI-12`, and `XOCI-1` does not count as `OCI-1`.
- An address such as `https://example.com/OCI-12` does not name the task.
- Each event links at most **20** tasks (different ones).
- If you name a task that does not exist, or that belongs to another workspace, nothing happens: it is ignored.

Each linked pull request or commit appears on the task's card with its title, its author and its state (open, merged or closed) and is noted in the history. An assistant connected over MCP sees them too: `get_issue` includes them in its answer.

A commit is considered **merged** when it reaches the repository's default branch. If you later merge that branch into another one, the commit does not go back to “open”.

If you redeliver a delivery from GitHub (Settings → Webhooks → Recent Deliveries → Redeliver), Ocicat recognizes it by its identifier (`X-GitHub-Delivery`) and does not apply it twice for 7 days.

## Moving tasks

The integration's screen has two options, on when you connect:

- **Move when the PR opens.** When a pull request is opened (not as a draft) or marked as ready for review, the tasks it names move to the project's first “in progress” status, if they had not started yet.
- **Move when merged.** When a pull request is merged, the tasks it names move to the project's first “done” status, if they were not already done or canceled.

Details worth knowing:

- Only the tasks the **current text** of the pull request names are moved. If you remove a key from the title, the existing link stays, but that task stops moving.
- Reopening a pull request, editing it or closing it without merging moves **nothing**.
- A task that is already in progress, done or canceled is not moved backwards.
- If the project has no status in the category it should move to, the task does not move and the link notes it.
- Commits link but **do not move** tasks, not even when they reach the default branch.
- The change stays in the history as made by **GitHub**, with the pull request's details, and notifies whoever follows the task and the workspace's webhooks. A status change made by the integration arrives as `task.status_changed`, and a new link or one that changes state arrives as `task.updated` with `links` in `changes` (see [Webhooks](webhooks.md)).
- **Undo.** A workspace admin can undo GitHub's moves, in the task's **Activity** block, with the **Undo** button on that line, the same as an agent's. Other changes made from the web are not undone.

## Security

- The events address is public, but it only accepts notices with the right signature: Ocicat checks the `X-Hub-Signature-256` header (HMAC-SHA256 of the body with your secret) **before** reading the content.
- A bad signature and an integration that does not exist get the same answer (`404`), so that nobody finds out which identifiers exist. Repeated rejections from one address are limited; signed notices never are.
- Ocicat accepts bodies of up to **1 MB** and only looks at the `pull_request`, `push` and `ping` events; the rest answer `204` without doing anything.
- Disconnecting a repository (**Disconnect**) makes Ocicat stop receiving its events. The links the tasks already have stay. Delete the webhook on GitHub too.
- Access tokens (the agents') cannot connect or administer integrations.

## Troubleshooting

- **GitHub shows a red error under “Recent Deliveries”.** Open the delivery and look at the response. `404` is almost always a wrong secret or a deleted integration: rotate the secret and paste it again. `400` with “The body is not JSON” means the content type is not `application/json`.
- **The “last event received” does not appear.** GitHub is not reaching your Ocicat: check that the public address is reachable from the internet and that `OCICAT_PUBLIC_URL` is the one you use in the browser.
- **The pull request was not linked.** Check that the key is written correctly and belongs to an active project of the workspace. Changes to the text of an already open pull request are read when GitHub sends a new event (editing it, pushing a commit, and so on).
