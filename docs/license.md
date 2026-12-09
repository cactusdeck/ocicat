[Español](es/license.md)

# License and module

In **Administration → License** (installation administrators only) you store a license key and upload a signed module. Ocicat calls no server for any of this: it checks the signatures here, with the public keys each build carries. A build without trusted keys rejects every key and every module with "This build does not accept licenses yet", and no environment variable adds keys.

This guide is for whoever administers the installation and for whoever writes the module. What the module can do inside Ocicat is in [extensions.md](extensions.md).

## The key

- Paste it whole, exactly as it arrived. Ocicat checks its signature and shows the buyer, the edition, until when it has updates and the **last 6 characters**. The whole key is never shown again: it does not appear on screen, in API responses, in the log (not even when saving it fails: the error only says it could not be saved), in administration events or in exports.
- It is stored **encrypted** with the installation's key (`secret.key`, like the mail password) in the installation settings, inside the database: it goes with the database in backups (`ocicat backup` on SQLite; `pg_dump` on PostgreSQL), and neither the database nor its backup holds it in the clear. A key stored in the clear by an earlier version is encrypted by itself at startup.
- Reading it takes **the same `secret.key`**: keep it with your backups (`ocicat backup` and `ocicat backup --files-only` include it). If you restore the database without its own, Ocicat starts without a key (it says so in the log and the module stays inactive): paste it again in Administration → License.
- When the updates end, **what is installed keeps working**. What changes is which modules are accepted: one published after that date is not activated.
- Removing the key turns the module off and keeps its file and its data: it is activated again when a valid key is put back.

## The module

A `.ocicatmod` file of **10 MB** at most. Before changing anything, Ocicat checks, in this order:

1. the file's signature;
2. that it holds exactly the signed files, not one more or one less;
3. that it is for this version of Ocicat (major.minor) and for its extension contract;
4. that there is a valid license key;
5. that the module was released within the key's update period.

Then it imports it from those bytes in memory and activates it **at once**, without restarting or reinstalling. A rejected file does not touch the active module, and the screen says why it was not accepted.

- It is stored in `<data folder>/extensions/module.ocicatmod` (with S3 too: the module goes to the data disk, like `secret.key`) and is included in `ocicat backup`, in `ocicat backup --files-only` and in `ocicat restore`.
- Without a key, or outside the update period, the module is stored **inactive** only if there is no other active one; the key activates it later. With one active, it is rejected and the active one stays.
- **Removing the module** turns it off and deletes its file. Its tables and its data stay: if it comes back, it finds them.
- When you upgrade Ocicat to another minor version, the installed module stays inactive (with its data) until you upload the one for that version.
- `OCICAT_EXTENSION_DISABLED=1` starts Ocicat without loading the module, to get out of one that does not let you work ([configuration](install/configuration.md#module-and-license)).
- The module runs **inside** the Ocicat process, with access to everything: the signature says where it comes from, it does not fence it in.

### Replacing the module

Uploading another version while a module is active swaps it **without a gap**: the new one is prepared while the previous one keeps working and, if it does not get activated, the previous one stays as it was (with its file). The steps are in [extensions.md → Replacing a module](extensions.md#replacing-a-module).

- The new one's migrations are applied **while the previous one is still serving**: for a few seconds, the old code works on the new schema. That is why a module's migrations must be **additive** (tables, columns that accept nulls or have a default, indexes); dropping or renaming goes in a later version.
- If the new one got to migrate and then failed, the previous one stays active until Ocicat restarts. At startup, the database has migrations the previous one does not know and it stays **inactive** ("data from a newer version"): upload a version that works. Migrations are not undone.

### Memory

Each **different** version that is loaded stays in the process memory until Ocicat restarts: Node does not unload a module once imported. Activating the same file again adds nothing.

- With a small module it is little. The sample one used in the tests (about 9 KB) raises resident memory by some 6 MB when installed and by less than 0.5 MB more for each of three replacements (measured in the Ocicat image, on SQLite and on PostgreSQL).
- A large module weighs more: several tens of MB per version with a module of several MB.
- If many versions are uploaded in a row without restarting, **restart Ocicat** to give that memory back.

## For module authors

- The server file is **a single ESM** whose default export is the extension. **No bare imports** (`import "hono"` does not load): everything shared arrives through `host` (`host.lib`, `host.core`, `host.shared`), and `node:*` can be imported. Bundle everything into it.
- The extension's `id`, `version` and `apiVersion` must be those of the signed manifest.
- Keep the state **inside `setup`**: if the same file is activated again without a restart, `setup` is called again on the same module and whatever lives outside `setup` is still there.
- The web chunk is served from the signed files under the folder of `manifest.web`; the server file is never served.
- `e2e/fixtures/sample-module/` is a small complete example (server, one migration per dialect, route, MCP tool and Administration tab).

## Startup and health check

Ocicat activates the stored module **before** it starts listening, so that no request sees the permissions without it. Meanwhile, `/api/v1/health` does not answer.

- The module's `setup` and `start` have **15 s** each. If they fail or run over, Ocicat starts without the module and the license screen says why.
- The module's **migrations** have no limit: they cannot be cut half-way. With a long migration, startup takes as long as it takes.
- The image allows **30 s** at startup before the health check counts (`HEALTHCHECK --start-period=30s`; `start_period` in Compose). A longer startup may mark the container as **unhealthy**, and a strict orchestrator may restart it while it migrates. If a module version brings a long migration, widen that margin for that upgrade.
- A shutdown in the middle of a module upload may exit with code 1: the upload is waited for, and its activation may not fit in the 10 s of the shutdown ([extensions.md → Shutdown](extensions.md#shutdown)).
