# Changelog

All notable changes to Ocicat. The format is one section per version, newest first.

## 1.0.1 — 2026-12-17

A security release of Ocicat 1.0. It fixes the problems listed below, and updating is recommended
for every installation. The database migrations it brings run on their own when Ocicat starts and
only add columns. After updating:

- Set `OCICAT_TRUST_PROXY` on every installation: `0` when people reach Ocicat directly, `1` when
  a proxy is the only way in.
- Open Settings > Agent members: tokens created for agents with 1.0.0 have no recorded creator,
  and a notice lists them so that you can revoke those that people who are now disabled created.
- After a password reset or change, create new personal access tokens and sign MCP clients in
  again: the reset or change now revokes them.
- Update `ocicat-mcp`; it asks you to sign in once more.
- An invitation sent by email no longer shows its link to whoever created it. Password-change
  links that an administrator created with 1.0.0 no longer work: create a new one if needed.

### Security

- `ocicat-mcp` (the stdio bridge): the sign-in page that the server names is opened only when
  its address is `https` (or `http` on this machine, or on the address you accepted with
  `--allow-http`), and the browser is started without going through a command shell (on
  Windows, with `rundll32.exe` from the system folder, never one found on `PATH`). Any other
  address is refused and the bridge asks for `OCICAT_TOKEN` instead. Update `ocicat-mcp` to the
  latest version, in particular on Windows.
- `ocicat-mcp`: a stored sign-in now belongs to one exact `/mcp` address (scheme, host, port and
  path), so a second installation on the same host never receives it. Sign-ins stored by
  `ocicat-mcp` 1.0.0 were kept per host only and cannot be matched to one address, so they are
  no longer read: after updating, the bridge asks you to sign in once more. The old files in
  `~/.config/ocicat-mcp/` (named after the host alone, such as `ocicat.example.com.json`) can be
  deleted. Deleting them does not end those sign-ins: their refresh tokens stay valid on the
  server until they expire or are revoked. Revoke the old sign-ins in Settings > Agents & MCP,
  where each one is listed among your tokens under its client's name.
- Disabling an account now revokes, for good, its personal access tokens, the sign-ins of its
  MCP clients (OAuth authorizations, their refresh tokens and pending codes) and its unused
  password-reset links, besides closing its sessions. Before, they only stopped working while
  the account was disabled and worked again once it was enabled. Enabling an account (or an
  agent) also revokes any token left from an earlier disable. After enabling an account, its
  owner creates new tokens and signs their MCP clients in again. The invitations the account
  created that could still be accepted are revoked too, for good: enabling the account does not
  bring them back, and its owner invites again. Enabling an account that was disabled before
  this version also revokes the invitations it created. The tokens the account created for an
  agent are revoked too (the agent stays enabled and keeps the tokens others created), and the
  agent's open connections are closed. Ocicat records who created a token only from this version
  on (the database gains a column, `api_tokens.created_by`, added by the automatic migration):
  tokens created for an agent with an earlier version are not revoked automatically. While any
  of them is still live, Settings > Agent members shows a notice that lists them, with their
  agent and when each was made and last used: revoke there those that people who are now
  disabled created, one by one or all at once. Nothing is revoked without asking, and the notice
  goes away when none are left.
- Resetting a password (with a mailed link or one an administrator created) and changing it
  from the profile now also revoke the person's personal access tokens, MCP client sign-ins and
  pending authorization codes, not only their other sessions. The same happens to the earlier
  registrant when someone signs in with Google or GitHub to an account whose address was never
  proven. After a password reset or change, create new tokens and sign MCP clients in again.
- A password-change link that an administrator creates for someone now records who created it
  and is checked again when it is used: it works only if its creator, with the role they hold at
  that moment (not the one they held when creating it), could still create it for its person.
  While the creator is a workspace administrator, the link stops working if its person has since
  joined a workspace the creator does not administer, become a workspace administrator or an
  installation administrator, or been disabled. While the creator is an installation
  administrator, the link only requires that its person is still an active account; this also
  applies to a link made by a workspace administrator who has since become an installation
  administrator. The link stops working if its creator could no longer create it (demoted or
  disabled), and a link refused once stays dead. Disabling the creator, removing their
  installation administrator role, or resetting or changing their password deletes the unused
  links they created. Links created before this version by an administrator no longer work:
  create a new one if needed (mailed links are not affected).
  The database gains a column (`password_resets.created_by`), added by the automatic migration.
- An invitation sent by email no longer shows its link to the person who created it: the link
  reaches only the invited address, so accepting it keeps proving that address. The API answer
  of `POST /api/v1/workspaces/:ws/invitations` now has `"url": null` when `emailed` is `true`;
  the link still comes back when the mail could not be sent or for an invitation by link. If
  someone did not get the mail, create the invitation again (it replaces the previous one).
  Administrators who want to be sure can revoke and send again the email invitations still
  pending from before this version.
- A live connection (`/api/v1/realtime`) opened with a token now stays bound to the token
  secret it opened with: when an MCP client refreshes its sign-in, which replaces that secret,
  connections opened with the old secret close within a minute. Clients reconnect with their
  current token, as they already do after a restart.
- The limit of 50 active tokens per person now counts an MCP client sign-in for as long as it can
  be refreshed when a personal token is created, as it already did when a sign-in was created.
  Someone at the limit revokes a token or a sign-in before creating another.
- Webhook addresses: an IPv6 address in the exact form a NAT64 gateway translates to an IPv4
  address (RFC 6052, with bits 64-71 and the bytes after the IPv4 address zero, which is how a
  DNS64 server synthesises them for any prefix length, and so any address under a `/96`
  prefix) is now judged by that IPv4 address too, so one that leads to a private address needs
  the **Local network** mark and one that leads to a link-local or cloud metadata address is
  refused. Addresses in the local-use NAT64 range `64:ff9b:1::/48` are always refused. Under a
  gateway's own `/32` to `/64` prefix, an address whose bits 64-71 or trailing bytes are not
  zero is not covered: some translators still map it to an IPv4 address. If Ocicat runs on an
  IPv6-only network behind a NAT64 gateway with its own prefix, also block internal ranges at
  the network level, as the [webhooks guide](docs/integrations/webhooks.md#create-a-webhook)
  explains. Public IPv6 hosts are not affected unless their address happens to have the
  covered form with a private or internal IPv4 address in it.
- Webhook addresses: `168.63.129.16`, the address through which Azure virtual machines reach
  their platform services, is now refused like the other cloud metadata addresses, with or
  without the **Local network** mark.
- `OCICAT_TRUST_PROXY`: left unset (the default, which does not change), Ocicat believes the
  `X-Forwarded-For` header of any connection from a loopback or private address, so whatever
  reaches it from such a network, not only a proxy, chooses the address its requests count
  under for the rate limits. The installation guides, the README and
  `deploy/docker-compose.platform.yml` now ask you to set it on every installation: `0` when
  people reach Ocicat directly (also on a private network), `1` when a proxy is the only way in.
- `OCICAT_SMTP_URL` with `smtp://` now requires STARTTLS, as the STARTTLS choice in
  **Administration → Email** already did: if the server does not offer it, the email is not
  sent (before, it went out unencrypted). A server on this same machine (`localhost`,
  `127.0.0.1`, `[::1]`) is the exception: it is sent to unencrypted, and the admin screen now
  shows that connection as **None**. To send without encryption to a server on another host,
  leave `OCICAT_SMTP_URL` unset and choose **None** in **Administration → Email**.
- `OCICAT_SMTP_URL` can no longer carry options that change encryption in its query (after
  `?`): `secure`, `requireTLS`, `ignoreTLS`, `opportunisticTLS`, `service` or any `tls.` option.
  They took precedence over the STARTTLS requirement while **Administration → Email** still
  showed STARTTLS. With one of them, Ocicat does not start and says why. This includes
  `tls.rejectUnauthorized=false`: for a mail server whose certificate is not trusted, add its
  certificate authority with `NODE_EXTRA_CA_CERTS`, or leave `OCICAT_SMTP_URL` unset and choose
  the connection in **Administration → Email**.
- MCP tools: `search_issues` now takes at most 10 custom fields in `fields`, and `create_issue`,
  `update_issue` and `bulk_update` at most 20 (as their description already said). A call with
  more is refused with a validation error that says so, before any lookup runs.
- With a `localhost` (or `127.0.0.1`) `OCICAT_PUBLIC_URL`, the development mode that needs no
  setup link, Ocicat now listens on `127.0.0.1` only, so other machines on the network cannot
  reach it. The Docker image is not affected (it still listens on every interface inside the
  container): there, publish the port on `127.0.0.1` (`-p 127.0.0.1:3000:3000`). Nor is the
  installation with Caddy, which publishes ports 80 and 443 on every address: do not set
  `OCICAT_DOMAIN=localhost` on a machine that other devices can reach. Installations with a
  domain are not affected.
- The notification list asked for with a token limited to some projects now holds only the
  notices of those projects, as the unread list and count already did. Before, the full list
  also showed when and of what kind the person's notices about other projects were (without
  their task). For the same reason, a live connection (`/api/v1/realtime`) opened with such a
  token no longer receives the `notification` event, whose unread count covers every project
  of the person. The API still gives such a token the unread count of its own projects.
- Shared views: their owner can rename or change one only while they may still share in its
  project or workspace (as when sharing it). Someone made a guest, or who lost the right to
  change the project, can still un-share their view or delete it, and edit it once it is
  personal; whoever manages the project or workspace can still edit it. The view menu now
  offers **Delete** to a view's owner in that case, and in an archived project, as the server
  already allowed.
- Rate limits per address now also know the address's network (an IPv4 /24 or an IPv6 /48).
  One network may hold at most 1,000 counters in each limit (sign-in, password reset,
  invitations, failed tokens and similar); past that, only that network gets "Too many attempts"
  (429) until its oldest counter ends. One network therefore can no longer make a limit drop a
  counter that is still running, its own included. If many networks fill a limit (50,000
  counters) together, the network with the most counters gives up its oldest one, so the people
  of other networks are never refused because of it. That counter ends early, so whoever holds
  many networks (50 or more) can restart the per-address counters of their own addresses; the
  per-account sign-in limit below is never dropped this way. Sign-in also counts failed attempts per
  address across all accounts: after 100 failures in 15 minutes, that address gets "Too many
  attempts" (429) until the 15 minutes pass. Successful sign-ins do not count, nor attempts
  already refused by another sign-in limit.
- Sign-in now also limits failed attempts per account across all addresses: after 30 failures
  in 5 minutes, that account gets "Too many attempts" (429) from new places until the
  5 minutes pass. One address alone cannot set it off, and a network (IPv4 /24 or IPv6 /48) the
  account signed in from successfully in the last 30 days is exempt, so its owner is not kept
  out (that list is kept in memory and starts empty after a restart). An attempt the per
  (account, address) limit cannot count, because its network already holds 1,000 of those
  counters, is let through and counted by the per-account limit instead, even from such a
  network, so those attempts stay within 30 every 5 minutes. The per-account counters are a
  fixed table of 65,536 that never drops one to make room for others, however many accounts or
  networks are counted; two accounts that share a counter by chance share its limit. The limits
  are described in
  [Troubleshooting](docs/install/troubleshooting.md#someone-cannot-sign-in-too-many-attempts).
- GitHub events address: a notice with no valid signature header, for an integration that does
  not exist or with a declared size over 1 MB is now refused before its body is read or any
  secret is used, and it counts toward the per-address limit at once. Signed notices are still
  never limited.
- MCP: besides 60 tool calls a minute per session, a token now has 120 tool calls a minute for
  all its sessions together, so opening new sessions does not start a new count. A call over
  the limit gets an error that says when to retry.
- Live updates (`/api/v1/realtime`): a connection that presents a token that does not work now
  counts toward the same per-address limit of failed tokens as the REST API and `/mcp` (60 a
  minute). Past it, the connection is refused with 429.
- MCP client registration (`/oauth/register`): once the installation holds its 1,000 clients,
  the oldest client that never completed a sign-in and registered more than an hour ago now
  makes room for the new one, instead of every new client being refused until the daily
  cleanup. Registrations are also limited per network (60 an hour per IPv4 /24 or IPv6 /48),
  besides the 20 an hour per address; a registration refused by the per-address limit does not
  count toward its network's 60. The hour protects a sign-in that starts up to 50 minutes after
  its registration. Its cost: about 1,000 registrations an hour (from 17 or more networks) are
  enough to keep every client younger than an hour, and while that lasts new registrations are
  refused, where about 3,000 an hour were needed with the earlier 20 minutes. Clients that are
  already signed in are not affected.
- File uploads (attachments, board backgrounds, imports, logos and the module): of the 4 uploads
  the installation reads at once, one person may now hold 2 and one workspace 3, so a single
  account cannot take every slot. An upload past its share gets "Too many uploads in progress"
  (429) and can be retried a few seconds later.

### Changed

- Board: whoever manages a project's statuses now manages its columns on the board itself. Add
  column, after the last one, asks for a name and a group (not started, in progress, done or
  canceled) and puts the column at the end of that group. The "⋯" menu of each column adds a
  column to its left or right, renames it, changes its color or task limit, moves it one place
  within its group and deletes it (its tasks go to the status you choose). A column's heading
  can also be dragged within its group; dropped in another group it goes back, with a notice,
  because that would change the state of its tasks. Project settings > Statuses stays as it was.
  Creating a status through the API (`POST /projects/:id/statuses`) takes an optional
  `afterStatusId` to place it in one step, right after that status (first with `null`); a place
  that would split its category or leave it is refused.
- Profile: a content width for each person, in Settings > Profile. Pages keep a 960 px column
  (1120 px for a task) by default; with Full width they use all the space next to the sidebar.
  It adds one column to the profile (`users.content_width`).
- Appearance: the tint of the backgrounds now follows the accent color, and an option turns the
  tint off. Before, the backgrounds kept a fixed green hue whatever the accent.
- Appearance: a loading animation of your own. In Administration > Appearance (and in each
  space's Settings > Appearance, which may inherit it), an animated GIF, WebP or PNG of up to
  1 MB replaces the cat while something loads; the page carries the installation's before the
  JavaScript arrives. GIF is taken only there, never as a logo or favicon.
- Tasks: a task opens from a list or a board as a side panel (now wider) or as a centered window,
  as each person chooses in Settings > Profile or from the switch in the task's header (it adds
  `users.task_view` to the profile). The full page of a task has a «Volver» link back to where it
  was opened, or to the project's board with the task open. The status, priority, cycle and
  milestone selects show their icons, the people and label pickers show the chosen avatars and
  colors, and the start and due dates share one Dates control.
- Tasks: a task reads as a document with a column of properties beside it, the same in the side
  panel, the centered window and the full page. Status, priority, assignees and dates are always
  in view; type, epic, parent, cycle, milestone, estimate, labels and custom fields wait under
  «Más detalles», which stays open or closed as each person last left it (a shortcut to one of
  them opens it). Below 840 px the properties become a row of compact controls under the title.
  Comments and the whole activity are two tabs (the box to comment is under Comments), and files
  can be dropped on the task to attach them. `GET /tasks/:id/activity` takes an optional `type`
  (`comment` or `event`) to list only one of them.
- Tasks: the description is edited as it looks, with a toolbar for bold, italic, code, links,
  headings, lists, task lists, quotes, code blocks and files, and it is still stored as Markdown.
  The «Markdown» toggle shows the source at any time. A description that the visual editor would
  write back differently (`*` bullets, reference links, raw HTML…) opens as Markdown with a note,
  so it is never rewritten without the person seeing it. Images can be pasted or dropped in both
  modes. The editor loads only when a description is edited.
- Tasks: a new task is created in the same sheet and layout as a task is viewed (side panel or
  centered window, as each person chose): a big title, the visual description, files to drop,
  and the column with status, priority, assignees (with the main one) and dates, the rest under
  «Más detalles», now with dates, estimate, epic, parent and main assignee too. The foot has the
  template, «Crear otra» (keeps the sheet open for the next task, as «Crear y seguir» did) and
  «Crear tarea»; Ctrl/⌘+Enter creates it from anywhere in the sheet. Files and pasted images wait
  in the sheet and upload once the task exists; one that fails is named in a notice with a retry,
  and the task stays. «Abrir» in the notice opens the new task in the sheet.
- Layout: the sidebar stays fixed and the main area is the one that scrolls; lists load the next
  page ahead of the scroll inside that area, and the backlog keeps the room of the tasks not yet
  loaded, so a page that arrives no longer pushes down what is on screen; a long tab label stays
  on one line and the tabs that do not fit flow onto another row; the logo preview fits a square
  logo instead of cropping it; the MCP delete switch no longer touches the workspace form's Save
  button; and the What's new and Source code links in Administration use the accent color.

## 1.0.0 — 2026-12-14

First release of Ocicat: work boards you host yourself, usable by people and by
AI agents.

### Boards

- Workspaces, teams, projects, and members with roles and invitations.
- Board and list views with drag and drop, custom statuses with column limits, priorities,
  labels, custom fields, assignees and sub-tasks.
- Markdown descriptions and comments, mentions, attachments and activity history.
- Real-time updates and presence, command palette, search, saved views, "My tasks", an inbox
  of notifications and read-only public links.

### Planning

- Backlog and cycles, with roll-over of unfinished work.
- Milestones, roadmap, timeline and calendar.
- Start and due dates, dependencies, estimates and task templates.

### MCP and agents

- Built-in MCP server, with a stdio bridge for clients that cannot speak HTTP.
- Agents as members, personal access tokens with limited scopes, a log of what each agent
  did, and undo of an agent's session.
- Ready-made connection instructions for common MCP clients.

### Integrations

- Signed webhooks with retries and delivery log.
- GitHub links, email notifications and digests, sign-in with Google or GitHub.
- Imports from Jira (CSV), Linear (CSV), Trello and any CSV; exports to JSON and CSV.
- Attachments on disk or in S3-compatible storage.

### PostgreSQL

- SQLite by default; PostgreSQL 14 to 17 for new installations, with its own compose file
  and backup instructions.

### Customization

- Your own name, logo, colors, board backgrounds and sign-in screen.
- Interface in English and Spanish, light and dark themes.
- A documented extension interface for server and web modules.

### Deployment notes

- One container image for amd64 and arm64, with `docker compose` files for a server with
  Caddy (automatic https), for PostgreSQL, and for platforms that provide https themselves.
- All data lives in one volume. `ocicat backup` and `ocicat restore` cover it; with PostgreSQL
  the database is backed up with `pg_dump`.
- Memory budget: below 300 MB of resident memory under load.
- Building the image yourself now requires `--build-arg OCICAT_VERSION=<version>` and Docker
  Engine 25 or later.
- Third-party licenses are listed in `/app/THIRD-PARTY.txt` in the image and at
  `/THIRD-PARTY.txt` of a running installation.
