import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { networkInterfaces } from "node:os";
import {
	type AddressClass,
	buildWebhookBody,
	type Ctx,
	classifyAddress,
	type DeliveryResult,
	type DueDelivery,
	type DueEventDelivery,
	listDueDeliveries,
	listDueEventDeliveriesOf,
	listDueEventWebhooks,
	loadPendingEventDelivery,
	parseAddress,
	pauseAllWebhooks,
	pauseWebhook,
	pauseWorkspaceWebhook,
	recordDeliveryResult,
	recordEventDeliveryResult,
	WEBHOOK_BATCH,
	type WebhookAddressCheck,
	webhookDeliveryById,
} from "@cactusdeck/pulso-core";
import {
	DEFAULT_APP_NAME,
	PulsoError,
	type Text,
	type WebhookDeliveryDTO,
} from "@cactusdeck/pulso-shared";
import type { Config } from "./config";

/**
 * Webhooks, the sending side. Core queues two kinds of rows: agent wake-ups
 * (`webhook_deliveries`, body stored, references only) and workspace webhook
 * events (`webhook_event_deliveries`, body built at send time by
 * `buildWebhookBody` with the creator's permissions). This loop posts both,
 * signed, and records what came back (core decides retries and the pause).
 * Delivery is at least once: a crash between the POST and the record sends it
 * again with the same `Pulso-Delivery` id, so the receiver can drop duplicates.
 *
 * Nothing here logs a URL, a secret or a signature.
 */

/** The loop looks for due deliveries this often (retries are due times in the table, not timers). */
export const DELIVERY_EVERY_MS = 15_000;
export const POST_TIMEOUT_MS = 5_000;
/**
 * A pass keeps sending workspace deliveries while any is due, but starts no
 * new post after this long (a post already started ends within its timeout).
 */
export const PASS_BUDGET_MS = 10_000;
/** Workspace posts in flight at once, for the whole installation. */
export const EVENT_SENDS = 8;
/** Workspace posts in flight at once to one webhook. */
export const PER_WEBHOOK_SENDS = 2;

/**
 * `n` slots handed out in the order they were asked for: a lane that gives
 * one back and asks again waits behind the others (round-robin).
 */
function turns(n: number) {
	let free = n;
	const waiting: (() => void)[] = [];
	return {
		take(): Promise<void> {
			if (free > 0) {
				free--;
				return Promise.resolve();
			}
			return new Promise((resolve) => waiting.push(resolve));
		},
		give(): void {
			const next = waiting.shift();
			if (next) next();
			else free++;
		},
	};
}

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
		/** What a person reads; `message` is its English side. */
		readonly text: Text,
		/**
		 * The refusal tells something about the server's own network: how a
		 * name resolves (or that it does not), that an address is private or
		 * blocked, or that a private address is the server itself.
		 */
		readonly internal = false,
	) {
		super(text.en);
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

/** Lower case and no trailing dot: `Ocicat.Example.com.` is `ocicat.example.com`. */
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
		/** What the app is called, for the refusal that names it ("Pulso" by default). */
		appName?: () => string;
	},
): Promise<WebhookTarget> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new TargetRefused("invalid", {
			es: "La dirección del webhook no es válida",
			en: "The webhook address is not valid",
		});
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new TargetRefused("scheme", {
			es: "Solo se admiten direcciones http o https",
			en: "Only http or https addresses are accepted",
		});
	if (url.username !== "" || url.password !== "")
		throw new TargetRefused("credentials", {
			es: "La dirección no puede llevar usuario ni clave",
			en: "The address cannot carry a user name or password",
		});
	if (url.protocol === "http:" && !opts.allowPrivate)
		throw new TargetRefused("http", {
			es: "Una dirección http solo se admite marcada como red local; usa https o marca «Red local»",
			en: "An http address is only accepted when marked as local network; use https or mark “Local network”",
		});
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
				{
					es: "No se pudo resolver el nombre del servidor (o tardó demasiado)",
					en: "The server name could not be resolved (or took too long)",
				},
				true,
			);
		}
	}
	if (addresses.length === 0)
		throw new TargetRefused(
			"dns",
			{
				es: "El nombre del servidor no tiene dirección",
				en: "The server name has no address",
			},
			true,
		);
	for (const address of addresses) {
		const why = verdict(address, opts.allowPrivate);
		if (why === "blocked")
			throw new TargetRefused(
				"blocked",
				{
					es: "Esa dirección no está permitida (enlace local, metadatos, multidifusión, documentación o reservada)",
					en: "That address is not allowed (link-local, metadata, multicast, documentation or reserved)",
				},
				true,
			);
		// Before "private": behind a proxy the public host may resolve to a
		// private or loopback address, and "it is Pulso" is the useful answer.
		if (await opts.isSelf(address, port, host))
			throw new TargetRefused(
				"self",
				{
					es: `Esa dirección es el propio servidor de ${opts.appName?.() ?? DEFAULT_APP_NAME}`,
					en: `That address is ${opts.appName?.() ?? DEFAULT_APP_NAME}'s own server`,
				},
				classifyAddress(address) !== "public",
			);
		if (why === "private")
			throw new TargetRefused(
				"private",
				{
					es: "Es una dirección de red privada: márcala como red local para usarla",
					en: "It is a private network address: mark it as local network to use it",
				},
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
	/** Longest a pass keeps starting workspace posts (defaults to `PASS_BUDGET_MS`). */
	passBudgetMs?: number;
	/** One line of operational news (never a URL or a secret); defaults to `ctx.log.warn`. */
	log?: (line: string) => void;
}

export interface WebhookRunner {
	/**
	 * Sends what is due now (one pass; a pass already running makes this a
	 * no-op): one batch of agent wake-ups, and workspace deliveries until none
	 * is due or the pass's budget is spent. Resolves with how many were attempted.
	 */
	tick(): Promise<number>;
	/**
	 * Sends one pending workspace delivery now, once, paused webhook or not
	 * ("Probar", "Reenviar"), and resolves with its history row. A failure is
	 * final (no retry). `not_found` when the row is gone or already finished.
	 */
	deliverNow(deliveryId: string): Promise<WebhookDeliveryDTO>;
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
	const passBudgetMs = options.passBudgetMs ?? PASS_BUDGET_MS;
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
					`Webhook of agent ${d.userId} paused: the secret cannot be read with the key of this installation; rotate the secret`,
				);
			return;
		}
		const { status } = await postSigned(
			d.url,
			d.allowPrivate,
			{ "ocicat-delivery": d.id },
			secret,
			d.body,
		);
		const result: DeliveryResult =
			status !== null && status >= 200 && status < 300
				? { ok: true, status }
				: { ok: false, status };
		const outcome = await recordDeliveryResult(ctx, d.id, ctx.now(), result);
		if (outcome?.paused)
			log(
				`Webhook of agent ${d.userId} paused: 10 failures in a row; check the address and resume it`,
			);
	}

	/** Posts one signed body to a checked address; `null` status when nothing answered. */
	async function postSigned(
		url: string,
		allowPrivate: boolean,
		headers: Record<string, string>,
		secret: string,
		body: string,
	): Promise<{ status: number | null; durationMs: number }> {
		const started = Date.now();
		let status: number | null = null;
		try {
			// One deadline for the whole attempt: resolving the name and the POST.
			const target = await checkTarget(url, {
				allowPrivate,
				isSelf: options.isSelf,
				timeoutMs,
				...(options.lookup ? { lookup: options.lookup } : {}),
			});
			const res = await send(target, {
				headers: {
					"content-type": "application/json",
					"user-agent": "Ocicat-Webhook",
					...headers,
					"ocicat-signature": signBody(
						secret,
						Math.floor(ctx.now() / 1000),
						body,
					),
				},
				body,
				timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)),
			});
			status = res.status;
		} catch {
			status = null;
		}
		return { status, durationMs: Date.now() - started };
	}

	/**
	 * One workspace delivery: body built now (or skipped), signed, posted,
	 * recorded. `false` when its webhook is paused now (nothing more to send to it).
	 */
	async function deliverEvent(
		d: DueEventDelivery,
		final: boolean,
	): Promise<boolean> {
		const row = d.delivery;
		let secret: string;
		try {
			secret = await ctx.secrets.decrypt(d.secretEnc);
		} catch {
			if (await pauseWorkspaceWebhook(ctx, row.webhookId, "secret"))
				log(
					`Webhook ${row.webhookId} of workspace ${row.workspaceId} paused: the secret cannot be read with the key of this installation; rotate the secret`,
				);
			if (final)
				await recordEventDeliveryResult(
					ctx,
					row.id,
					ctx.now(),
					{ ok: false, status: null },
					{ durationMs: null, final },
				);
			return false;
		}
		const body = await buildWebhookBody(ctx, row);
		if (body === null) {
			await recordEventDeliveryResult(
				ctx,
				row.id,
				ctx.now(),
				{ skipped: true },
				{ durationMs: null },
			);
			return true;
		}
		const sent = await postSigned(
			d.url,
			d.allowPrivate,
			{ "ocicat-delivery": row.id, "ocicat-event": row.event },
			secret,
			JSON.stringify(body),
		);
		const result: DeliveryResult =
			sent.status !== null && sent.status >= 200 && sent.status < 300
				? { ok: true, status: sent.status }
				: { ok: false, status: sent.status };
		const outcome = await recordEventDeliveryResult(
			ctx,
			row.id,
			ctx.now(),
			result,
			{ durationMs: sent.durationMs, final },
		);
		if (outcome?.paused)
			log(
				`Webhook ${row.webhookId} of workspace ${row.workspaceId} paused: 10 failures in a row; check the address and resume it`,
			);
		return !outcome?.paused;
	}

	/**
	 * Workspace deliveries, drained until none is due or the pass's time budget
	 * is spent: one lane per webhook (at most `PER_WEBHOOK_SENDS` posts in
	 * flight each) sharing `EVENT_SENDS` slots handed out in turn, so a webhook
	 * with thousands waiting (or a slow receiver) cannot hold back the others.
	 */
	async function drainEvents(): Promise<number> {
		const deadline = Date.now() + passBudgetMs;
		const open = () => !stopped && Date.now() < deadline;
		const slots = turns(EVENT_SENDS);
		const seen = new Set<string>();
		let attempted = 0;
		let complained = false;
		/** One line per pass: a database that refuses would otherwise log every row. */
		const complain = () => {
			if (!complained) log("Unexpected failure while delivering a webhook");
			complained = true;
		};

		async function lane(webhookId: string): Promise<void> {
			const queue: DueEventDelivery[] = [];
			let refill: Promise<void> | null = null;
			let done = false;
			async function next(): Promise<DueEventDelivery | null> {
				while (!done && open()) {
					const d = queue.shift();
					if (d) return d;
					refill ??= listDueEventDeliveriesOf(
						ctx,
						webhookId,
						ctx.now(),
						WEBHOOK_BATCH + PER_WEBHOOK_SENDS,
					)
						.then((rows) => {
							// Rows in flight are still pending: never take one twice.
							const fresh = rows.filter((r) => !seen.has(r.delivery.id));
							for (const r of fresh) seen.add(r.delivery.id);
							if (fresh.length === 0) done = true;
							queue.push(...fresh);
						})
						.catch(() => {
							done = true;
							complain();
						})
						.finally(() => {
							refill = null;
						});
					await refill;
				}
				return null;
			}
			async function sender(): Promise<void> {
				for (;;) {
					const d = await next();
					if (!d) return;
					await slots.take();
					try {
						if (!open() || done) return;
						attempted++;
						if (!(await deliverEvent(d, false))) done = true;
					} catch {
						done = true;
						complain();
					} finally {
						slots.give();
					}
				}
			}
			await Promise.all(
				Array.from({ length: PER_WEBHOOK_SENDS }, () => sender()),
			);
		}

		const hooks = await listDueEventWebhooks(ctx, ctx.now());
		await Promise.all(hooks.map((id) => lane(id)));
		return attempted;
	}

	async function pass(): Promise<number> {
		const due = await listDueDeliveries(ctx, ctx.now());
		const [, events] = await Promise.all([
			Promise.all(
				due.map((d) =>
					deliver(d).catch(() => {
						log("Unexpected failure while delivering a webhook");
					}),
				),
			),
			drainEvents(),
		]);
		return due.length + events;
	}

	async function deliverNow(deliveryId: string): Promise<WebhookDeliveryDTO> {
		const d = await loadPendingEventDelivery(ctx, deliveryId);
		if (!d)
			throw new PulsoError("not_found", {
				es: "No encontramos esa entrega",
				en: "We could not find that delivery",
			});
		await deliverEvent(d, true);
		const dto = await webhookDeliveryById(ctx, deliveryId);
		if (!dto)
			throw new PulsoError("not_found", {
				es: "No encontramos esa entrega",
				en: "We could not find that delivery",
			});
		return dto;
	}

	function tick(): Promise<number> {
		if (stopped || running) return Promise.resolve(0);
		const current = pass()
			.catch(() => {
				log("The webhook queue could not be read");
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
		deliverNow,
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
			`A new key (secret.key) was created but ${paused} webhook(s) are encrypted with another one: they are paused; rotate the secret of each one. GitHub integrations answer 404 until you rotate their secret and paste it in GitHub. Always back up secret.key together with the database.`,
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
	appName?: () => string;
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
					`Webhook address rejected on save (${who.subject}, the person saving does not administer the installation): ${e.reason}, ${e.message}`,
				);
				throw new PulsoError(
					"validation",
					{
						es: "No se puede usar esa dirección",
						en: "That address cannot be used",
					},
					{
						field: "url",
						reason: "refused",
					},
				);
			}
			throw new PulsoError("validation", e.text, {
				field: "url",
				reason: e.reason,
			});
		}
	};
}
