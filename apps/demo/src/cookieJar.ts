// The demo's cookies live in the Service Worker, not in the browser: a response
// made inside a worker cannot set a cookie (the browser drops `Set-Cookie`
// from it), and the page never needs to see the session. The jar adds what it
// holds to every request the worker hands to the app, and keeps what the app
// sets.

export type CookieJar = {
	/**
	 * The request as the app should see it: the jar's cookies in `cookie` and
	 * the demo's own origin in `Origin` (a browser sends `Origin` on every
	 * state-changing request; a request inside a worker does not show it).
	 */
	attach(req: Request, body?: ArrayBuffer): Request;
	/** Keeps the response's `Set-Cookie` and returns the response without it. */
	absorb(res: Response): Response;
	/** One cookie's value, or null. */
	get(name: string): string | null;
	/** Sets (or, with null, removes) one cookie, as a response of the app would. */
	set(name: string, value: string | null): void;
};

/** What the proxy answers for a body read beforehand. */
function bodyReaders(body: ArrayBuffer, type: string | null) {
	const response = () =>
		new Response(
			body.slice(0),
			type ? { headers: { "content-type": type } } : {},
		);
	let stream: ReadableStream<Uint8Array> | null = null;
	return {
		get body() {
			stream ??= response().body;
			return stream;
		},
		bodyUsed: false,
		arrayBuffer: async () => body.slice(0),
		bytes: async () => new Uint8Array(body.slice(0)),
		text: () => response().text(),
		json: () => response().json(),
		blob: () => response().blob(),
		formData: () => response().formData(),
	};
}

/**
 * `attach` cannot build a new `Request` with a `cookie` header (a forbidden
 * header: the browser drops it). The app gets the original request behind a
 * proxy whose `headers` is a plain `Headers` copy, which has no such guard.
 * With `body` (read beforehand), the proxy also answers every way of reading
 * the body from it: Firefox's `Request` has no `body` stream, which is how the
 * server reads uploads and JSON.
 */
function withHeaders(
	req: Request,
	headers: Headers,
	body: ArrayBuffer | undefined,
): Request {
	const readers = body ? bodyReaders(body, headers.get("content-type")) : null;
	const proxy: Request = new Proxy(req, {
		get(target, prop) {
			if (prop === "headers") return headers;
			if (prop === "clone") return () => withHeaders(target, headers, body);
			if (readers && prop in readers)
				return readers[prop as keyof typeof readers];
			const value = Reflect.get(target, prop, target);
			// Request's methods check their receiver: call them on the real one.
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return proxy;
}

/** `name=value` of one `Set-Cookie`, and whether it removes the cookie. */
function parseSetCookie(
	line: string,
): { name: string; value: string; removes: boolean } | null {
	const [pair = "", ...attributes] = line.split(";");
	const at = pair.indexOf("=");
	if (at <= 0) return null;
	const name = pair.slice(0, at).trim();
	const value = pair.slice(at + 1).trim();
	const removes = attributes.some((a) => {
		const [key = "", val = ""] = a.split("=").map((s) => s.trim());
		if (/^max-age$/i.test(key)) return Number(val) <= 0;
		if (/^expires$/i.test(key)) return Date.parse(val) <= Date.now();
		return false;
	});
	return { name, value, removes: removes || value === "" };
}

export function createCookieJar(origin: string): CookieJar {
	const cookies = new Map<string, string>();
	return {
		attach(req, body) {
			const headers = new Headers(req.headers);
			headers.delete("cookie");
			if (cookies.size > 0)
				headers.set(
					"cookie",
					[...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
				);
			headers.set("origin", origin);
			return withHeaders(req, headers, body);
		},
		absorb(res) {
			const lines = res.headers.getSetCookie();
			if (lines.length === 0) return res;
			for (const line of lines) {
				const cookie = parseSetCookie(line);
				if (!cookie) continue;
				if (cookie.removes) cookies.delete(cookie.name);
				else cookies.set(cookie.name, cookie.value);
			}
			const headers = new Headers(res.headers);
			headers.delete("set-cookie");
			return new Response(res.body, {
				status: res.status,
				statusText: res.statusText,
				headers,
			});
		},
		get: (name) => cookies.get(name) ?? null,
		set(name, value) {
			if (value === null) cookies.delete(name);
			else cookies.set(name, value);
		},
	};
}
