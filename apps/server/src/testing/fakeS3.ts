import { createHash } from "node:crypto";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { AwsClient } from "aws4fetch";

export type FakeS3Options = {
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	/** Keys per ListObjectsV2 page. */
	pageSize?: number;
};

export type FakeS3Request = {
	method: string;
	/** Path and query as received. */
	url: string;
	authorization: string | undefined;
	/** The declared payload hash (`UNSIGNED-PAYLOAD` for a streamed upload). */
	contentSha256: string | undefined;
	contentLength: string | undefined;
	/** Sent with `Transfer-Encoding: chunked` (S3 refuses a PUT without a length). */
	chunked: boolean;
	/** Body bytes actually received. */
	bodyBytes: number;
};

const xml = (code: string, message: string) =>
	`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`;

/**
 * A small S3 over HTTP (path style): put/get/delete and ListObjectsV2. It
 * recomputes every SigV4 signature and the payload hash, so a request signed
 * with the wrong secret, region or URL is answered with 403 like the real one.
 */
export async function startFakeS3(opts: FakeS3Options) {
	const objects = new Map<string, { data: Buffer; modified: Date }>();
	const requests: FakeS3Request[] = [];
	const pageSize = opts.pageSize ?? 1000;
	let forced: { status: number; only?: string } | null = null;
	let lastBodyBytesSent = 0;
	const client = new AwsClient({
		accessKeyId: opts.accessKeyId,
		secretAccessKey: opts.secretAccessKey,
		service: "s3",
		region: opts.region,
	});

	const send = (
		res: ServerResponse,
		status: number,
		body = "",
		headers: Record<string, string> = {},
	) => {
		res.writeHead(status, { "content-type": "application/xml", ...headers });
		res.end(body);
	};

	async function signatureOk(
		req: IncomingMessage,
		body: Buffer,
	): Promise<boolean> {
		const auth = req.headers.authorization;
		const date = req.headers["x-amz-date"];
		if (!auth || typeof date !== "string") return false;
		const m =
			/^AWS4-HMAC-SHA256 Credential=([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
				auth,
			);
		if (!m) return false;
		if (!m[1]?.startsWith(`${opts.accessKeyId}/`)) return false;
		const declared = req.headers["x-amz-content-sha256"];
		const actual = createHash("sha256").update(body).digest("hex");
		// A body must match its hash unless it is declared UNSIGNED-PAYLOAD
		// (then only the headers are signed, as S3 does).
		if (declared !== actual && declared !== "UNSIGNED-PAYLOAD") return false;
		const headers = new Headers();
		for (const name of (m[2] ?? "").split(";")) {
			if (name === "host") continue;
			const value = req.headers[name];
			if (typeof value === "string") headers.set(name, value);
		}
		const host = req.headers.host ?? "";
		const signed = await client.sign(`http://${host}${req.url}`, {
			method: req.method,
			headers,
			body: body.byteLength > 0 ? body : undefined,
			aws: { datetime: date },
		});
		return signed.headers.get("authorization") === auth;
	}

	/** "list" for a ListObjectsV2 call, otherwise the HTTP method. */
	const listOrMethod = (req: IncomingMessage) =>
		req.method === "GET" && (req.url ?? "").includes("list-type=2")
			? "list"
			: (req.method ?? "");

	const server = createServer(async (req, res) => {
		try {
			const chunks: Buffer[] = [];
			for await (const c of req) chunks.push(c as Buffer);
			const body = Buffer.concat(chunks);
			const sha = req.headers["x-amz-content-sha256"];
			requests.push({
				method: req.method ?? "",
				url: req.url ?? "",
				authorization: req.headers.authorization,
				contentSha256: typeof sha === "string" ? sha : undefined,
				contentLength: req.headers["content-length"],
				chunked: /chunked/i.test(req.headers["transfer-encoding"] ?? ""),
				bodyBytes: body.byteLength,
			});
			if (
				forced !== null &&
				(forced.only === undefined || forced.only === listOrMethod(req))
			)
				return send(res, forced.status, xml("AccessDenied", "Access Denied"));
			if (!(await signatureOk(req, body)))
				return send(
					res,
					403,
					xml("SignatureDoesNotMatch", "The request signature is wrong"),
				);
			const url = new URL(req.url ?? "/", "http://fake");
			const parts = url.pathname.split("/").map(decodeURIComponent);
			if (parts[1] !== opts.bucket)
				return send(res, 404, xml("NoSuchBucket", "No such bucket"));
			const key = parts.slice(2).join("/");

			if (req.method === "GET" && key === "") {
				if (url.searchParams.get("list-type") !== "2")
					return send(res, 400, xml("InvalidArgument", "list-type=2"));
				const prefix = url.searchParams.get("prefix") ?? "";
				const token = url.searchParams.get("continuation-token");
				const after = token ? Buffer.from(token, "base64").toString() : "";
				const all = [...objects.keys()]
					.filter((k) => k.startsWith(prefix) && k > after)
					.sort();
				const max = Number(url.searchParams.get("max-keys") ?? pageSize);
				const page = all.slice(0, Math.min(pageSize, max));
				const truncated = all.length > page.length;
				const contents = page
					.map((k) => {
						const o = objects.get(k);
						return `<Contents><Key>${k}</Key><LastModified>${o?.modified.toISOString()}</LastModified><Size>${o?.data.byteLength}</Size></Contents>`;
					})
					.join("");
				const next = truncated
					? `<NextContinuationToken>${Buffer.from(page[page.length - 1] ?? "").toString("base64")}</NextContinuationToken>`
					: "";
				return send(
					res,
					200,
					`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${opts.bucket}</Name><Prefix>${prefix}</Prefix><KeyCount>${page.length}</KeyCount><IsTruncated>${truncated}</IsTruncated>${contents}${next}</ListBucketResult>`,
				);
			}
			if (req.method === "PUT") {
				if (req.headers["content-length"] === undefined)
					return send(
						res,
						411,
						xml("MissingContentLength", "You must provide the Content-Length"),
					);
				objects.set(key, { data: body, modified: new Date() });
				return send(res, 200, "", { etag: '"x"' });
			}
			if (req.method === "DELETE") {
				objects.delete(key);
				return send(res, 204);
			}
			if (req.method === "GET") {
				const o = objects.get(key);
				if (!o) return send(res, 404, xml("NoSuchKey", "No such key"));
				res.writeHead(200, {
					"content-type": "application/octet-stream",
					"content-length": String(o.data.byteLength),
				});
				// Honour backpressure so a reader that stops early stops the writer.
				let at = 0;
				lastBodyBytesSent = 0;
				const step = () => {
					while (at < o.data.byteLength && !res.destroyed) {
						const end = Math.min(at + 64 * 1024, o.data.byteLength);
						const ok = res.write(o.data.subarray(at, end));
						lastBodyBytesSent = end;
						at = end;
						if (!ok) return void res.once("drain", step);
					}
					if (!res.destroyed) res.end();
				};
				return step();
			}
			return send(res, 405, xml("MethodNotAllowed", "Method not allowed"));
		} catch {
			if (!res.headersSent) send(res, 500, xml("InternalError", "boom"));
		}
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as AddressInfo).port;
	return {
		endpoint: `http://127.0.0.1:${port}`,
		objects,
		requests,
		/**
		 * Answer requests with this status (403 = bad credentials) from now on:
		 * all of them, or only "list" / an HTTP method ("PUT", "GET", "DELETE").
		 */
		failWith(status: number | null, only?: string) {
			forced = status === null ? null : { status, only };
		},
		/** Bytes of the last GET body handed to the socket. */
		get lastBodyBytesSent() {
			return lastBodyBytesSent;
		},
		async close() {
			server.closeAllConnections();
			await new Promise((r) => server.close(r));
		},
	};
}
