import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
	type FileHandle,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	statfs,
	writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import {
	type ByteStream,
	FILE_KEY,
	type FileStore,
} from "@cactusdeck/pulso-core";
import {
	bodyTimeout,
	DEFAULT_APP_NAME,
	EXTENSION_ID,
	emptyBody,
	PulsoError,
	tooLarge,
} from "@cactusdeck/pulso-shared";

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SHARD = /^[0-9a-f]{2}$/;

/** Where an extension's files live: `<dir>/ext/<id>/<UUID>`. */
const EXT_DIR = "ext";

const isMissing = (e: unknown) =>
	typeof e === "object" &&
	e !== null &&
	(e as { code?: unknown }).code === "ENOENT";

/** Free space always left for SQLite and everything else on the volume. */
const DEFAULT_MIN_FREE_BYTES = 512 * 1024 * 1024;

/** A streamed write asks for the free space again after every this many bytes. */
const FREE_SPACE_CHECK_BYTES = 8 * 1024 * 1024;

/** How many first bytes a streamed write reports (enough to tell an image type). */
const HEAD_BYTES = 16;

/** `app` is what the app is called: "Pulso" unless an extension renames it. */
const diskFull = (app: () => string = () => DEFAULT_APP_NAME) =>
	new PulsoError("storage_full", {
		es: `El servidor se está quedando sin espacio en disco y no puede guardar más archivos. Avisa a quien administra ${app()}.`,
		en: `The server is running out of disk space and cannot save more files. Tell whoever runs ${app()}.`,
	});

/**
 * Writes `body` to a new file at `path` while it arrives, one chunk at a time
 * (the next chunk is read only once the previous one is on disk), so memory
 * never holds more than a chunk. Enforces `maxBytes` and `deadlineMs` like
 * `FileStore.putStream` and calls `checkSpace` after every 8 MiB. On any
 * failure the body is cancelled, the file removed, and the error rethrown (a
 * full disk as `storage_full`).
 */
export async function writeBodyToFile(
	path: string,
	body: ByteStream,
	opts: {
		maxBytes: number;
		deadlineMs: number;
		checkSpace?: () => Promise<void>;
		/** What the app is called, for the full-disk error. */
		appName?: () => string;
	},
): Promise<{ size: number; head: Uint8Array }> {
	const reader = body.getReader();
	const head = new Uint8Array(HEAD_BYTES);
	let headLength = 0;
	let size = 0;
	let nextCheck = FREE_SPACE_CHECK_BYTES;
	let handle: FileHandle | undefined;
	// The deadline cancels the body, which ends a pending read. (Racing each
	// read against one long-lived promise would keep every chunk reachable
	// until the deadline: memory would grow with the file.)
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		reader.cancel().catch(() => {});
	}, opts.deadlineMs);
	try {
		handle = await open(path, "wx");
		for (;;) {
			let next: Awaited<ReturnType<typeof reader.read>>;
			try {
				next = await reader.read();
			} catch (e) {
				throw timedOut ? bodyTimeout() : e;
			}
			if (timedOut) throw bodyTimeout();
			if (next.done) break;
			const chunk = next.value;
			if (!chunk || chunk.byteLength === 0) continue;
			size += chunk.byteLength;
			if (size > opts.maxBytes) throw tooLarge(opts.maxBytes);
			if (headLength < HEAD_BYTES) {
				const part = chunk.subarray(0, HEAD_BYTES - headLength);
				head.set(part, headLength);
				headLength += part.byteLength;
			}
			for (let at = 0; at < chunk.byteLength; ) {
				const { bytesWritten } = await handle.write(
					chunk,
					at,
					chunk.byteLength - at,
				);
				at += bytesWritten;
			}
			if (opts.checkSpace && size >= nextCheck) {
				await opts.checkSpace();
				while (nextCheck <= size) nextCheck += FREE_SPACE_CHECK_BYTES;
			}
		}
		if (size === 0) throw emptyBody();
		await handle.close();
		handle = undefined;
		return { size, head: head.slice(0, headLength) };
	} catch (e) {
		// Stop pulling from the client; do not wait for a stalled stream to answer.
		reader.cancel().catch(() => {});
		await handle?.close().catch(() => {});
		await rm(path, { force: true }).catch(() => {});
		throw (e as { code?: unknown })?.code === "ENOSPC"
			? diskFull(opts.appName)
			: e;
	} finally {
		clearTimeout(timer);
	}
}

/** Bytes a download reads from disk at a time. */
const READ_CHUNK_BYTES = 64 * 1024;

/**
 * The bytes of `file` as a web stream that opens the file on the first read
 * and closes it at the end, on an error or when cancelled. A stream nobody
 * reads (Hono answers HEAD by running GET and dropping the body; a response
 * thrown away after an error) never holds a descriptor. The file must still
 * have the `size` already promised: one replaced or deleted in between ends
 * the stream with an error instead of other bytes.
 */
function fileBody(file: string, size: number): ReadableStream<Uint8Array> {
	let handle: FileHandle | undefined;
	let closed = false;
	let at = 0;
	const close = async () => {
		closed = true;
		const open = handle;
		handle = undefined;
		await open?.close().catch(() => {});
	};
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					if (handle === undefined) {
						const opened = await open(file, "r");
						if (closed) return void (await opened.close().catch(() => {}));
						handle = opened;
						const now = await opened.stat();
						if (!now.isFile() || now.size !== size)
							throw new Error("The file changed before it was read");
					}
					if (at < size) {
						const chunk = new Uint8Array(Math.min(READ_CHUNK_BYTES, size - at));
						const { bytesRead } = await handle.read(
							chunk,
							0,
							chunk.byteLength,
							at,
						);
						if (bytesRead === 0) throw new Error("The file ended early");
						at += bytesRead;
						controller.enqueue(chunk.subarray(0, bytesRead));
					}
					if (at >= size) {
						await close();
						controller.close();
					}
				} catch (e) {
					await close();
					controller.error(e);
				}
			},
			cancel: close,
		},
		// Nothing is read (or opened) before someone asks for it.
		{ highWaterMark: 0 },
	);
}

export type DiskFileStoreOptions = {
	/** A `put` that would leave less than this free is refused (`storage_full`). */
	minFreeBytes?: number;
	/** Free bytes on the volume of `dir`; injectable for tests. */
	freeBytes?: () => Promise<number>;
	/** Where the one-time "cannot read free space" warning goes (default `console.warn`). */
	warn?: (message: string) => void;
	/** What the app is called, for the full-disk error ("Pulso" by default). */
	appName?: () => string;
};

/**
 * Stores files as `<dir>/<first two chars of the key>/<key>`, and an
 * extension's `ext/<id>/<UUID>` as `<dir>/ext/<id>/<UUID>`. Keys must match
 * `FILE_KEY`, and the resolved path (symlinks included) must stay inside
 * `dir`, so no key can name anything else on the disk.
 */
export function createDiskFileStore(
	dir: string,
	opts: DiskFileStoreOptions = {},
): FileStore {
	const root = resolve(dir);
	const minFree = opts.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
	const { appName } = opts;
	const warn = opts.warn ?? ((m: string) => console.warn(m));
	const readFree =
		opts.freeBytes ??
		(async () => {
			// The data directory may not exist yet: ask the nearest existing parent.
			let at = root;
			for (;;) {
				try {
					const s = await statfs(at);
					return s.bavail * s.bsize;
				} catch (e) {
					if (!isMissing(e) || at === dirname(at)) throw e;
					at = dirname(at);
				}
			}
		});

	// Free space that cannot be read (FUSE, odd mounts) must not stop uploads:
	// the guard fails open and says so once.
	let warned = false;
	async function freeBytes(): Promise<number> {
		try {
			return await readFree();
		} catch (e) {
			if (!warned) {
				warned = true;
				const code = (e as { code?: unknown })?.code;
				warn(
					`[pulso] cannot read the free disk space (${typeof code === "string" ? code : "unknown error"}); the low-disk guard is off`,
				);
			}
			return Number.POSITIVE_INFINITY;
		}
	}

	/** The directory (relative to `dir`) and file name a valid key goes to. */
	function placeOf(key: string): { parts: string[]; name: string } {
		if (!FILE_KEY.test(key)) throw new Error("Invalid file key");
		const segments = key.split("/");
		const name = segments.pop() ?? "";
		return { parts: segments.length > 0 ? segments : [name.slice(0, 2)], name };
	}

	/** Checked path of a key; creates its directory when `create`. */
	async function locate(key: string, create: boolean): Promise<string | null> {
		const { parts, name } = placeOf(key);
		const folder = join(root, ...parts);
		const file = join(folder, name);
		if (!file.startsWith(root + sep)) throw new Error("Invalid file key");
		if (create) await mkdir(folder, { recursive: true });
		let real: string;
		try {
			real = await realpath(folder);
		} catch (e) {
			if (isMissing(e)) return null;
			throw e;
		}
		const realRoot = await realpath(root);
		if (real !== join(realRoot, ...parts))
			throw new Error("File key escapes the files directory");
		return file;
	}

	/** Real files named like a UUID in `folder` (no symlinks, no `*.tmp`), with their age. */
	async function* filesIn(
		folder: string,
	): AsyncGenerator<{ name: string; modifiedAt: number }> {
		const entries = await readdir(folder, { withFileTypes: true }).catch(
			(e: unknown) => {
				if (isMissing(e)) return [];
				throw e;
			},
		);
		for (const entry of entries) {
			if (!entry.isFile() || !KEY.test(entry.name)) continue;
			const info = await stat(join(folder, entry.name)).catch((e: unknown) => {
				if (isMissing(e)) return null;
				throw e;
			});
			if (info)
				yield { name: entry.name, modifiedAt: Math.floor(info.mtimeMs) };
		}
	}

	/** `storage_full` unless `need` bytes still leave `minFree` on the volume. */
	async function assertRoom(need: number): Promise<void> {
		if ((await freeBytes()) - need < minFree) throw diskFull(appName);
	}

	return {
		async put(key, data) {
			placeOf(key);
			await assertRoom(data.byteLength);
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
		async putStream(key, body, opts) {
			let file: string | null;
			try {
				placeOf(key);
				await assertRoom(0);
				file = await locate(key, true);
				if (file === null)
					throw new Error("Could not create the file directory");
			} catch (e) {
				await body.cancel().catch(() => {});
				throw e;
			}
			// Written beside the target and renamed, so a reader never sees half a file.
			const temp = `${file}.${randomUUID()}.tmp`;
			const got = await writeBodyToFile(temp, body, {
				...opts,
				checkSpace: () => assertRoom(0),
				...(appName ? { appName } : {}),
			});
			try {
				await rename(temp, file);
			} catch (e) {
				await rm(temp, { force: true }).catch(() => {});
				throw e;
			}
			return got;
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
		async stream(key) {
			const file = await locate(key, false);
			if (file === null) return null;
			let info: Awaited<ReturnType<typeof stat>>;
			try {
				info = await stat(file);
			} catch (e) {
				if (isMissing(e)) return null;
				throw e;
			}
			if (!info.isFile()) return null;
			return { body: fileBody(file, info.size), size: info.size };
		},
		async delete(key) {
			const file = await locate(key, false);
			if (file !== null) await rm(file, { force: true });
		},
		/**
		 * Walks `<dir>/<shard>/<key>` and `<dir>/ext/<id>/<UUID>`: only real
		 * files named like a key, inside real directories (symlinks and `*.tmp`
		 * leftovers are not listed).
		 */
		async *list(prefix) {
			let top: Dirent[];
			try {
				top = await readdir(root, { withFileTypes: true });
			} catch (e) {
				if (isMissing(e)) return;
				throw e;
			}
			for (const shard of top) {
				if (!shard.isDirectory() || !SHARD.test(shard.name)) continue;
				// A shard that cannot hold keys with this prefix is not opened.
				if (
					prefix.length >= 2
						? !prefix.startsWith(shard.name)
						: !shard.name.startsWith(prefix)
				)
					continue;
				for await (const f of filesIn(join(root, shard.name)))
					if (f.name.startsWith(prefix) && f.name.startsWith(shard.name))
						yield { key: f.name, modifiedAt: f.modifiedAt };
			}
			// An extension's files, when the prefix can name them.
			const extRoot = `${EXT_DIR}/`;
			if (!extRoot.startsWith(prefix) && !prefix.startsWith(extRoot)) return;
			const extDir = top.find((d) => d.name === EXT_DIR && d.isDirectory());
			if (!extDir) return;
			const ids = await readdir(join(root, EXT_DIR), {
				withFileTypes: true,
			}).catch((e: unknown) => {
				if (isMissing(e)) return [];
				throw e;
			});
			for (const id of ids) {
				if (!id.isDirectory() || !EXTENSION_ID.test(id.name)) continue;
				const base = `${extRoot}${id.name}/`;
				if (!base.startsWith(prefix) && !prefix.startsWith(base)) continue;
				for await (const f of filesIn(join(root, EXT_DIR, id.name))) {
					const key = `${base}${f.name}`;
					if (key.startsWith(prefix)) yield { key, modifiedAt: f.modifiedAt };
				}
			}
		},
	};
}
