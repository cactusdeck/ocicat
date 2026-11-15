import { createHash, randomUUID } from "node:crypto";
import type { FileStore } from "@cactusdeck/pulso-core";
import { AwsClient } from "aws4fetch";
import type { S3Config } from "../config";
import { BootError } from "../db";

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A failed S3 call: one line, with a status or network code and never a secret. */
class S3Error extends Error {
	constructor(
		op: string,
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

/**
 * Files in an S3-compatible bucket (AWS, MinIO, R2, B2, Spaces, Wasabi), signed
 * with SigV4. Objects live at `<prefix><uuid>`. Downloads are streamed; the
 * response body is never buffered by this adapter.
 */
export function createS3FileStore(
	cfg: S3Config,
	fetchImpl: typeof fetch = fetch,
): S3FileStore {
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
	const checked = (key: string) => {
		if (!KEY.test(key)) throw new Error("Invalid file key");
		return key;
	};

	return {
		async put(key, data) {
			await putRaw(checked(key), data);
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
		async *list(prefix) {
			let token: string | null = null;
			do {
				const url = urlFor(null);
				// Built by hand: URLSearchParams writes a space as "+", S3 signs "%20".
				const query = [
					["list-type", "2"],
					["prefix", cfg.prefix + prefix],
					...(token ? [["continuation-token", token]] : []),
				];
				url.search = query
					.map(([k, v]) => `${k}=${encodeURIComponent(v ?? "")}`)
					.join("&");
				const res = await call("list", url, { method: "GET" });
				if (!res.ok) await fail("list", res);
				const xml = await res.text();
				for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
					const full = tag(m[1] ?? "", "Key");
					if (full === null || !full.startsWith(cfg.prefix)) continue;
					const key = full.slice(cfg.prefix.length);
					if (!KEY.test(key) || !key.startsWith(prefix)) continue;
					const at = Date.parse(tag(m[1] ?? "", "LastModified") ?? "");
					// An unreadable date counts as "just written": never old enough to purge.
					yield { key, modifiedAt: Number.isNaN(at) ? Date.now() : at };
				}
				token =
					tag(xml, "IsTruncated") === "true"
						? tag(xml, "NextContinuationToken")
						: null;
			} while (token);
		},
		async probe() {
			const name = `pulso-check-${randomUUID()}`;
			const data = new TextEncoder().encode(name);
			await putRaw(name, data);
			try {
				const res = await getRaw(name);
				const back = res ? new Uint8Array(await res.arrayBuffer()) : null;
				if (!back || new TextDecoder().decode(back) !== name)
					throw new S3Error("get", "el contenido leído no coincide");
			} finally {
				await deleteRaw(name).catch(() => {});
			}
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
		const code = e instanceof S3Error ? e.code : "error inesperado";
		throw new BootError(
			`No se puede usar el almacenamiento S3 (${new URL(cfg.endpoint).host}, bucket ${cfg.bucket}): ${code}`,
		);
	}
}
