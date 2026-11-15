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
} from "@cactusdeck/pulso-core";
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

export class TargetRefused extends Error {}

export type Lookup = (host: string) => Promise<string[]>;
/** Is this address and port the server itself (so a webhook would call back into Pulso)? */
export type IsSelf = (address: string, port: number, host: string) => boolean;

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
	opts: { allowPrivate: boolean; lookup?: Lookup; isSelf: IsSelf },
): Promise<WebhookTarget> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new TargetRefused("La dirección del webhook no es válida");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new TargetRefused("Solo se admiten direcciones http o https");
	if (url.username !== "" || url.password !== "")
		throw new TargetRefused("La dirección no puede llevar usuario ni clave");
	if (url.protocol === "http:" && !opts.allowPrivate)
		throw new TargetRefused(
			"Una dirección http solo se admite en una red local marcada",
		);
	const host = url.hostname;
	const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
	let addresses: string[];
	if (parseAddress(host)) {
		addresses = [host];
	} else {
		try {
			addresses = await (opts.lookup ?? defaultLookup)(host);
		} catch {
			throw new TargetRefused("No se pudo resolver el nombre del servidor");
		}
	}
	if (addresses.length === 0)
		throw new TargetRefused("El nombre del servidor no tiene dirección");
	for (const address of addresses) {
		const why = verdict(address, opts.allowPrivate);
		if (why === "blocked")
			throw new TargetRefused(
				"Esa dirección no está permitida (enlace local, metadatos, multidifusión o reservada)",
			);
		if (why === "private")
			throw new TargetRefused(
				"Es una dirección de red privada: márcala como red local para usarla",
			);
		if (opts.isSelf(address, port, host))
			throw new TargetRefused("Esa dirección es el propio servidor de Pulso");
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

/** The server itself: its own interface addresses on its own port, or the public URL's host and port. */
export function selfGuard(config: Pick<Config, "port" | "publicUrl">): IsSelf {
	const pub = new URL(config.publicUrl);
	const pubPort = Number(pub.port) || (pub.protocol === "https:" ? 443 : 80);
	return (address, port, host) => {
		if (host === pub.hostname && port === pubPort) return true;
		if (port !== config.port) return false;
		const k = key(address);
		if (k === null) return false;
		const own = Object.values(networkInterfaces())
			.flat()
			.some((i) => i && key(i.address) === k);
		return own || k.startsWith("127.");
	};
}

const post: WebhookPost = (target, request) =>
	new Promise((resolve, reject) => {
		const secure = target.url.protocol === "https:";
		const req = (secure ? https : http).request(
			{
				hostname: target.url.hostname.replace(/^\[|\]$/g, ""),
				port: target.port,
				path: `${target.url.pathname}${target.url.search}`,
				method: "POST",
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
	const send = options.post ?? post;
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
			// Another key (a restored database without `secret.key`): only rotating helps.
			await pauseWebhook(ctx, d.userId, "secret");
			log(
				`Webhook del agente ${d.userId} pausado: el secreto no se puede leer con la clave de esta instalación; rota el secreto`,
			);
			return;
		}
		const now = ctx.now();
		let status: number | null = null;
		try {
			const target = await checkTarget(d.url, {
				allowPrivate: d.allowPrivate,
				isSelf: options.isSelf,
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
				timeoutMs,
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
