// Replaces the web app's `realtime/client.ts` in the demo (vite.config.ts):
// the same client, whose WebSocket is a stand-in that talks to the demo's
// Service Worker with `postMessage`, where the real live hub runs.
import {
	createRealtimeClient as createWebRealtimeClient,
	type RealtimeClientOptions,
} from "@cactusdeck/pulso-web/src/realtime/client";
import { type FromWorker, isFromWorker, type ToWorker } from "./messages";

export * from "@cactusdeck/pulso-web/src/realtime/client";

/** How often an open connection asks whether the worker still knows it. */
const CHECK_MS = 20_000;

const sockets = new Map<string, WorkerSocket>();

function post(message: ToWorker): boolean {
	const worker = navigator.serviceWorker?.controller;
	if (!worker) return false;
	worker.postMessage(message);
	return true;
}

let listening = false;
function listen(): void {
	if (listening || !navigator.serviceWorker) return;
	listening = true;
	navigator.serviceWorker.addEventListener("message", (event) => {
		const data: unknown = event.data;
		if (!isFromWorker(data) || !("id" in data)) return;
		sockets.get(data.id)?.receive(data);
	});
}

/** The part of a WebSocket the web app's live client uses. */
class WorkerSocket {
	readonly id = crypto.randomUUID();
	readyState = 0;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onclose: ((event: { code: number; reason: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	private readonly check: ReturnType<typeof setInterval>;

	constructor() {
		listen();
		sockets.set(this.id, this);
		this.check = setInterval(
			() => post({ kind: "live-check", id: this.id }),
			CHECK_MS,
		);
		if (!post({ kind: "live-open", id: this.id }))
			queueMicrotask(() => this.finish(1006, ""));
	}

	receive(message: FromWorker): void {
		if (message.kind === "live-closed") {
			this.finish(message.code, message.reason);
			return;
		}
		if (this.readyState === 0) {
			this.readyState = 1;
			this.onopen?.();
		}
		if (message.kind === "live-message")
			this.onmessage?.({ data: message.data });
	}

	send(data: string): void {
		if (this.readyState === 1) post({ kind: "live-send", id: this.id, data });
	}

	close(): void {
		if (this.readyState >= 2) return;
		post({ kind: "live-close", id: this.id });
		this.finish(1000, "");
	}

	private finish(code: number, reason: string): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		clearInterval(this.check);
		sockets.delete(this.id);
		this.onclose?.({ code, reason });
	}
}

export function createRealtimeClient(opts: RealtimeClientOptions) {
	return createWebRealtimeClient({
		...opts,
		socket: opts.socket ?? (() => new WorkerSocket() as unknown as WebSocket),
	});
}
