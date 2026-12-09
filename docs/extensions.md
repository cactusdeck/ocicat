[Español](es/extensions.md)

# Extensions

Ocicat accepts **one external module** (an extension) that is activated and deactivated while Ocicat is running. The module adds permissions, routes, MCP tools, listeners, jobs, its own tables, live events, branding and pieces of interface. Ocicat does not know what it brings: it only offers seams.

This guide is for whoever writes a module. Deactivating removes everything the module plugged in and **keeps its data**. Without a module, Ocicat behaves as it always does.

## The server contract

The server receives an already imported `Extension` object: `{ id, version, apiVersion: 1, setup(host) }`. The types are in `apps/server/src/extensions/types.ts`.

- `id` matches `^[a-z][a-z0-9]{1,30}$` (no hyphens: that way `ext_<id>_` is never the prefix of another id's tables) and is the **prefix of everything**: routes `/api/v1/ext/<id>/…`, MCP tools `<id>_<name>`, actions `ext.<id>.…`, tables `ext_<id>_*`, files `ext/<id>/…`, text keys `ext.<id>.…` and live events.
- Any other `apiVersion` leaves the extension `incompatible`, without calling `setup`.
- If `setup` throws, a name clashes or a piece does not have the requested shape, what was registered is undone and the state stays `failed` with the message (no stack).
- `setup` and `start` have **15 s** each. A `setup` that does not finish in time leaves the activation `failed`; if it finishes later, its pieces get `dispose` and are never plugged in. A `start` that does not finish in time counts as one that throws. Slow things (an initial load, a connection that takes a while) go in the background.

### `HostApi`, what `setup` receives

- `ctx`: **the same** object as the process's, with its write queue. Nothing is hidden: the module runs in the same process.
- `core`, `shared` and `lib` (`z`, `Hono`, `drizzle`): the host's copies. The module does not bring its own. Its routes are created with `host.lib.Hono`.
- `files`: its files, with UUID keys stored as `ext/<id>/<key>`. **Never** use `ctx.files` with a UUID key: the orphan cleanup would delete it.
- `log`: lines with the prefix `[ext:<id>]`.
- `auth.signIn(c, userId, { next })`: opens a session and redirects (see "Signing in").
- `auth.setLoginMethods(methods)`: changes its sign-in buttons while the module is active (see "Sign-in buttons").
- `mcp.run(name, input, actor)`: runs a tool just as it was asked for (see "MCP").
- `brand.set(parts)`: changes the branding while the module is active, without activating it again (see "Branding").
- `workspaces.guardTokenWrites(tx, actor, workspaceId, who)`: leaves a workspace's token writes paused while the module is missing (see "Pausing token writes").
- `publicUrl`: the installation's public address, `OCICAT_PUBLIC_URL` as Ocicat reads it: an origin with no trailing slash (`https://ocicat.example.com`). It is the same as `ctx.publicUrl`.
- `ocicatVersion` and `dialect` (`sqlite` or `postgres`).

### `ExtensionParts`, what `setup` returns

All the pieces are optional.

| Piece                                  | What it does                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| `migrations`                           | Per dialect, from the oldest to the newest (see "Its own tables").                 |
| `policy`                               | Decides the `ext.*` actions; for the rest it calls `next()`.                       |
| `hooks`                                | `taskEvents` and `adminEvents` (inside the transaction) and `afterCommit` (after). |
| `tokenActions`                         | `ext.<id>.*` actions a token can do, `read` and `write`.                           |
| `maintenance`                          | Steps that run with Ocicat's. A failure is logged and brings nothing down.         |
| `start` / `stop`                       | Its own loops. The module is already active **during** `start`.                    |
| `routes`, `bearerRules`, `publicPosts` | Its API under `/api/v1/ext/<id>/` (see "HTTP").                                    |
| `loginMethods`                         | Sign-in buttons, public, served from `/instance`.                                  |
| `web`                                  | The interface chunk: `{ entry, asset(path) }`.                                     |
| `tools`, `beforeTool`                  | MCP tools and the step that runs before each call.                                 |
| `brand`                                | White label (see "Branding").                                                      |
| `dispose`                              | The last thing: frees what `setup` took.                                           |

An undo (of an event or of a session) behaves like any batch change:

- It reaches `taskEvents` and `afterCommit` in **a single** call with all its entries. A task may appear in several entries, and a change that cannot be undone reaches no listener.
- **All** the events of those entries carry their `id`, not only the first of each undone change.
- Everything it writes carries **the same** instant: `ctx.now()` is read once.
- The workspace's webhooks get **one** `task.updated` delivery per task, with the union of the changed fields, and **one** `task.status_changed` per task.

Everything else stays as before: the result, the history, the tables, the notices to agents, the live events and the errors. The tests keep a frozen copy of the previous undo (`packages/core/src/testing/undoLegacy.ts`) as an equivalence guard until the next major version. A deliberate change of behavior is made on both sides.

`host.onChange` notifies right after each change of the active extension: after plugging it in (before `start`) and after removing it (before `dispose`). A replacement is **a single** change, from the previous one to the new one.

## Rules

- **Prefixes.** Whatever does not carry the module's prefix is discarded with a warning, or makes the activation fail.
- **No `runTx` inside `runTx`.** Transaction listeners receive `tx` and write with it. Whatever needs another transaction goes in `afterCommit`, which runs after the commit, outside the queue and in order. A nested `runTx` is rejected with an error, it does not hang.
- **Listeners abort.** A policy or a transaction listener that throws makes that whole request fail, on PostgreSQL too: the audit and the rules stay consistent with the data. While the module fails, that write cannot be made.
- **The data stays.** Deactivating deletes neither the module's tables nor its control table. Ocicat starts and migrates the same with or without them.
- **Tokens never administer.** The module's policy cannot grant `instance.manage` to someone who does not have it, nor anything to a token outside its limits or to a disabled user. Ocicat checks this **after** the policy.
- **`project.share` belongs to Community.** Publishing a project's read-only public link is done by workspace admins and installation administrators, never by a member for being one, nor by a token. A policy may widen it; to a token, never.
- **`q.call`, to memoize within one call; never across calls.** The policy receives `q.call`, an empty frozen object that identifies **one** service call: the checks that call makes with its access memo share it (one per workspace and database; for example, those for all the projects of "My tasks"), and no other call sees the same one. The checks the call makes without its memo do not receive it. Use it as the key of a `WeakMap` created in `setup` so as not to repeat queries within that call. On a lone check it does not arrive (`undefined`): then nothing is memoized, except inside a transaction (`q.ctx.db` is the `tx`), which also lasts a single call. Nothing memoized survives the call: a changed permission applies to the next one.
- **What a person can do in a project is decided by the server.** A project's detail carries `rights` (`comment`, `write`, `manage`) computed with `can`, the policy included: the interface hides or disables what the person cannot do there. The policy is still the authority on every request.
- **Tokens limited to projects.** A workspace's `ext.*` reads pass. What the module returns to those tokens it filters itself with `project.read`.
- **An action in both `read` and `write`** of `tokenActions` counts only as a write.
- **`tokenActions` without administration.** Do not put there the actions the module uses to administer itself (roles, license, audit, settings): a token would perform them through the module, and tokens do not administer. Those actions are only for a person's session.
- **Synchronous code cannot be cut off.** A synchronous callback that does not finish (a `mailFooter`, for example) blocks the whole process.
- **A call hanging inside `runTx`** holds the queue and delays deactivation.

## Replacing a module

Activating another version while a module is active leaves no gap:

1. The new one is prepared with the previous one **still active**: its `setup`, the shape of its pieces and its migrations.
2. If any of that fails, the new one gets `dispose` and the previous one stays as it was, with no `stop` or `dispose`.
3. Otherwise, the previous one's `stop` and then, in **a single transaction**, the previous one is unplugged and the new one plugged in: no request or transaction sees a moment without one of the two: the policy, the listeners, the routes, the MCP tools, the web chunk and the branding change in that same step. `status()` and `onChange` report it as soon as the transaction ends.
4. The new one's `start`. If it throws or does not finish in 15 s, it goes back to the previous one (with another `start`) and the new one gets `dispose`. If the previous one does not start either, none is left active.
5. When the previous one's calls finish, its `dispose`.

What that asks of the module:

- **Additive migrations.** The new one's are applied while the previous one is still serving: for a few seconds, the old code works on the new schema. Add tables, columns that accept nulls or have a default, and indexes; drop or rename in a version **later** than the one that stopped using them.
- If the new one applied migrations and then failed, the previous one stays active until Ocicat restarts. Then the database has migrations the previous one does not know ("data from a newer version") and it stays inactive until a version that works is activated. Migrations are not undone.
- While the new one is being prepared, two `setup`s of the same `id` coexist: nothing `setup` does can count on being the only one.

## Startup

Ocicat activates the stored module **before** listening: the first request already sees its policy. If its activation fails (also because of the 15 s of `setup` or `start`), Ocicat starts without it and Administration → License says why. What the module publishes live during that first `start` is lost: nobody is connected yet.

## Pausing token writes

A module that controls what tokens write can ask that, while it is missing, those tokens only read.

- `host.workspaces.guardTokenWrites(tx, actor, workspaceId, who)` sets it (`who`: `"agents"`, the tokens of agent members; `"all"`, all of them, personal and OAuth ones too) or removes it (`null`). It goes inside `runTx`, with its `tx`, and leaves `settings.changed` with `data.writePause` (`agents`, `all` or `null`); with the value it already has, it writes and announces nothing, so it can be called on every save. Only the active extension: from `setup`, or once unplugged, it is rejected at once.
- While that extension (by its `id`) is the active one, the pause stops nothing. When it is missing (deactivated, failed, another in its place), `can` denies the affected tokens their writes (`project.comment`, `project.write`, `project.create`, `label.manage`, `milestone.manage` and the `write` ones of `tokenActions`), through the REST API and through MCP. Reading stays the same and a web session is never stopped. `can` never throws (a project's detail says `rights.write: false`); `assertCan` explains it: `forbidden` with “Token writes are paused in this workspace: the extension that controls them is missing…” and `details.reason: "token_writes_paused"`. The MCP says it in the client's language.
- Replacing the module with another version with the same `id` leaves no paused moment: `ctx.hooks.extensionId` changes in the same transaction as the replacement.
- **It fails closed.** When Ocicat starts, until the module is activated (or if its activation fails), the affected tokens do not write.
- For whoever leaves the module for good: a workspace admin (or installation administrator), with their session, presses **Resume** in Settings → Agents & MCP and confirms (`DELETE /api/v1/workspaces/:ws/token-write-guard`, 204). With the extension that set it active, it answers 409: the pause is changed from that extension's settings. Its admins see `tokenWritesPaused: true` on the workspace (`/auth/me`, `GET /workspaces/:ws`) only while the pause is in force; without a pause, the field does not appear.
- Personal writes without a `can` action (one's own views, inbox marks) are not included: they change nobody's work.
- The pause is read once per call, with the access memo, and only for a token that is writing.

## System runs

A module that changes tasks on its own (with no person involved) writes as the system actor: `{ kind: "system", clientName, runId }`. The history shows `clientName` instead of "Ocicat"; `runId` groups what **one** run did.

- **Shape.** `runId` matches `SYSTEM_RUN_ID` (`^[a-z][a-z0-9]{1,30}:[A-Za-z0-9._:-]{1,160}$`, exported by `@ocicat/core`) and **starts with the extension's id** and `:` (for example, `<id>:job-1`); the module chooses what comes after. A `runId` with any other shape makes the whole write fail: it is a programming error, nothing is saved. The error is a `OcicatError` `validation` with `details.reason` = `"bad_run_id"` (`BAD_RUN_ID`), which arrives the same to whoever rebuilds what its listener threw.
- **It is stored as the history's session** (`task_events.agent_session_id`), without a person (`actor_id` null) and without a token. An agent session never carries `:`, so the two never coincide.
- **Who undoes.** Only a workspace admin with the web session: one event with `undoEvent`, or the whole run with `undoSession(actor, runId, workspace)`, the same as with an agent (what someone changed afterwards is skipped with `changed_since`; more than 500 changes are undone event by event). A member gets `forbidden` on an event and `not_found` on the run; a token, never: `not_undoable` on an event and `not_found` on the run. On the web, only a workspace admin sees the **Undo** button on those lines, as with GitHub's moves.
- **They are not agent sessions.** Settings → Agents & MCP (`listAgentSessions`) does not list them: offering them is up to the module.
- **Without `runId`, nothing changes.** System changes without a `runId` (cycle rollover, an import) still cannot be undone; GitHub's moves, the same as before.
- What a run writes reaches the `taskEvents` listeners with its `actor`, `runId` included: a listener that wants to recognize its own looks at the prefix, and treats any other `runId` as foreign.

## The signed module

On an installation, the module arrives in a signed `.ocicatmod` file the administrator uploads in Administration → License ([license.md](license.md)). Ocicat verifies it whole in memory and imports it from those bytes (a `data:` URL), never reading it again from disk:

- The server file is **a single ESM** whose default export is the `Extension`. **No bare imports**: an `import "hono"` does not load (there is nowhere to resolve it from). What is shared arrives through `host` (`host.lib`, `host.core`, `host.shared`); `node:*` can be imported. Bundle everything into it, like the web chunk.
- The `Extension`'s `id`, `version` and `apiVersion` must be those of the manifest: otherwise it is not activated (`load_failed`).
- Ocicat serves the web chunk from the signed files under the folder of `manifest.web` (the entry is that path, relative to its folder), with the type according to the file extension: `.js` and `.mjs`, `.css`, `.json`, `.svg`, `.png` and `.woff2`. Any other extension is not served, nor is the server file, and a `web` returned by `setup` is ignored with a warning.
- The chunk's address follows the manifest's bytes: another signed file with the same version has another address, and no cache serves the old one.
- Each file is imported **once** per process. If the same module is activated again without a restart (when the key is put back, or when going back after a failed replacement), `setup` is called again on the same object: whatever the module keeps outside `setup` (file-level variables) is still there. Keep the state inside `setup`.
- Each different version that is loaded stays in the process memory until Ocicat restarts: Node does not unload an imported module.

## Its own tables

- One statement per `--> statement-breakpoint`, as drizzle-kit generates them.
- Only these are allowed:
  - `CREATE TABLE (…)` and `CREATE [UNIQUE] INDEX`;
  - `ALTER TABLE` with `ADD`, `DROP`, `ALTER` or `RENAME`;
  - `DROP TABLE` or `DROP INDEX`;
  - `INSERT`, `UPDATE` and `DELETE` (and `REPLACE INTO` on SQLite).
- Only on `ext_<id>_*` names. On PostgreSQL, the names of `UNIQUE` or primary key constraints and the sequences carry the prefix too.
- **No** views, triggers, functions, types, schemas, `TEMP`/`UNLOGGED`, `CREATE TABLE AS`, bare `SELECT`, `E'…'`/`U&"…"` literals or parameters.
- **No `REFERENCES` to Ocicat's tables.** Foreign keys only between the module's tables.
- The validator looks at the shape of each statement; it is not a sandbox. On PostgreSQL, for example, a column can have as its type the row of an Ocicat table (`CREATE TABLE ext_<id>_a (t tasks)`), and that ties the module's table to Ocicat's. Do not do it: use the usual types.
- On SQLite, a migration cannot create a table and also drop a parent that has cascading children: inside the transaction `PRAGMA foreign_keys=OFF` does nothing, and rows would be lost. Such a migration is rejected whole. **Dropping that parent in a later migration does delete the child rows.**
- An absent `migrations` is an empty list. If the database already has migrations of that module, they are taken as data from a newer version and the activation stays `failed`.
- Before migrating, on SQLite, Ocicat makes a copy of the database. On PostgreSQL there is no copy: it warns in the log.

## HTTP

- The module's routes go first through Ocicat's origin check and through the session or the token. Who is calling is in `c.env.actor` (a copy; `null` is nobody) and their IP in `c.env.clientIp` (according to `OCICAT_TRUST_PROXY`). The module **never** receives the session cookie (under either of its two names, `__Host-ocicat_session` or `ocicat_session`) or a `Bearer`. It never receives Ocicat's Google/GitHub sign-in state cookie either (`__Host-ocicat_oauth` or `ocicat_oauth`). The module's own cookies do reach it, with one exception: Ocicat drops any pair of the `Cookie` header whose text, name or value, contains `ocicat_session` or `ocicat_oauth`, so do not use those strings in a cookie of the module. When you read a cookie of the module, compare its name exactly, trimming only spaces and tabs around it: never `trim()` or `\s`, which also strip U+00A0, `\v` or `\f`. A browser sees no prefix in a name that starts with one of those, so a sibling subdomain can plant it, and a loose reader takes it for your `__Host-` cookie. On https, give a cookie of the module the `__Host-` prefix (Secure, `Path=/`, no `Domain`; decide it from `host.publicUrl`, never from the request) so that a sibling subdomain cannot plant it; with `Path=/` the browser sends it with every request to Ocicat, which neither reads nor logs it (nor strips it, unless it contains one of the two strings above), so it also reaches the routes of any other module installed.
- A token only gets into the routes in `bearerRules`, such as `["GET", "/items/:"]`.
- `publicPosts` are exact `POST` routes another site can call (a SAML ACS, a `form_post`). They arrive **always as anonymous**: no actor, cookie or `Authorization`. The `state` or the `RelayState` are kept on the server; tying them to the browser takes a `GET` step before `signIn`.
- A body over **10 MB** is cut off (413). The CSP of the module's responses and its per-IP limit are the module's business.
- `c.req.url` carries the `Host` the caller wrote. Return URLs are built with `host.publicUrl`.
- A nested app with `fetch` needs its own `onError`: otherwise a rejection by `signIn` comes out as a plain-text 500.

### Signing in

- `host.auth.signIn(c, userId, { next })` creates the session, sets the cookie, closes the browser's previous session and redirects to `next` (a path of the application; otherwise, `/`).
- `host.auth.sessionCookie` is the name of the cookie `signIn` sets on this installation: `__Host-ocicat_session` if `host.publicUrl` is https, `ocicat_session` with `http://localhost`. Use it to read the new session in the `Set-Cookie` of `signIn`'s response; do not write the name by hand.
- It only works **inside the async context of the handler that received the request**, with its `await`s. Another context, work taken out of it, a rebuilt or cloned request, or one that arrived with a token: `forbidden`.
- Core's `createSession` and `signInPerson` do not go through these guards: signing in always goes through `host.auth.signIn`.
- Its rejections carry Ocicat's text, for the module: do not forward them as they are to a person.
- **Do not carry work from one call to another.** Neither `c`, nor a callback that calls `signIn`, nor `signIn`'s response must pass from one request to another (a queue, an emitter, a cache). Ocicat cannot prevent it: if the module does it, the response to a call with a token, or to another person, can end up opening a session.

### Sign-in buttons

- The buttons appear on the sign-in screen of the whole installation, and in `/instance` and `/.well-known/ocicat.json`, as links to `/api/v1/ext/<id>/<path>`. Their route opens a session with `host.auth.signIn`.
- Those of `loginMethods` and those of `host.auth.setLoginMethods` pass the same check: **50 at most**; `id` of `^[a-z0-9-]{1,64}$`, not repeated; `label.es` and `label.en` of **one line of 1 to 60 characters**, without control or format characters (the zero-width and bidi ones; others that look blank, such as a filler or a stack of combining marks, do pass: the label is the module's business); `path` a plain path of the module's routes (no `//`, `..`, `?` or scheme). Only `id`, `label` and the link are published.
- `loginMethods` that do not pass make the activation fail.
- `host.auth.setLoginMethods(methods)` replaces the buttons of this activation and answers `{ applied }`:
  - A list that does not pass is rejected **whole** (the promise rejects) and the buttons stay as they were.
  - From `start` it already works (`applied: true`). From `setup`, or once this activation is unplugged (deactivated or replaced), it changes nothing (`applied: false`): it never overwrites the buttons of the module that replaced it.
  - Ocicat keeps a copy: changing the list you passed afterwards changes nothing.
  - No transaction or live event: the app asks for `/instance` on load, and `ocicat.json` clients see it in 60 s at most (`Cache-Control: max-age=60`; its `ETag` changes).
  - `host.brand.set` does not touch the buttons, nor `setLoginMethods` the branding.
- On activation, the module starts with its `loginMethods`; in a replacement, with the new one's; deactivated, there are none. Live buttons are not stored: if the module computes them from its data, it sets them again from `start`.

## MCP

- Each tool is called `<id>_<name>` and appears and disappears live in every session (`tools/list_changed`).
- An expected refusal is **returned** with `isError`. What is thrown, a `OcicatError` included, arrives as a generic error.
- `beforeTool` runs before every call **over MCP** (Ocicat's and the module's), after the call limit. It does not run through the REST API. To close that path, the module's policy decides with `actor.via`. Without an active module it does not exist.
- If `beforeTool` waits, the token is checked again before running: revoked or expired in the meantime, nothing runs.
- `host.mcp.run` runs afterwards what `beforeTool` stopped, with the same input and the same actor, and revalidates token, scope, permissions and arguments. Never call it inside `runTx`.

## Errors in two languages

Ocicat answers every error in the language of whoever reads it: Spanish or English, English when nothing says which.

- **Give both.** `new host.shared.OcicatError(code, { es, en })`. `message` is the English side and `text` holds both. A plain string, `new host.shared.OcicatError(code, "…")`, still works: it is served unchanged in both languages.
- **HTTP.** The error body keeps its shape, `{ error: { code, message, details } }`, with `message` in the language of the request's `Accept-Language` (RFC 9110 weights; English without the header, with `*` or with another language). The answer carries `Content-Language` and `Vary: Accept-Language`. The web app always sends the language on screen. A route of the module that words its own answer reads the language with `host.shared.preferredLocale(c.req.header("accept-language"))`.
- **Through Ocicat's own routes.** What the module's policy or listener throws crosses back as a fresh error (`host.shared.readableError`) that keeps the code, both languages and the details that can be copied.
- **MCP.** A tool answers in `call.locale`, the language of the token's owner. A refusal is still returned with `isError`, not thrown.
- **Codes are the interface.** Compare `code` and `details` (for example `details.reason`), never `message`: its text depends on who asks.

## Branding

- `brand` is read on activation, and again on every `host.brand.set` (see below). An invalid value is ignored with a warning.
- The branding can change on the fly: `host.brand.set(parts)` replaces this activation's branding with `parts` and answers `{ applied, ignored }`.
  - What is missing from `parts` goes back to being Ocicat's. An invalid value (also a `css`, `mail` or `mailFooter` that is not a function) is ignored with a warning, appears in `ignored` and that part stays as it was.
  - Everything changes in **one** transaction: what emails see, what `/instance` says, the MCP's name for new sessions and the CSS, which is asked for again at that moment (without waiting for the minute). After the commit, each workspace gets a `theme` event with the usual theme version (it does not raise it): open tabs ask for `/instance` again.
  - From `setup` it changes nothing (`applied: false`): the branding of `setup` is the one it returns. From `start` it already works. Once this activation is unplugged (deactivated or replaced), it changes nothing either: it never overwrites the branding of the module that replaced it.
  - Inside a transaction it is rejected at once; with something that is not an object, too. If it is not applied (`applied: false`), `ignored` comes empty: nothing was taken.
  - Do not call it in a loop or on a timer: each call is a transaction in the write queue and a `theme` to every workspace, and every open tab asks for `/instance` again. Call it when the stored branding changes (after saving) and in `start`.
  - During shutdown the branding stays in force and `set` is applied while the activation is plugged in (until step 7 of "Shutdown", before the database closes); afterwards it answers `applied: false`. Tabs will not see it: realtime is already stopped.
- `appName` (or `"instance"`, the installation's name) reaches the interface texts, the emails, the errors a person reads and the MCP. With `"instance"`, a name change made by another route (restoring a backup, SQL by hand) is seen on the next activation or the next `host.brand.set`. An `appName` with a line break or with control, format or bidirectional characters is rejected whole. The format ones (`\p{Cf}`) include ZWNJ (U+200C) and ZWJ (U+200D): a name in Persian or in an Indic script that needs them is not accepted. If the name has no Latin letters, exports come out without a prefix.
- `showPoweredBy: false` removes "Powered by Ocicat" from the entry screens and "Sent with Ocicat" from the email footer, unless `mailFooter` gives its own line. `appName` on its own removes neither of the two.
- `mailFooter(locale)` is a text of 4,000 characters at most (`core.MAIL_FOOTER_MAX`); `null` is no footer. If it throws, exceeds the limit or does not return text, Ocicat's line stays (none with `showPoweredBy: false`).
- `/theme.css` is **public**: it has to be fast and free of secrets. Ocicat asks for `css()` at most once a minute per activation and serves that answer in the meantime (a failure too). After 2 s, or if it fails, only the theme is served; a change inside `css()` takes up to a minute to be seen (with `host.brand.set`, the CSS is asked for again at once).
- `mail` has 2 s. If it throws, takes too long or does not return an email, Ocicat's email goes out. Its `vars` carry single-use links: do not log them.
- An open tab sees the new name when it asks for `/instance` again, and the CSS on reload. An open MCP session keeps its name: the new one applies to new sessions.
- When a module is replaced, the emails, `/theme.css` and the MCP's name go from the previous one's branding to the new one's without a moment with Ocicat's. An email that goes out after the shutdown drain carries Ocicat's template.

## Shutdown

Throughout the shutdown the extension stays **active**: its policy, its listeners, its branding and `mcp.run` work until the end. The order is:

1. From the first step, everything new gets **503** (REST, MCP and realtime, `/api/v1/health` too), webhooks start no new passes and no module is activated (a key that would activate it, or an upload, gets 503 as well).
2. Jobs, realtime and the MCP are stopped.
3. What was in progress finishes. At **5 s** the module's remaining calls are abandoned: a streaming response is cut, and `host.mcp.run` answers "Ocicat is shutting down" (with `isError`).
4. At **6 s** the remaining connections are cut: a slow client may lose the response.
5. The server is closed and `stop` is called, which must **not** wait for any request.
6. The `host.mcp.run` calls in progress and the `afterCommit` work are waited for. An `afterCommit` listener must never call `deactivate`.
7. The module is unplugged, `dispose` is called and the database is closed.

`stop` and `dispose` have **5 s** each, also when deactivating outside a shutdown: past that time Ocicat goes on without waiting for them, with a warning in the log (what they do afterwards runs without the database guaranteed). The whole shutdown has **10 s**: if it finishes earlier, the process exits with 0; otherwise, it exits with code **1** without closing the database in order. These reach the 10 s, for example:

- `stop` and `dispose` both hanging (5 + 5 s);
- the drain using up its 5 s (a request or a module's `host.mcp.run` that does not finish) plus a hanging `stop`;
- an `afterCommit` listener or a `host.mcp.run` that do not finish;
- a module installation in progress during the shutdown: the upload is a request in progress and its activation (up to 15 s of `setup` and `start`, plus the migrations) may not fit.

A `stop` or a `dispose` hanging alone, with everything else on time, finishes earlier and exits with 0.

## The web interface

The server serves the chunk only to open sessions, at `/ext/<id>/<hash>/<entry>`, and `/instance` says where it is. The web app asks for it only if `/instance.extension.web` is not `null`. It exports:

```ts
export default async function register(host: WebHost): Promise<WebParts>;
```

The types are in `apps/web/src/extensions/registry.ts`.

### `WebHost`

- `lib.React`, `lib.jsxRuntime`, `lib.router` and `lib.query`. The chunk is built with `react`, `react/jsx-runtime`, `react-router` and `@tanstack/react-query` as **externals**, and takes them from here. A bare import does not work in a file loaded by URL (see "The externals").
- Only the parts of React Router and TanStack Query that Ocicat already uses arrive (`HostRouter` and `HostQuery`): the whole library would grow everyone's initial JavaScript. The complete list:
  - `lib.router`: `createSearchParams`, `generatePath`, `Link`, `matchPath`, `Navigate`, `NavLink`, `Outlet`, `Route`, `Routes`, `useLocation`, `useMatch`, `useNavigate`, `useOutletContext`, `useParams` and `useSearchParams`.
  - `lib.query`: `keepPreviousData`, `skipToken`, `useInfiniteQuery`, `useIsFetching`, `useMutation`, `useQueries`, `useQuery` and `useQueryClient`.
  - **Everything else arrives `undefined`** (for example `useSuspenseQuery` or `useFetcher`), and fails when used. If a module needs another piece, it will be requested in a new `apiVersion`.
- `ui`: Ocicat's components.
- `api.get(path)` and `api.send(method, path, body)`: Ocicat's client, relative to `/api/v1` (the module's routes are `/ext/<id>/…`).
- `lib.reactDom`: `createPortal` and `flushSync` from Ocicat's copy of React DOM. Like the other externals, an import of `react-dom` in the chunk leads here (React DOM is already in the initial JavaScript: it costs nothing). A portal rendered with it stays in Ocicat's React tree: contexts reach what it renders.
- `t(key, vars)`: the module's words, in the active language; if missing, in the other one; otherwise, the key. `{app}` is the application's name. `element`s are fixed nodes and do not re-render by themselves when the language changes: inside a component use `useT()`, which returns the same `t` and re-renders it.
- `useInstance`.
- `views`: pieces of a project's page, for the module's views (`layouts`). **Only inside them:** in any other piece (a route, a tab, a task section) they throw “Only inside a project view of the extension” and only that piece goes down.
  - `FilterBar`: Ocicat's filter bar for the project. The filter lives in the address (`?f=`, `q`), as in the list and the board: changing it in the bar changes the address and the view receives it. It takes `counts` (`{ total, scopeTotal }`, the ones the module got), `countsFailed`, `onRetryCounts` and `ignoredConditions` (the `cf:` conditions the module's search left out because their field no longer exists; the bar marks them).
  - `useProjectView()`: `{ workspace, project, filter, rights, isGuest, archived, refreshRights, lookups }`.
    - `filter` is the one the address describes, read with the list's defaults; a guest's carries no milestone conditions.
    - `rights` is what the server says about that person in the project; the archive state is separate (`archived`): editing only with `rights.write && !archived`. `refreshRights()` asks for the project details again (after a 403, for example).
    - `lookups` is `null` until they load, and then `{ statuses, people, labels, cycles, milestones, fields, epics }` (`cycles` empty if the project does not use cycles; `milestones` empty for a guest; `epics` with `id`, `ref` and `title`).
  - `useOpenTask()`: `(ref, from?) => void` opens the task in Ocicat's side panel (`?peek=`). On closing it, focus returns to `from` or, without it, to whatever had focus when it opened.
  - `useTaskChanges(onChange)`: after Ocicat's live refresh (after its 150 ms wait, and if someone is moving tasks of the project, after they drop them), calls `onChange(ids)` with the ids of the project's tasks that changed, or `onChange("project")` when many may have changed: a project event (more than 20 tasks at once, statuses, fields, cycles, archiving…), a change of the workspace's labels, milestones or members, or a realtime reconnection. On the first connection, only if the view started following the project before its `watch` went out (what it loaded earlier may have missed a change); a view that started later receives nothing. Never for comments or for tasks of other projects. The notice carries no content: the module asks for its own again.
  - What holds these pieces up (the bar, the panel and its filter) is downloaded the first time a view of the module is opened, not with the chunk or the loader: a page without the module's views does not pay for it.

### The externals

The browser imports the chunk by its URL before calling `register`, so `import { useState } from "react"` cannot reach Ocicat's copy by itself. In the chunk's build (an esbuild or Vite alias with one entry per external, `react` and `react/jsx-runtime` separately, or an esbuild plugin with `onResolve`), each external points at a file of the module's own whose exports are filled in `register`. A sketch:

```ts
// web/host-react.ts: where "react" leads
// WebHost: the types of apps/web/src/extensions/registry.ts
import type { WebHost } from "./ocicat-types";
export let useState: WebHost["lib"]["React"]["useState"];
export let useEffect: WebHost["lib"]["React"]["useEffect"];
// …one for each piece the module uses
export function bindReact(lib: WebHost["lib"]) {
	({ useState, useEffect } = lib.React);
}

// web/host-jsx.ts: where "react/jsx-runtime" leads
type Runtime = WebHost["lib"]["jsxRuntime"];
export let jsx: Runtime["jsx"];
export let jsxs: Runtime["jsxs"];
export let Fragment: Runtime["Fragment"];
export function bindJsx(lib: WebHost["lib"]) {
	({ jsx, jsxs, Fragment } = lib.jsxRuntime);
}

// web/main.tsx
export default async function register(host: WebHost) {
	bindReact(host.lib);
	bindJsx(host.lib);
	// the same with lib.router and lib.query
	return { routes: [] };
}
```

`let` exports are live bindings: whoever imported them sees the value `register` set. That is why nothing in the chunk can use them **while loading** (a `createContext()` at the root of the file, for example): that goes inside `register` or inside a component.

### The chunk is not a sandbox

The chunk runs on **the same origin** as Ocicat and with **the person's session**: it can call the whole API as them, read the page and store things in their browser. As on the server, nothing is hidden. It is only served to open sessions, but whatever the module renders with other people's data (a third party's HTML, for example) it has to sanitize itself.

### `WebParts`

| Piece                           | Where it appears                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes`                        | Pages at `/w/:ws/ext/<id>/<path>`, inside the frame.                                                                                                                                              |
| `adminTabs`                     | Administration tabs, at `/admin/ext/<id>/<path>` (installation administrators only).                                                                                                              |
| `settingsTabs`                  | Workspace settings tabs, at `/w/:ws/settings/ext/<id>/<path>`. Anyone who can open the settings sees them, guests included: the module's page decides what it shows and what it lets each one do. |
| `projectTabs`                   | Project tabs, at `/w/:ws/p/:key/ext/<id>/<path>`.                                                                                                                                                 |
| `layouts`                       | Project views `ext:<id>.<name>`, at `/w/:ws/p/:key/view/ext:<id>.<name>`. Their component receives `projectKey`.                                                                                  |
| `taskSections`                  | Task sections, right after "Development". They receive `taskId` and `projectId`.                                                                                                                  |
| `messages`                      | `{ es, en }`, only with `ext.<id>.…` keys: two objects, or two functions that bring each language (see "The words, one language at a time").                                                      |
| `invalidate(qc, { name, ids })` | Called on every live `ext` event of the module.                                                                                                                                                   |

- `path`s are simple segments (`audit`, `rules/new`). In `routes`, `:param` and a trailing `*` work too. View `name`s match `^[a-z][a-z0-9-]{1,30}$`.
- Labels are functions (`label: () => string`), so that they follow the language.
- Whatever does not have the requested shape, or repeats another path or name, is discarded with a console warning. A word outside `ext.<id>.` too: Ocicat's keys cannot be overwritten.
- A view saved with `ext:<id>.<name>` is saved as it is. If the module is not there, or does not bring that view, it opens as a list and the view does not appear among the project's.
- If the chunk does not load, or `register` throws, takes more than 10 s or does not return an object, the application stays whole and without slots, with a console warning. If a piece throws while rendering, only that piece goes down.
- An open tab does not load another module. If `/instance` (on realtime reconnection, on returning to the window or after a `theme` event) names another extension, a fixed notice appears with **Reload**.

### The words, one language at a time

With `messages: { es: () => import("./words/es").then((m) => m.default), en: … }` each language is a file of its own in the chunk and the entry carries none:

- Ocicat asks **only for the active language's**, before rendering the module's pieces (its tabs never show a key). Each language has its own 10 s limit, like the chunk. The other one is not requested while nobody changes the language.
- If it fails or does not answer in time, it tries the other language once, warns in the console and the module loads anyway (its texts appear in that language or as the key).
- **The worst case is 30 s:** the chunk, the active language and the other one, each using up its 10 s. Meanwhile the module's tabs do not appear and an open page or view of it shows Ocicat's loading screen; the rest of Ocicat works.
- When the language changes, Ocicat asks for the new one only once and waits for it together with its own dictionary: there is no moment with keys or with the previous language. Also if the module finishes loading in the meantime (the profile's language arrives at the same time as the chunk): Ocicat and the module both end up in the new language. If it fails, Ocicat changes anyway (with a warning) and the module's words stay in the language they had. A language that failed is requested again the next time it is shown.
- While the new language is arriving (up to 10 s if the module's words are slow), the language selector already shows the chosen one and says “Changing the language…”; all the texts change together when it arrives.
- Each function must return an object `{ "ext.<id>.…": "text" }`: it is filtered like the form with objects (what is outside `ext.<id>.`, or without text, is discarded with a warning).

### Live events

From the server, `announceExt` publishes `{ type: "ext", ext, name, workspaceId, projectId?, ids }`, with 200 ids at most and **only ids**. With `projectId` it is received by whoever reads that project; without it, by whoever reads the workspace. The web app calls `invalidate` and the module asks its API again, which checks the permissions. Live events that arrive together (within 150 ms, or while the previous refresh is still in flight) are applied in a single refresh: what `invalidate` marks with `qc.invalidateQueries(filters)` becomes stale at once and is requested again once, at the end, together with Ocicat's own. A call with its own options or with a `refetchType` other than active queries is applied as it is.

## Testing with the neutral extension

`apps/server/src/extensions/testing/sampleExtension.ts` brings one piece of each kind and options to make it fail in `setup`, `start`, `stop` or `dispose`.

- **Server:** `makeTestApp(…, { extension: sampleExtension() })` activates it (and throws if it does not end up active). `app.extensions` lets you activate and deactivate it on the fly.
- **Core tests:** a listener in `ctx.hooks` and `afterCommitIdle(ctx)` to wait for what runs after the commit.
- **Web:** `setChunkImporterForTests` (in `apps/web/src/extensions/loader.ts`) injects a fake chunk. `apps/web/src/extensions/extensions.test.tsx` has examples of each slot; `hostViews.test.tsx`, of `views` and `lib.reactDom` in a project view; `words.test.tsx`, of the words per language.
- Also run `pnpm --filter @ocicat/core test:pg` if the module has data: migrations and listeners must work in both dialects.

## A signed module end to end

`e2e/fixtures/sample-module/` is a small complete module: a server (`server.ts`) with one migration per dialect and the drizzle core of `host.dialect`, a route, an MCP tool and an Administration tab (`web/main.tsx`, with the externals resolved by an esbuild plugin, as in "The externals"). `e2e/license.mjs` builds it into two ESMs without bare imports and signs it, with keys it creates in memory for each run of `pnpm e2e`; `e2e/license.spec.ts` uploads it in a real browser, with Ocicat's CSP, uses it, replaces it, removes it and finds it active after a restart, on SQLite and on PostgreSQL.
