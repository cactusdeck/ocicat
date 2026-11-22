import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FILE_KEY, type FileStore } from "@cactusdeck/pulso-core";
import { AwsClient } from "aws4fetch";
import type { S3Config } from "../config";
import { BootError } from "../db";
import { writeBodyToFile } from "./files";

/** A failed S3 call: one line, with a status or network code and never a secret. */
class S3Error extends Error {
	constructor(
		readonly op: string,
		readonly code: string,
	) {
		super(`S3 ${op}: ${code}`);
		this.name = "S3Error";
	}
}

const decodeXml = (s: string) =>
	s
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");

const tag = (xml: string, name: string): string | null => {
	const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
	return m?.[1] === undefined ? null : decodeXml(m[1]);
};

export type S3FileStore = FileStore & {
	/** Put, read back and delete `pulso-check-<uuid>` (a name `list` ignores). */
	probe(): Promise<void>;
};

/** Temporary files older than this are leftovers of a crash. */
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;

/**
 * Boot step for the directory of upload temporaries: creates it and removes
 * the `*.tmp` files a crash left behind (older than 24 h; a newer one may
 * belong to an upload still running in another process).
 */
export async function prepareTempDir(
	dir: string,
	now: number = Date.now(),
): Promise<void> {
	await mkdir(dir, { recursive: true });
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith(".tmp")) continue;
		const path = join(dir, entry.name);
		const info = await stat(path).catch(() => null);
		if (info && now - info.mtimeMs > STALE_TEMP_MS)
			await rm(path, { force: true });
	}
}

export type S3FileStoreOptions = {
	/**
	 * Where a streamed upload waits, as a file, until its length is known
	 * (`<PULSO_DATA_DIR>/tmp`); created when missing.
	 */
	tempDir: string;
	/** What the app is called, for the full-disk error ("Pulso" by default). */
	appName?: () => string;
	/** Injectable for tests. */
	fetch?: typeof fetch;
};

/**
 * Files in an S3-compatible bucket (AWS, MinIO, R2, B2, Spaces, Wasabi), signed
 * with SigV4. Objects live at `<prefix><key>` (a key is a `FILE_KEY`). Downloads are streamed; the
 * response body is never buffered by this adapter. A streamed upload is first
 * written to a temporary file (S3 needs the length before the bytes), then
 * sent from that file.
 */
export function createS3FileStore(
	cfg: S3Config,
	opts: S3FileStoreOptions,
): S3FileStore {
	const fetchImpl = opts.fetch ?? fetch;
	const client = new AwsClient({
		accessKeyId: cfg.accessKeyId,
		secretAccessKey: cfg.secretAccessKey,
		service: "s3",
		region: cfg.region,
	});
	const endpoint = new URL(cfg.endpoint);
	const encodePath = (path: string) =>
		path.split("/").map(encodeURIComponent).join("/");

	/** Bucket root (for listing) or an object under the prefix. */
	function urlFor(name: string | null): URL {
		const object = name === null ? "" : encodePath(cfg.prefix + name);
		if (cfg.pathStyle) {
			const base = `${endpoint.origin}/${encodeURIComponent(cfg.bucket)}`;
			return new URL(object ? `${base}/${object}` : base);
		}
		return new URL(
			`${endpoint.protocol}//${cfg.bucket}.${endpoint.host}/${object}`,
		);
	}

	/** Never lets a secret out: only a status/code that the S3 error body names. */
	async function describe(res: Response): Promise<string> {
		let code = "";
		try {
			const text = (await res.text()).slice(0, 4096);
			code = tag(text, "Code") ?? "";
		} catch {
			// the status alone is enough
		}
		return `${res.status}${/^[A-Za-z0-9]+$/.test(code) ? ` ${code}` : ""}`;
	}

	async function call(
		op: string,
		url: URL,
		init: RequestInit & { method: string },
	): Promise<Response> {
		try {
			return await fetchImpl(await client.sign(url, init));
		} catch (e) {
			const cause = (e as { cause?: { code?: unknown } }).cause?.code;
			throw new S3Error(
				op,
				typeof cause === "string" ? cause : "sin respuesta del servidor",
			);
		}
	}

	async function fail(op: string, res: Response): Promise<never> {
		throw new S3Error(op, await describe(res));
	}

	// `name` is unchecked here on purpose: the public methods check it first,
	// the probe uses a name that is not a UUID.
	const putRaw = async (name: string, data: Uint8Array) => {
		const res = await call("put", urlFor(name), {
			method: "PUT",
			body: data,
			headers: {
				"content-type": "application/octet-stream",
				// Signed payload hash: the server rejects bytes that arrive altered.
				"x-amz-content-sha256": createHash("sha256").update(data).digest("hex"),
			},
		});
		if (!res.ok) return fail("put", res);
		await res.body?.cancel();
	};
	/** PUT of a file already on disk, streamed from it with its exact length. */
	const putFile = async (name: string, path: string, size: number) => {
		const file = createReadStream(path);
		try {
			const res = await call("put", urlFor(name), {
				method: "PUT",
				body: Readable.toWeb(file) as ReadableStream,
				duplex: "half",
				headers: {
					"content-type": "application/octet-stream",
					"content-length": String(size),
					// Only the headers are signed: hashing first would read the file twice.
					"x-amz-content-sha256": "UNSIGNED-PAYLOAD",
				},
			} as RequestInit & { method: string });
			if (!res.ok) return fail("put", res);
			await res.body?.cancel();
		} finally {
			// A request that fails before sending (S3 unreachable) never reads the
			// body: close the descriptor, or the unlinked file would keep its space.
			file.destroy();
		}
	};
	const getRaw = async (name: string): Promise<Response | null> => {
		const res = await call("get", urlFor(name), { method: "GET" });
		if (res.status === 404) {
			await res.body?.cancel();
			return null;
		}
		if (!res.ok) return fail("get", res);
		return res;
	};
	const deleteRaw = async (name: string) => {
		const res = await call("delete", urlFor(name), { method: "DELETE" });
		if (res.status === 404) return void (await res.body?.cancel());
		if (!res.ok) return fail("delete", res);
		await res.body?.cancel();
	};
	/** One ListObjectsV2 page (raw XML) under `cfg.prefix + prefix`. */
	const listPage = async (
		prefix: string,
		token: string | null,
		maxKeys?: number,
	): Promise<string> => {
		const url = urlFor(null);
		// Built by hand: URLSearchParams writes a space as "+", S3 signs "%20".
		const query: string[][] = [
			["list-type", "2"],
			["prefix", cfg.prefix + prefix],
		];
		if (maxKeys !== undefined) query.push(["max-keys", String(maxKeys)]);
		if (token) query.push(["continuation-token", token]);
		url.search = query
			.map(([k, v]) => `${k}=${encodeURIComponent(v ?? "")}`)
			.join("&");
		const res = await call("list", url, { method: "GET" });
		if (!res.ok) await fail("list", res);
		return res.text();
	};
	const checked = (key: string) => {
		if (!FILE_KEY.test(key)) throw new Error("Invalid file key");
		return key;
	};

	return {
		async put(key, data) {
			await putRaw(checked(key), data);
		},
		async putStream(key, body, limits) {
			try {
				checked(key);
				await mkdir(opts.tempDir, { recursive: true });
			} catch (e) {
				await body.cancel().catch(() => {});
				throw e;
			}
			const temp = join(opts.tempDir, `${randomUUID()}.tmp`);
			const got = await writeBodyToFile(temp, body, {
				...limits,
				...(opts.appName ? { appName: opts.appName } : {}),
			});
			try {
				await putFile(key, temp, got.size);
			} finally {
				await rm(temp, { force: true }).catch(() => {});
			}
			return got;
		},
		async get(key) {
			const res = await getRaw(checked(key));
			return res ? new Uint8Array(await res.arrayBuffer()) : null;
		},
		async stream(key) {
			const res = await getRaw(checked(key));
			if (!res) return null;
			const size = Number(res.headers.get("content-length"));
			if (!res.body || !Number.isSafeInteger(size) || size < 0) {
				await res.body?.cancel();
				throw new S3Error("get", "respuesta sin Content-Length");
			}
			return { body: res.body, size };
		},
		async delete(key) {
			await deleteRaw(checked(key));
		},
		async *list(prefix, opts) {
			let token: string | null = null;
			do {
				const xml = await listPage(prefix, token);
				for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
					const full = tag(m[1] ?? "", "Key");
					if (full === null || !full.startsWith(cfg.prefix)) continue;
					const key = full.slice(cfg.prefix.length);
					if (!FILE_KEY.test(key) || !key.startsWith(prefix)) continue;
					const at = Date.parse(tag(m[1] ?? "", "LastModified") ?? "");
					// An unreadable date counts as "just written": never old enough to purge.
					yield { key, modifiedAt: Number.isNaN(at) ? Date.now() : at };
				}
				token =
					tag(xml, "IsTruncated") === "true" && !opts?.onePage
						? tag(xml, "NextContinuationToken")
						: null;
			} while (token);
		},
		async probe() {
			const name = `pulso-check-${randomUUID()}`;
			const data = new TextEncoder().encode(name);
			// Without list rights S3 also answers 403 for a missing key: check it now.
			await listPage("", null, 1);
			await putRaw(name, data);
			let failure: unknown = null;
			try {
				const res = await getRaw(name);
				const back = res ? new Uint8Array(await res.arrayBuffer()) : null;
				if (!back || new TextDecoder().decode(back) !== name)
					throw new S3Error("get", "el contenido leído no coincide");
			} catch (e) {
				failure = e;
			}
			try {
				await deleteRaw(name);
			} catch (e) {
				// The first failure explains more; a lone delete failure must not hide.
				failure ??= e;
			}
			if (failure) throw failure;
		},
	};
}

/**
 * Boot check: can Pulso use this bucket? Throws a one-line `BootError` with the
 * HTTP status and S3 error code (or the network code), never the secret.
 */
export async function checkS3Storage(
	store: S3FileStore,
	cfg: Pick<S3Config, "bucket" | "endpoint">,
): Promise<void> {
	try {
		await store.probe();
	} catch (e) {
		const code =
			e instanceof S3Error ? `${e.code} (${e.op})` : "error inesperado";
		throw new BootError(
			`No se puede usar el almacenamiento S3 (${new URL(cfg.endpoint).host}, bucket ${cfg.bucket}): ${code}`,
		);
	}
}
