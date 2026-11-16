import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { networkInterfaces } from "node:os";
import {
	type AddressClass,
	type Ctx,
	classifyAddress,
	type DeliveryResult,
	type DueDelivery,
	listDueDeliveries,
	parseAddress,
	pauseAllWebhooks,
	pauseWebhook,
	recordDeliveryResult,
	type WebhookAddressCheck,
} from "@cactusdeck/pulso-core";
import { PulsoError } from "@cactusdeck/pulso-shared";
import type { Config } from "./config";

/**
 * Wake-up webhooks, the sending side. Core queues a row when an agent with a
 * webhook is assigned (`webhook_deliveries`); this loop posts it, signed, and
 * records what came back (core decides retries and the pause). Delivery is at
 * least once: a crash between the POST and the record sends it again with the
 * same `Pulso-Delivery` id, so the receiver can drop duplicates.
 *
 * The body is stored by core and carries references only, never content.
 * Nothing here logs a URL, a secret or a signature.
 */

/** The loop looks for due deliveries this often (retries are due times in the table, not timers). */
export const DELIVERY_EVERY_MS = 15_000;
export const POST_TIMEOUT_MS = 5_000;

/**
 * Why an address was refused, in a short code the web translates. `refused`
 * is what someone who does not run the installation sees instead of a reason
 * that would describe the server's network (see `webhookAddressCheck`).
 */
export type RefusalReason =
	| "invalid"
	| "scheme"
	| "credentials"
	| "http"
	| "dns"
	| "blocked"
	| "private"
	| "self"
	| "refused";

export class TargetRefused extends Error {
	constructor(
		readonly reason: RefusalReason,
		message: string,
		/**
		 * The refusal tells something about the server's own network: how a
		 * name resolves (or that it does not), that an address is private or
		 * blocked, or that a private address is the server itself.
		 */
		readonly internal = false,
	) {
		super(message);
	}
}

export type Lookup = (host: string) => Promise<string[]>;
/** Is this address and port the server itself (so a webhook would call back into Pulso)? */
export type IsSelf = (
	address: string,
	port: number,
	host: string,
) => boolean | Promise<boolean>;

export interface WebhookTarget {
	url: URL;
	/** The address that passed the check: the only one the connection may use. */
	address: string;
	family: 4 | 6;
	port: number;
}

export interface WebhookRequest {
	headers: Record<string, string>;
	body: string;
	timeoutMs: number;
}

/** Sends one POST to the checked address; resolves with the status, rejects on a network error or timeout. */
export type WebhookPost = (
	target: WebhookTarget,
	request: WebhookRequest,
) => Promise<{ status: number }>;

/** `t=<seconds>,v1=<hex hmac-sha256(secret, "<t>.<body>")>`: receivers recompute it over the raw body. */
export function signBody(
	secret: string,
	seconds: number,
	body: string,
): string {
	const mac = createHmac("sha256", secret)
		.update(`${seconds}.${body}`)
		.digest("hex");
	return `t=${seconds},v1=${mac}`;
}

const defaultLookup: Lookup = async (host) =>
	(await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Resolves within `ms`. A resolver that hangs must not hold the delivery pass
 * (nor a save): past the deadline the name counts as unresolvable. The libuv
 * lookup itself cannot be cancelled and finishes on its own.
 */
function lookupWithin(lookup: Lookup, host: string, ms: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("dns timeout")), ms);
	});
	return Promise.race([lookup(host), late]).finally(() => clearTimeout(timer));
}

/** Lower case and no trailing dot: `Pulso.Example.com.` is `pulso.example.com`. */
function normalHost(host: string): string {
	return host.toLowerCase().replace(/\.+$/, "");
}

function verdict(address: string, allowPrivate: boolean): AddressClass | null {
	const c = classifyAddress(address);
	if (c === "blocked") return "blocked";
	if (c === "private" && !allowPrivate) return "private";
	return null;
}

/**
 * Decides whether a webhook address may be contacted and which IP to connect
 * to. Only `https:` (or `http:` with the local-network mark), no credentials;
 * a name is resolved and EVERY answer must pass; link-local, metadata,
 * multicast, unspecified and the server itself never pass; private ranges
 * (loopback, 10/8, 172.16/12, 192.168/16, CGNAT, fc00::/7) pass only with the
 * mark. The answer carries the address to connect to: connecting by name
 * afterwards would let a changed DNS answer slip past this check.
 */
export async function checkTarget(
	raw: string,
	opts: {
		allowPrivate: boolean;
		lookup?: Lookup;
		isSelf: IsSelf;
		/** Longest wait for the name to resolve (defaults to `POST_TIMEOUT_MS`). */
		timeoutMs?: number;
	},
): Promise<WebhookTarget> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new TargetRefused("invalid", "La dirección del webhook no es válida");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new TargetRefused(
			"scheme",
			"Solo se admiten direcciones http o https",
		);
	if (url.username !== "" || url.password !== "")
		throw new TargetRefused(
			"credentials",
			"La dirección no puede llevar usuario ni clave",
		);
	if (url.protocol === "http:" && !opts.allowPrivate)
		throw new TargetRefused(
			"http",
			"Una dirección http solo se admite marcada como red local; usa https o marca «Red local»",
		);
	const host = url.hostname;
	const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
	let addresses: string[];
	if (parseAddress(host)) {
		addresses = [host];
	} else {
		try {
			addresses = await lookupWithin(
				opts.lookup ?? defaultLookup,
				host,
				opts.timeoutMs ?? POST_TIMEOUT_MS,
			);
		} catch {
			throw new TargetRefused(
				"dns",
				"No se pudo resolver el nombre del servidor (o tardó demasiado)",
				true,
			);
		}
	}
	if (addresses.length === 0)
		throw new TargetRefused(
			"dns",
			"El nombre del servidor no tiene dirección",
			true,
		);
	for (const address of addresses) {
		const why = verdict(address, opts.allowPrivate);
		if (why === "blocked")
			throw new TargetRefused(
				"blocked",
				"Esa dirección no está permitida (enlace local, metadatos, multidifusión, documentación o reservada)",
				true,
			);
		// Before "private": behind a proxy the public host may resolve to a
		// private or loopback address, and "it is Pulso" is the useful answer.
		if (await opts.isSelf(address, port, host))
			throw new TargetRefused(
				"self",
				"Esa dirección es el propio servidor de Pulso",
				classifyAddress(address) !== "public",
			);
		if (why === "private")
			throw new TargetRefused(
				"private",
				"Es una dirección de red privada: márcala como red local para usarla",
				true,
			);
	}
	const address = addresses[0] as string;
	const parsed = parseAddress(address);
	return {
		url,
		address: address.replace(/^\[|\]$/g, ""),
		family: parsed?.family ?? 4,
		port,
	};
}

/** The address as a stable key (an IPv4 inside IPv6 is the same address). */
function key(address: string): string | null {
	const p = parseAddress(address);
	if (!p) return null;
	let bytes = p.bytes;
	if (
		p.family === 6 &&
		bytes.slice(0, 10).every((b) => b === 0) &&
		bytes[10] === 0xff &&
		bytes[11] === 0xff
	)
		bytes = bytes.slice(12);
	return bytes.join(".");
}

/** How long the addresses of the public host are remembered. */
const PUBLIC_ADDRESSES_TTL_MS = 5 * 60_000;

/**
 * The server itself: its own interface addresses on its own port, or the
 * public URL's host and port (any case, with or without a trailing dot), or an
 * IP address of the public host written as the target on the public port.
 * A different NAME that resolves to the public host's address is not the
 * server: the proxy in front routes by name, so it is another site.
 */
export function selfGuard(
	config: Pick<Config, "port" | "publicUrl">,
	opts: { lookup?: Lookup; timeoutMs?: number } = {},
): IsSelf {
	const pub = new URL(config.publicUrl);
	const pubHost = normalHost(pub.hostname);
	const pubPort = Number(pub.port) || (pub.protocol === "https:" ? 443 : 80);
	let cached: { at: number; keys: Set<string> } | null = null;
	async function publicKeys(): Promise<Set<string>> {
		if (cached && Date.now() - cached.at < PUBLIC_ADDRESSES_TTL_MS)
			return cached.keys;
		let addresses: string[] = [];
		const literal = pubHost.replace(/^\[|\]$/g, "");
		if (parseAddress(literal)) addresses = [literal];
		else
			try {
				addresses = await lookupWithin(
					opts.lookup ?? defaultLookup,
					pubHost,
					opts.timeoutMs ?? POST_TIMEOUT_MS,
				);
			} catch {
				addresses = [];
			}
		const keys = new Set(
			addresses.map(key).filter((k): k is string => k !== null),
		);
		cached = { at: Date.now(), keys };
		return keys;
	}
	return async (address, port, host) => {
		const target = normalHost(host);
		if (port === pubPort) {
			if (target === pubHost) return true;
			const k = key(address);
			if (
				parseAddress(target.replace(/^\[|\]$/g, "")) &&
				k !== null &&
				(await publicKeys()).has(k)
			)
				return true;
		}
		if (port !== config.port) return false;
		const k = key(address);
		if (k === null) return false;
		const own = Object.values(networkInterfaces())
			.flat()
			.some((i) => i && key(i.address) === k);
		return own || k.startsWith("127.");
	};
}

/** The real POST. `ca` replaces the trusted authorities: only tests pass it (a certificate that signs itself). */
function makePost(ca?: string | Buffer): WebhookPost {
	return (target, request) => sendPost(target, request, ca);
}

const sendPost = (
	target: WebhookTarget,
	request: WebhookRequest,
	ca: string | Buffer | undefined,
): Promise<{ status: number }> =>
	new Promise((resolve, reject) => {
		const secure = target.url.protocol === "https:";
		const req = (secure ? https : http).request(
			{
				hostname: target.url.hostname.replace(/^\[|\]$/g, ""),
				port: target.port,
				path: `${target.url.pathname}${target.url.search}`,
				method: "POST",
				...(ca ? { ca } : {}),
				headers: {
					...request.headers,
					"content-length": String(Buffer.byteLength(request.body)),
				},
				// A fresh connection per delivery, straight to the checked address.
				agent: false,
				lookup: (_host, options, callback) => {
					const result = { address: target.address, family: target.family };
					if ((options as { all?: boolean }).all)
						(callback as (e: null, r: unknown) => void)(null, [result]);
					else callback(null, result.address, result.family);
				},
			},
			(res) => {
				clearTimeout(timer);
				// Redirects are never followed; the body is not read.
				resolve({ status: res.statusCode ?? 0 });
				res.destroy();
				req.destroy();
			},
		);
		const timer = setTimeout(() => {
			req.destroy(new Error("timeout"));
		}, request.timeoutMs);
		req.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		req.end(request.body);
	});

export interface WebhookRunnerOptions {
	ctx: Ctx;
	isSelf: IsSelf;
	/** Replaces the real POST (tests). */
	post?: WebhookPost;
	/** Certificate authorities the real POST trusts instead of the system's (tests only). */
	ca?: string | Buffer;
	lookup?: Lookup;
	timeoutMs?: number;
	everyMs?: number;
	/** One line of operational news (never a URL or a secret); defaults to `ctx.log.warn`. */
	log?: (line: string) => void;
}

export interface WebhookRunner {
	/** Sends what is due now (one pass; a pass already running makes this a no-op). Resolves with how many were attempted. */
	tick(): Promise<number>;
	/** Starts the timer: a pass every 15 s, never overlapping. */
	start(): void;
	/** Stops the timer and waits for a pass in progress. */
	stop(): Promise<void>;
}

export function createWebhookRunner(
	options: WebhookRunnerOptions,
): WebhookRunner {
	const { ctx } = options;
	const send = options.post ?? makePost(options.ca);
	const timeoutMs = options.timeoutMs ?? POST_TIMEOUT_MS;
	const log = options.log ?? ((line: string) => ctx.log.warn(line));
	let running: Promise<number> | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;
	let stopped = false;

	async function deliver(d: DueDelivery): Promise<void> {
		let secret: string;
		try {
			secret = await ctx.secrets.decrypt(d.secretEnc);
		} catch {
			// Another key (a restored database without `secret.key`): only rotating
			// helps. Several deliveries to one webhook fail here; one line is enough.
			if (await pauseWebhook(ctx, d.userId, "secret"))
				log(
					`Webhook del agente ${d.userId} pausado: el secreto no se puede leer con la clave de esta instalación; rota el secreto`,
				);
			return;
		}
		const now = ctx.now();
		let status: number | null = null;
		try {
			// One deadline for the whole attempt: resolving the name and the POST.
			const started = Date.now();
			const target = await checkTarget(d.url, {
				allowPrivate: d.allowPrivate,
				isSelf: options.isSelf,
				timeoutMs,
				...(options.lookup ? { lookup: options.lookup } : {}),
			});
			const res = await send(target, {
				headers: {
					"content-type": "application/json",
					"user-agent": "Pulso-Webhook",
					"pulso-delivery": d.id,
					"pulso-signature": signBody(secret, Math.floor(now / 1000), d.body),
				},
				body: d.body,
				timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)),
			});
			status = res.status;
		} catch {
			status = null;
		}
		const result: DeliveryResult =
			status !== null && status >= 200 && status < 300
				? { ok: true, status }
				: { ok: false, status };
		const outcome = await recordDeliveryResult(ctx, d.id, ctx.now(), result);
		if (outcome?.paused)
			log(
				`Webhook del agente ${d.userId} pausado: 10 fallos seguidos; revisa la dirección y reanúdalo`,
			);
	}

	async function pass(): Promise<number> {
		const due = await listDueDeliveries(ctx, ctx.now());
		await Promise.all(
			due.map((d) =>
				deliver(d).catch(() => {
					log("Fallo inesperado al entregar un webhook");
				}),
			),
		);
		return due.length;
	}

	function tick(): Promise<number> {
		if (stopped || running) return Promise.resolve(0);
		const current = pass()
			.catch(() => {
				log("No se pudo leer la cola de webhooks");
				return 0;
			})
			.finally(() => {
				running = null;
			});
		running = current;
		return current;
	}

	return {
		tick,
		start() {
			if (timer || stopped) return;
			timer = setInterval(() => {
				void tick();
			}, options.everyMs ?? DELIVERY_EVERY_MS);
			timer.unref();
		},
		async stop() {
			stopped = true;
			if (timer) clearInterval(timer);
			timer = null;
			await running;
		},
	};
}

/**
 * Call at start with whether `secret.key` existed before this run. A key that
 * had to be created while webhooks with encrypted secrets exist (a restored
 * database without its key file) can read none of them: they are paused here,
 * out loud, and each shows "rota el secreto" until it is rotated. A new key is
 * never used silently for secrets it did not make. Returns how many were paused.
 */
export async function guardSecretKey(
	ctx: Ctx,
	keyExisted: boolean,
	log: (line: string) => void,
): Promise<number> {
	if (keyExisted) return 0;
	const paused = await pauseAllWebhooks(ctx, "secret");
	if (paused > 0)
		log(
			`Se creó una clave nueva (secret.key) pero hay ${paused} webhook(s) cifrados con otra: quedan pausados; rota el secreto de cada uno. Copia siempre secret.key junto con la base de datos.`,
		);
	return paused;
}

/**
 * The check `setAgentWebhook` runs before saving: the delivery rules
 * (`checkTarget`) under the same deadline, a refusal turned into a
 * `validation` error on `url` with its reason, so the admin learns at once
 * what the delivery loop would only show as "no answer". Only an
 * installation admin is told a reason that describes the server's network
 * (`TargetRefused.internal`): anyone else gets `refused`, and the reason goes
 * to the server log (without the address), so a workspace admin cannot use
 * the form to probe internal names.
 */
export function webhookAddressCheck(opts: {
	isSelf: IsSelf;
	lookup?: Lookup;
	timeoutMs?: number;
	log?: (line: string) => void;
}): WebhookAddressCheck {
	const { log = (line) => console.warn(`[pulso] ${line}`), ...rules } = opts;
	return async (url, allowPrivate, who) => {
		try {
			await checkTarget(url, { allowPrivate, ...rules });
		} catch (e) {
			if (!(e instanceof TargetRefused)) throw e;
			if (e.internal && !who.detailed) {
				log(
					`Dirección de webhook rechazada al guardar (agente ${who.agentId}, quien guarda no administra la instalación): ${e.reason}, ${e.message}`,
				);
				throw new PulsoError("validation", "No se puede usar esa dirección", {
					field: "url",
					reason: "refused",
				});
			}
			throw new PulsoError("validation", e.message, {
				field: "url",
				reason: e.reason,
			});
		}
	};
}
