// The demo page's start-up: the Service Worker that serves the API must control
// the page before the web app makes its first request. Then the app mounts,
// unchanged. One tab at a time: a second one says so instead.
import type { Text } from "@cactusdeck/pulso-shared";
import { PRODUCT } from "../../../scripts/product.mjs";
import { type FromWorker, isFromWorker, type ToWorker } from "./messages";

const TEXTS = {
	otherTab: {
		es: "La demo está abierta en otra pestaña. Ciérrala para usarla aquí.",
		en: "The demo is open in another tab. Close it to use the demo here.",
	},
	inMemory: {
		es: "Tus cambios se perderán al cerrar: este navegador no guarda la demo.",
		en: "Your changes will be lost when you close: this browser does not keep the demo.",
	},
	noWorker: {
		es: "Este navegador no permite la demo aquí (¿ventana privada o datos del sitio bloqueados?).",
		en: "This browser does not allow the demo here (a private window, or site data blocked?).",
	},
} satisfies Record<string, Text>;

const language = (): "es" | "en" =>
	navigator.languages.some((l) => l.toLowerCase().startsWith("es")) &&
	!navigator.languages[0]?.toLowerCase().startsWith("en")
		? "es"
		: "en";

/** A line on the page, in the visitor's language, outside the app's root. */
function say(text: Text, role: "status" | "alert"): HTMLElement {
	const line = document.createElement("p");
	line.className = "demo-notice";
	line.setAttribute("role", role);
	line.textContent = text[language()];
	document.body.prepend(line);
	return line;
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
		container.controller?.postMessage({ kind: "status" } satisfies ToWorker);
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
		say(TEXTS.noWorker, "alert");
		return;
	}
	let container: ServiceWorkerContainer;
	try {
		container = await controlled();
	} catch {
		say(TEXTS.noWorker, "alert");
		return;
	}
	if (!(await takeTabLock())) {
		say(TEXTS.otherTab, "alert");
		return;
	}
	if (!(await askStatus(container))) say(TEXTS.inMemory, "status");
	linkTheme();
	await import("@cactusdeck/pulso-web/src/main");
}

void start();
