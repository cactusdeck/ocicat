// First: the page's CSP forbids `new Function`, which zod would probe for.
import "@cactusdeck/pulso-shared/src/zodConfig";
import "./shims/globals";
import { preferredLocale, type Text, textIn } from "@cactusdeck/pulso-shared";
import wasmUrl from "@sqlite.org/sqlite-wasm/sqlite3.wasm?url";
import { setWasmUrl } from "./db";
import type { LiveConnection } from "./demoApp";
import { createEngine, type Engine, type SeedMeta } from "./engine";
import type { FromWorker, ToWorker } from "./messages";
import { RESET_PATH } from "./paths";
import { idbPersist } from "./persist";

// The demo's Service Worker: the real server and core answer the page's API
// requests here, over SQLite compiled to WebAssembly. Everything else (the
// page, its scripts, the seeds) comes from the network as usual.

type Client = { id: string; postMessage(message: FromWorker): void };
type ExtendableEvent = Event & { waitUntil(promise: Promise<unknown>): void };
type FetchEvent = ExtendableEvent & {
	request: Request;
	respondWith(response: Promise<Response>): void;
};
type MessageEvent = ExtendableEvent & { data: ToWorker; source: Client | null };
declare const self: {
	location: Location;
	navigator: Navigator;
	skipWaiting(): Promise<void>;
	clients: {
		claim(): Promise<void>;
		matchAll(): Promise<readonly Client[]>;
	};
	addEventListener(
		type: "install" | "activate",
		fn: (e: ExtendableEvent) => void,
	): void;
	addEventListener(type: "fetch", fn: (e: FetchEvent) => void): void;
	addEventListener(type: "message", fn: (e: MessageEvent) => void): void;
};

/** Set by the build (`vite.config.ts`): what the seeds were made from. */
declare const __SEED_VERSION__: string;

setWasmUrl(wasmUrl);

/**
 * The seed's language: the page's (it says so before the app's first request;
 * some browsers do not show a worker the page's languages), else the worker's
 * own preference.
 */
let pageLanguage: "es" | "en" | null = null;
const language = (): "es" | "en" =>
	pageLanguage ??
	(self.navigator.languages.some((l) => l.toLowerCase().startsWith("es")) &&
	!self.navigator.languages[0]?.toLowerCase().startsWith("en")
		? "es"
		: "en");

async function fetchBytes(path: string): Promise<Uint8Array> {
	const res = await fetch(path, { cache: "no-cache" });
	if (!res.ok) throw new Error(`${path}: ${res.status}`);
	return new Uint8Array(await res.arrayBuffer());
}

/**
 * The seeds travel gzip-compressed (`*.sqlite.gz`): a host does not compress
 * a binary file by itself. A host that does decode it on the way (and the
 * browser with it) hands over the database already: then it is taken as is.
 */
async function gunzipped(bytes: Uint8Array): Promise<Uint8Array> {
	if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
	const stream = new Response(bytes as BlobPart).body?.pipeThrough(
		new DecompressionStream("gzip"),
	);
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

const engine: Engine = createEngine({
	async loadSeed() {
		const [meta, bytes] = await Promise.all([
			fetchBytes("/seed/seed.json").then(
				(b) => JSON.parse(new TextDecoder().decode(b)) as SeedMeta,
			),
			fetchBytes(`/seed/${language()}.sqlite.gz`).then(gunzipped),
		]);
		return { meta, bytes };
	},
	persist: idbPersist(
		undefined,
		(message) => console.warn(`[demo] ${message}`),
		__SEED_VERSION__,
	),
	onStorageLost: () => {
		void self.clients.matchAll().then((clients) => {
			for (const client of clients)
				client.postMessage({ kind: "status", persistent: false });
		});
	},
	now: Date.now,
	publicUrl: self.location.origin,
});

/** The paths the server answers; anything else is a file of the site. */
const SERVED =
	/^\/(?:api\/v1\/|__demo\/|\.well-known\/ocicat\.json$|theme\.css$|brand\/)/;

const COULD_NOT_START: Text = {
	es: "La demo no pudo arrancar en este navegador. Recarga la página.",
	en: "The demo could not start in this browser. Reload the page.",
};

async function answer(req: Request): Promise<Response> {
	try {
		if (new URL(req.url).pathname === RESET_PATH && req.method === "POST")
			return await reset(req);
		return await engine.handle(req);
	} catch (err) {
		// The app answers its own errors: this is the demo failing to open.
		console.error("[demo]", err);
		const lang = preferredLocale(req.headers.get("accept-language"));
		return Response.json(
			{
				error: { code: "unavailable", message: textIn(COULD_NOT_START, lang) },
			},
			{ status: 503 },
		);
	}
}

/** Back to the seed, in the language the bar shows. */
async function reset(req: Request): Promise<Response> {
	const input = (await req.json().catch(() => ({}))) as { language?: unknown };
	pageLanguage = input.language === "es" ? "es" : "en";
	live.clear();
	await engine.reset();
	return new Response(null, { status: 204 });
}

self.addEventListener("install", (event) => {
	event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

/**
 * A page of the demo that follows a link to the API (a download: "Download
 * JSON") is answered too. Any other navigation is the site's (index.html),
 * and so is one to the API from another site or typed by hand: only a link
 * of the demo's own pages (its referrer) reaches the app as a navigation.
 */
function servedNavigation(req: Request, url: URL): boolean {
	return (
		req.method === "GET" &&
		url.pathname.startsWith("/api/v1/") &&
		req.referrer.startsWith(`${self.location.origin}/`)
	);
}

self.addEventListener("fetch", (event) => {
	const req = event.request;
	const url = new URL(req.url);
	if (url.origin !== self.location.origin || !SERVED.test(url.pathname)) return;
	if (req.mode === "navigate" && !servedNavigation(req, url)) return;
	const answered = answer(req);
	event.respondWith(answered);
	// The save that follows a change must not be dropped when the worker stops.
	event.waitUntil(answered.then(() => engine.saved()));
});

/** The live connections of the open tabs, by the id the page gave each. */
const live = new Map<string, Promise<LiveConnection | null>>();

function onMessage(message: ToWorker, client: Client): Promise<unknown> {
	const closed = (id: string, code: number, reason: string) => {
		live.delete(id);
		client.postMessage({ kind: "live-closed", id, code, reason });
	};
	switch (message.kind) {
		case "status":
			pageLanguage = message.language === "es" ? "es" : "en";
			return engine
				.persistent()
				.catch(() => false)
				.then((persistent) =>
					client.postMessage({ kind: "status", persistent }),
				);
		case "claim":
			return self.clients.claim();
		case "live-open": {
			const { id } = message;
			const opening = engine
				.openLive({
					send: (data) =>
						client.postMessage({ kind: "live-message", id, data }),
					close: (code, reason) => closed(id, code, reason),
				})
				.catch((err: unknown) => {
					console.error("[demo]", err);
					return null;
				});
			live.set(id, opening);
			return opening.then((connection) => {
				if (connection) client.postMessage({ kind: "live-opened", id });
				else closed(id, 1011, "");
			});
		}
		case "live-send":
		case "live-check":
		case "live-close": {
			const { id } = message;
			const known = live.get(id);
			if (!known) {
				closed(id, 1006, "");
				return Promise.resolve();
			}
			return known.then((connection) => {
				if (!connection) return;
				if (message.kind === "live-send") connection.message(message.data);
				else if (message.kind === "live-close") {
					live.delete(id);
					connection.closed();
				}
			});
		}
	}
}

self.addEventListener("message", (event) => {
	if (!event.source) return;
	event.waitUntil(onMessage(event.data, event.source));
});
