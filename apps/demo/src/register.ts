// The demo page's start-up: the Service Worker that serves the API must control
// the page before the web app makes its first request. Then the app mounts,
// unchanged. One tab at a time: a second one says so instead.
import type { Text } from "@cactusdeck/pulso-shared";
import { PRODUCT } from "../../../scripts/product.mjs";
import { demoLanguage as language } from "./lang";
import { type FromWorker, isFromWorker, type ToWorker } from "./messages";

const TEXTS = {
	otherTab: {
		es: "La demo está abierta en otra pestaña. Ciérrala para usarla aquí.",
		en: "The demo is open in another tab. Close it to use the demo here.",
	},
	noWorker: {
		es: "Este navegador no permite la demo aquí (¿ventana privada o datos del sitio bloqueados?).",
		en: "This browser does not allow the demo here (a private window, or site data blocked?).",
	},
	product: {
		es: `Conoce ${PRODUCT.name}`,
		en: `See ${PRODUCT.name}`,
	},
} satisfies Record<string, Text>;

/** How long the worker may take to control a first visit before the page gives up. */
const WORKER_DEADLINE_MS = 10_000;

/** A line on the page, in the visitor's language, outside the app's root. */
function say(text: Text): HTMLElement {
	const line = document.createElement("p");
	line.className = "demo-notice";
	line.setAttribute("role", "alert");
	line.textContent = text[language()];
	document.body.prepend(line);
	return line;
}

/** The demo cannot run here: say so, with the product's page instead of a dead end. */
function cannotRun(): void {
	const line = say(TEXTS.noWorker);
	const link = document.createElement("a");
	link.href = PRODUCT.page;
	link.textContent = TEXTS.product[language()];
	line.append(" ", link);
}

/** `work`, or null once `ms` have passed without it. */
function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
	return Promise.race([
		work,
		new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
	]);
}

/** The file name a download answer gives (`filename*` first), or `fallback`. */
function fileNameOf(disposition: string | null, fallback: string): string {
	const extended = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "");
	if (extended?.[1]) return decodeURIComponent(extended[1]);
	const plain = /filename="?([^";]+)"?/i.exec(disposition ?? "");
	return plain?.[1] ?? fallback;
}

/**
 * The app's download links to the API ("Download JSON") are fetched here and
 * saved from memory: a browser may send a download straight to the network,
 * past the worker, where the site only has index.html.
 */
function downloadThroughWorker(): void {
	document.addEventListener(
		"click",
		(event) => {
			const link = (event.target as Element | null)?.closest?.("a[download]");
			if (!(link instanceof HTMLAnchorElement)) return;
			const url = new URL(link.href, location.href);
			if (
				url.origin !== location.origin ||
				!url.pathname.startsWith("/api/v1/")
			)
				return;
			event.preventDefault();
			void fetch(url).then(async (res) => {
				if (!res.ok) return;
				const name = fileNameOf(
					res.headers.get("content-disposition"),
					url.pathname.split("/").pop() ?? "download",
				);
				const href = URL.createObjectURL(await res.blob());
				const save = document.createElement("a");
				save.href = href;
				save.download = name;
				document.body.append(save);
				save.click();
				save.remove();
				setTimeout(() => URL.revokeObjectURL(href), 60_000);
			});
		},
		true,
	);
}

/** Resolves once a worker controls this page (the first visit, a hard reload). */
async function controlled(): Promise<ServiceWorkerContainer> {
	const container = navigator.serviceWorker;
	const registration = await container.register("/sw.js", { scope: "/" });
	if (container.controller) return container;
	await new Promise<void>((resolve) => {
		container.addEventListener("controllerchange", () => resolve(), {
			once: true,
		});
		// A hard reload bypasses the worker: ask the active one to take the page.
		void container.ready.then((ready) =>
			(ready.active ?? registration.active)?.postMessage({
				kind: "claim",
			} satisfies ToWorker),
		);
	});
	return container;
}

/** Holds the demo's tab lock while this page lives; false when another tab holds it. */
function takeTabLock(): Promise<boolean> {
	if (!navigator.locks) return Promise.resolve(true);
	return new Promise((resolve) => {
		void navigator.locks.request(
			`${PRODUCT.slug}-demo-tab`,
			{ ifAvailable: true },
			(lock) => {
				resolve(lock !== null);
				// Held until the page goes away.
				return lock ? new Promise<never>(() => {}) : undefined;
			},
		);
	});
}

function askStatus(container: ServiceWorkerContainer): Promise<boolean> {
	return new Promise((resolve) => {
		const onMessage = (event: MessageEvent) => {
			const data: unknown = event.data;
			if (!isFromWorker(data) || data.kind !== "status") return;
			container.removeEventListener("message", onMessage);
			resolve((data as Extract<FromWorker, { kind: "status" }>).persistent);
		};
		container.addEventListener("message", onMessage);
		container.controller?.postMessage({
			kind: "status",
			language: language(),
		} satisfies ToWorker);
	});
}

/** The installation's colors come from the worker, once it serves them. */
function linkTheme(): void {
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = "/theme.css";
	document.head.append(link);
}

async function start(): Promise<void> {
	if (!("serviceWorker" in navigator)) {
		cannotRun();
		return;
	}
	// A worker that never takes the page (its script fails, the browser blocks
	// it) must not leave the page blank.
	const container = await within(
		controlled().catch(() => null),
		WORKER_DEADLINE_MS,
	);
	if (!container) {
		cannotRun();
		return;
	}
	if (!(await takeTabLock())) {
		say(TEXTS.otherTab);
		return;
	}
	const persistent = await askStatus(container);
	linkTheme();
	downloadThroughWorker();
	await import("@cactusdeck/pulso-web/src/main");
	const { mountDemoUi } = await import("./ui/mount");
	mountDemoUi({ persistent });
}

void start();
