import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { FileStore } from "@cactusdeck/pulso-core";

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SHARD = /^[0-9a-f]{2}$/;

const isMissing = (e: unknown) =>
	typeof e === "object" &&
	e !== null &&
	(e as { code?: unknown }).code === "ENOENT";

/**
 * Stores files as `<dir>/<first two chars of the key>/<key>`. Keys must be
 * lowercase UUIDs, and the resolved path (symlinks included) must stay inside
 * `dir`, so no key can name anything else on the disk.
 */
export function createDiskFileStore(dir: string): FileStore {
	const root = resolve(dir);

	/** Checked path of a key; creates the shard directory when `create`. */
	async function locate(key: string, create: boolean): Promise<string | null> {
		if (!KEY.test(key)) throw new Error("Invalid file key");
		const shard = join(root, key.slice(0, 2));
		const file = join(shard, key);
		if (!file.startsWith(root + sep)) throw new Error("Invalid file key");
		if (create) await mkdir(shard, { recursive: true });
		let real: string;
		try {
			real = await realpath(shard);
		} catch (e) {
			if (isMissing(e)) return null;
			throw e;
		}
		const realRoot = await realpath(root);
		if (real !== join(realRoot, key.slice(0, 2)))
			throw new Error("File key escapes the files directory");
		return file;
	}

	return {
		async put(key, data) {
			const file = await locate(key, true);
			if (file === null) throw new Error("Could not create the file directory");
			// Write beside the target and rename, so a reader never sees half a file.
			const temp = `${file}.${randomUUID()}.tmp`;
			try {
				await writeFile(temp, data);
				await rename(temp, file);
			} catch (e) {
				await rm(temp, { force: true }).catch(() => {});
				throw e;
			}
		},
		async get(key) {
			const file = await locate(key, false);
			if (file === null) return null;
			try {
				return new Uint8Array(await readFile(file));
			} catch (e) {
				if (isMissing(e)) return null;
				throw e;
			}
		},
		async delete(key) {
			const file = await locate(key, false);
			if (file !== null) await rm(file, { force: true });
		},
		/**
		 * Walks `<dir>/<shard>/<key>`: only real files named like a key, inside real
		 * shard directories (symlinks and `*.tmp` leftovers are not listed).
		 */
		async *list(prefix) {
			let shards: Dirent[];
			try {
				shards = await readdir(root, { withFileTypes: true });
			} catch (e) {
				if (isMissing(e)) return;
				throw e;
			}
			for (const shard of shards) {
				if (!shard.isDirectory() || !SHARD.test(shard.name)) continue;
				// A shard that cannot hold keys with this prefix is not opened.
				if (
					prefix.length >= 2
						? !prefix.startsWith(shard.name)
						: !shard.name.startsWith(prefix)
				)
					continue;
				const base = join(root, shard.name);
				const entries = await readdir(base, { withFileTypes: true }).catch(
					(e: unknown) => {
						if (isMissing(e)) return [];
						throw e;
					},
				);
				for (const entry of entries) {
					if (!entry.isFile() || !KEY.test(entry.name)) continue;
					if (
						!entry.name.startsWith(prefix) ||
						!entry.name.startsWith(shard.name)
					)
						continue;
					const info = await stat(join(base, entry.name)).catch(
						(e: unknown) => {
							if (isMissing(e)) return null;
							throw e;
						},
					);
					if (info)
						yield { key: entry.name, modifiedAt: Math.floor(info.mtimeMs) };
				}
			}
		},
	};
}
