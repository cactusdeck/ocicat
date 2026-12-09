import {
	type Ctx,
	emptyHooks,
	type FileStore,
	resolveSession,
	signInPerson,
	users,
} from "@cactusdeck/pulso-core";
import serverPackage from "@cactusdeck/pulso-server/package.json" with {
	type: "json",
};
import type { Config } from "@cactusdeck/pulso-server/src/config";
import { createApp } from "@cactusdeck/pulso-server/src/http/app";
import { sessionCookieName } from "@cactusdeck/pulso-server/src/http/session";
import { createMcp } from "@cactusdeck/pulso-server/src/mcp/server";
import { createHub, type Hub } from "@cactusdeck/pulso-server/src/realtime/hub";
import {
	createWebhookRunner,
	type Lookup,
	type WebhookPost,
} from "@cactusdeck/pulso-server/src/webhooks";
import {
	PulsoError,
	preferredLocale,
	type Text,
	textIn,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq } from "drizzle-orm";
import { PRODUCT } from "../../../scripts/product.mjs";
import type { DemoDb } from "./db";
import { Buffer } from "./shims/node-buffer";

// The real server (`createApp`) and core over the demo's database, inside the
// browser. What the demo cannot do is visibly not done: no file is stored
// (uploads answer 413), mail and webhooks stay in their outbox tables (nothing
// sends), no OAuth provider exists, and no password is hashed.

/** Why an upload is refused, in both languages like every message of the server. */
export const NO_UPLOADS: Text = {
	es: `La demo no guarda archivos. Instala ${PRODUCT.name} para adjuntar archivos.`,
	en: `The demo does not store files. Install ${PRODUCT.name} to attach files.`,
};

const NOT_IN_DEMO: Text = {
	es: "Esto no está disponible en la demo.",
	en: "This is not available in the demo.",
};

/** Why "send now" of a webhook is refused. */
export const NOTHING_SENT: Text = {
	es: "No disponible en la demo: no se envía nada",
	en: "Not available in the demo: nothing is sent",
};

/**
 * The address every webhook host "resolves" to in the demo, so webhooks are
 * saved with the server's own rules (scheme, local network) without any DNS
 * question. Nothing ever connects to it. It is a retired anycast range
 * (RFC 7526): core refuses the documentation ranges as webhook targets.
 */
export const DEMO_ADDRESS = "192.88.99.1";

export const demoLookup: Lookup = async () => [DEMO_ADDRESS];

/** The two calls that would send a delivery at once. */
const SEND_NOW =
	/^\/api\/v1\/(?:webhooks\/[^/]+\/ping|webhook-deliveries\/[^/]+\/redeliver)$/;

/** Files: none are kept, so every upload is refused with `NO_UPLOADS`. */
const noFiles: FileStore = {
	put: async () => {
		throw new PulsoError("too_large", NO_UPLOADS);
	},
	putStream: async (_key, body) => {
		await body.cancel().catch(() => {});
		throw new PulsoError("too_large", NO_UPLOADS);
	},
	get: async () => null,
	stream: async () => null,
	delete: async () => {},
	list: async function* () {},
};

const toBase64Url = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("base64url");

const toHex = (bytes: ArrayBuffer): string =>
	Buffer.from(bytes).toString("hex");

/** A live connection's other end: the page's stand-in for a WebSocket. */
export type LivePeer = {
	send(text: string): void;
	close(code: number, reason: string): void;
};

/** What the worker gives a live connection once it is open. */
export type LiveConnection = {
	message(text: string): void;
	closed(): void;
};

export type DemoApp = {
	fetch(req: Request): Promise<Response>;
	ctx: Ctx;
	/** The name of the session cookie for this origin (`__Host-` on https). */
	cookieName: string;
	/** A new session for the installation's owner (the seed's first admin); its raw token. */
	signInOwner(): Promise<string>;
	/** Whether `token` is a live session. */
	sessionValid(token: string | null): Promise<boolean>;
	/**
	 * Opens a live connection for the session `token` (what the server does on
	 * a WebSocket upgrade); null when the session is not valid.
	 */
	openLive(
		token: string | null,
		peer: LivePeer,
	): Promise<LiveConnection | null>;
	/** Stops the live hub's timers. */
	stop(): void;
};

export type DemoAppOptions = {
	/** The demo's origin; the worker's own (`self.location.origin`) by default. */
	publicUrl?: string;
	/** Repeating timer for the live hub; returns its canceller. */
	schedule?: (fn: () => void, ms: number) => () => void;
	log?: (message: string) => void;
	/** What a webhook delivery would be posted with; refuses by default. */
	webhookPost?: WebhookPost;
};

const defaultSchedule = (fn: () => void, ms: number) => {
	const timer = setInterval(fn, ms);
	return () => clearInterval(timer);
};

export function createDemoApp(
	db: DemoDb,
	now: () => number,
	options: DemoAppOptions = {},
): DemoApp {
	const publicUrl =
		options.publicUrl ?? (globalThis.location as Location).origin;
	const log = options.log ?? ((message) => console.warn(`[demo] ${message}`));
	const config: Config = {
		publicUrl,
		port: 443,
		dataDir: "/demo",
		database: { dialect: "sqlite", path: "/demo/ocicat.db" },
		smtp: null,
		google: null,
		github: null,
		webDir: null,
		trustProxy: false,
		s3: null,
		inDocker: false,
		timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
		minFreeBytes: 0,
		mailDelayMs: 120_000,
		mailEveryMs: 30_000,
		adoptDatabase: null,
		extensionDisabled: false,
	};
	const ctx: Ctx = {
		db: db.drizzle,
		dialect: "sqlite",
		now,
		newId: () => crypto.randomUUID(),
		randomToken: () => toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
		sha256: async (s) =>
			toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
		// The seed's people were made with real hashes in Node; the browser
		// never hashes one, so a password never signs anyone in here.
		hasher: {
			hash: async () => {
				throw new PulsoError("validation", NOT_IN_DEMO);
			},
			verify: async () => false,
		},
		// Mail is "configured", so notices are queued as on a real
		// installation; nothing ever takes them out of the outbox.
		mailer: { send: async () => {}, ready: async () => true },
		mailEnv: null,
		files: noFiles,
		// Nothing in the demo is secret: everything lives in the visitor's browser.
		secrets: {
			encrypt: async (plain) =>
				`demo:${Buffer.from(plain).toString("base64url")}`,
			decrypt: async (blob) => {
				if (!blob.startsWith("demo:")) throw new Error("Unreadable secret");
				return Buffer.from(blob.slice(5), "base64url").toString("utf8");
			},
		},
		bus: { publish() {} },
		log: { warn: log },
		policies: [],
		hooks: emptyHooks(),
		publicUrl,
		version: serverPackage.version,
		providers: { google: false, github: false },
	};
	const hub: Hub = createHub(ctx, {
		schedule: options.schedule ?? defaultSchedule,
	});
	ctx.bus = hub.bus;

	const refuse = async (): Promise<never> => {
		throw new PulsoError("validation", NOT_IN_DEMO);
	};
	const app = createApp({
		ctx,
		config,
		now,
		mcp: createMcp({ ctx, timeZone: config.timeZone }),
		webhookLookup: demoLookup,
		// Never started: core's queued deliveries stay pending, nothing is sent.
		webhooks: createWebhookRunner({
			ctx,
			isSelf: () => false,
			lookup: demoLookup,
			post: options.webhookPost ?? refuse,
		}),
	});

	const identityOf = async (token: string | null) => {
		if (!token) return null;
		const resolved = await resolveSession(ctx, token);
		if (resolved?.actor.kind !== "user" || !resolved.actor.sessionId)
			return null;
		return {
			userId: resolved.actor.userId,
			sessionId: resolved.actor.sessionId,
		};
	};

	/**
	 * "Test" and "Send again" would deliver at once: they are answered here, so
	 * no made-up failure ever counts toward a webhook's automatic pause.
	 */
	const answer = async (req: Request): Promise<Response> => {
		if (req.method !== "POST" || !SEND_NOW.test(new URL(req.url).pathname))
			return app.fetch(req);
		const language = preferredLocale(req.headers.get("accept-language"));
		return Response.json(
			{
				error: {
					code: "validation",
					message: textIn(NOTHING_SENT, language),
				},
			},
			{ status: 422 },
		);
	};

	return {
		fetch: answer,
		ctx,
		cookieName: sessionCookieName(publicUrl),
		async signInOwner() {
			const [owner] = await ctx.db
				.select({ id: users.id })
				.from(users)
				.where(and(eq(users.kind, "person"), eq(users.isInstanceAdmin, true)))
				.orderBy(asc(users.createdAt))
				.limit(1);
			if (!owner) throw new Error("the demo's database has no owner");
			return signInPerson(ctx, owner.id);
		},
		sessionValid: async (token) => (await identityOf(token)) !== null,
		async openLive(token, peer) {
			const identity = await identityOf(token);
			if (!identity) return null;
			let done: () => void = () => {};
			const closed = new Promise<void>((resolve) => {
				done = resolve;
			});
			const handle = hub.open(
				{
					send: (text) => peer.send(text),
					close: (code, reason) => {
						peer.close(code, reason);
						done();
					},
					terminate: () => {
						peer.close(1006, "");
						done();
					},
					outboxBytes: () => 0,
					closed,
				},
				identity,
			);
			return {
				message: (text) => handle.message(Buffer.from(text), false),
				closed: () => {
					handle.closed();
					done();
				},
			};
		},
		stop: () => {
			void hub.closeAll("shutdown");
		},
	};
}
