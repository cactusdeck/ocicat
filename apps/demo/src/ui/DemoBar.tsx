// The bar that stays on screen: what this is, the simulations, the language,
// back to the sample data, and where to get the real thing.
import type { Locale } from "@cactusdeck/pulso-shared";
import {
	activateLocale,
	useLocale,
	useT,
} from "@cactusdeck/pulso-web/src/i18n";
import { Button, ButtonLink } from "@cactusdeck/pulso-web/src/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PRODUCT } from "../../../../scripts/product.mjs";
import { rememberLanguage } from "../lang";
import { isFromWorker } from "../messages";
import { RESET_PATH } from "../paths";
import { AgentPanel } from "./AgentPanel";
import { send } from "./api";
import { MailList, WebhookList } from "./OutboxPanel";
import { TeammateButton } from "./TeammateButton";
import { TEXTS } from "./texts";
import { useText } from "./useText";

type PanelName = "agent" | "mail" | "webhooks";

const PANELS = {
	agent: { button: TEXTS.agent, title: TEXTS.agentTitle, body: AgentPanel },
	mail: { button: TEXTS.mail, title: TEXTS.mail, body: MailList },
	webhooks: {
		button: TEXTS.webhooks,
		title: TEXTS.webhooks,
		body: WebhookList,
	},
} as const;

/** The worker says when the browser stops keeping the demo (a full quota). */
function useStorageLost(): boolean {
	const [lost, setLost] = useState(false);
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const data: unknown = event.data;
			if (isFromWorker(data) && data.kind === "status" && !data.persistent)
				setLost(true);
		};
		navigator.serviceWorker.addEventListener("message", onMessage);
		return () =>
			navigator.serviceWorker.removeEventListener("message", onMessage);
	}, []);
	return lost;
}

/**
 * The app's address, followed without touching its router: every navigation of
 * it changes the page.
 */
function usePathname(): string {
	return useSyncExternalStore(
		(changed) => {
			const observer = new MutationObserver(changed);
			observer.observe(document.body, { childList: true, subtree: true });
			addEventListener("popstate", changed);
			return () => {
				observer.disconnect();
				removeEventListener("popstate", changed);
			};
		},
		() => location.pathname,
	);
}

/** The app's page for webhooks reads as on a real installation: the bar says otherwise. */
const WEBHOOKS_PAGE = /\/settings\/integrations\/webhooks\/?$/;

/** The app leaves room for the bar, whatever height it wraps to. */
function useBarHeight() {
	const bar = useRef<HTMLElement>(null);
	useEffect(() => {
		const element = bar.current;
		if (!element) return;
		let frame = 0;
		// Written on the next frame: inside the callback it resizes the page
		// under other observers, and WebKit reports a ResizeObserver loop.
		const observer = new ResizeObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() =>
				document.documentElement.style.setProperty(
					"--demo-bar-h",
					`${element.offsetHeight}px`,
				),
			);
		});
		observer.observe(element);
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	}, []);
	return bar;
}

async function changeLanguage(language: Locale): Promise<void> {
	await send("PATCH", "/api/v1/auth/me", { locale: language });
	rememberLanguage(language);
	await activateLocale(language);
	// What the app already fetched (and the server's texts) are in the other one.
	location.reload();
}

export function DemoBar({ persistent }: { persistent: boolean }) {
	const t = useT();
	const text = useText();
	const { locale } = useLocale();
	const lost = useStorageLost();
	const bar = useBarHeight();
	const pathname = usePathname();
	const [open, setOpen] = useState<PanelName | null>(null);
	const [resetting, setResetting] = useState(false);
	const opener = useRef<HTMLElement | null>(null);
	const heading = useRef<HTMLHeadingElement>(null);

	useEffect(() => {
		document.documentElement.toggleAttribute("data-demo-panel", open !== null);
		if (open) heading.current?.focus();
	}, [open]);

	const close = () => {
		setOpen(null);
		opener.current?.focus();
	};

	// Escape closes the panel wherever the focus is, unless something of the
	// app (a dialog, a menu) took the key for itself.
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			setOpen(null);
			opener.current?.focus();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open]);

	const reset = async () => {
		if (!window.confirm(text(TEXTS.resetConfirm))) return;
		setResetting(true);
		try {
			await send("POST", RESET_PATH, { language: locale });
			rememberLanguage(locale);
			location.assign("/");
		} catch {
			setResetting(false);
			window.alert(text(TEXTS.failed));
		}
	};

	const Body = open ? PANELS[open].body : null;
	return (
		<>
			{open && Body ? (
				<aside className="demo-panel" aria-labelledby="demo-panel-title">
					<header>
						<h2 id="demo-panel-title" ref={heading} tabIndex={-1}>
							{text(PANELS[open].title)}
						</h2>
						<Button size="sm" variant="ghost" onClick={close}>
							{text(TEXTS.close)}
						</Button>
					</header>
					{/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region is reachable with the keyboard */}
					<section className="demo-panel-body" tabIndex={0}>
						<Body />
					</section>
				</aside>
			) : null}
			<section className="demo-bar" ref={bar} aria-label={text(TEXTS.region)}>
				{WEBHOOKS_PAGE.test(pathname) ? (
					<p className="demo-label demo-page-note" role="note">
						{text(TEXTS.hooksPage)}
					</p>
				) : null}
				<p className="demo-what">
					<strong>{text(TEXTS.badge)}</strong>
					<span>{text(TEXTS.lives)}</span>
				</p>
				{!persistent || lost ? (
					<p className="demo-label" role="status">
						{text(TEXTS.lost)}
					</p>
				) : null}
				<div className="demo-actions">
					{(Object.keys(PANELS) as PanelName[]).map((name) => (
						<Button
							key={name}
							size="sm"
							variant="ghost"
							aria-expanded={open === name}
							onClick={(event) => {
								opener.current = event.currentTarget;
								setOpen(open === name ? null : name);
							}}
						>
							{text(PANELS[name].button)}
						</Button>
					))}
					<TeammateButton />
				</div>
				<div className="demo-actions demo-end">
					<select
						aria-label={text(TEXTS.language)}
						value={locale}
						onChange={(event) =>
							void changeLanguage(event.target.value as Locale).catch(() =>
								window.alert(text(TEXTS.failed)),
							)
						}
					>
						<option value="es" lang="es">
							{t("locale.es")}
						</option>
						<option value="en" lang="en">
							{t("locale.en")}
						</option>
					</select>
					<Button size="sm" variant="ghost" loading={resetting} onClick={reset}>
						{text(TEXTS.reset)}
					</Button>
					<ButtonLink size="sm" variant="primary" href={PRODUCT.page}>
						{text(TEXTS.install)} <span aria-hidden="true">↗</span>
					</ButtonLink>
				</div>
			</section>
		</>
	);
}
