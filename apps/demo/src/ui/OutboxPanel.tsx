// What would have left the installation: the queued mail and the pending
// webhook deliveries, each marked as simulated.
import type { WebhookDeliveryDTO, WebhookDTO } from "@cactusdeck/pulso-shared";
import { useLocale } from "@cactusdeck/pulso-web/src/i18n";
import { useEffect, useState } from "react";
import { MAIL_PATH } from "../paths";
import type { SentMail } from "../sim/mail";
import { currentWorkspace, getJson } from "./api";
import { TEXTS } from "./texts";
import { useText } from "./useText";

/** The lists follow what the visitor does while the panel is open. */
const REFRESH_MS = 2000;

type Hook = { hook: WebhookDTO; deliveries: WebhookDeliveryDTO[] };

function usePolled<T>(load: () => Promise<T>): T | "failed" | null {
	const [value, setValue] = useState<T | "failed" | null>(null);
	useEffect(() => {
		let alive = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const tick = async () => {
			const next = await load().catch(() => "failed" as const);
			if (!alive) return;
			setValue(next);
			timer = setTimeout(tick, REFRESH_MS);
		};
		void tick();
		return () => {
			alive = false;
			clearTimeout(timer);
		};
	}, [load]);
	return value;
}

function useClock() {
	const { locale } = useLocale();
	const format = new Intl.DateTimeFormat(locale, {
		dateStyle: "medium",
		timeStyle: "short",
	});
	return (at: number) => format.format(at);
}

const loadMail = async () =>
	(await getJson<{ items: SentMail[] }>(MAIL_PATH)).items;

export function MailList() {
	const text = useText();
	const time = useClock();
	const items = usePolled(loadMail);
	return (
		<>
			<p className="demo-label">{text(TEXTS.mailSimulated)}</p>
			{items === null ? null : items === "failed" ? (
				<p>{text(TEXTS.failed)}</p>
			) : items.length === 0 ? (
				<p className="demo-muted">{text(TEXTS.mailEmpty)}</p>
			) : (
				<ul className="demo-list">
					{items.map((mail) => (
						<li key={mail.id}>
							<strong>
								{mail.subject ?? text(TEXTS.mailMany, { n: mail.notices })}
							</strong>
							<span>
								{text(TEXTS.mailTo)}: {mail.name} &lt;{mail.email}&gt;
							</span>
							<time className="demo-muted">{time(mail.createdAt)}</time>
						</li>
					))}
				</ul>
			)}
		</>
	);
}

const loadHooks = async (): Promise<Hook[]> => {
	const workspace = await currentWorkspace();
	const hooks = await getJson<WebhookDTO[]>(
		`/api/v1/workspaces/${workspace.id}/webhooks`,
	);
	return Promise.all(
		hooks.map(async (hook) => ({
			hook,
			deliveries: await getJson<WebhookDeliveryDTO[]>(
				`/api/v1/webhooks/${hook.id}/deliveries`,
			),
		})),
	);
};

export function WebhookList() {
	const text = useText();
	const time = useClock();
	const hooks = usePolled(loadHooks);
	return (
		<>
			<p className="demo-label">{text(TEXTS.hooksSimulated)}</p>
			{hooks === null ? null : hooks === "failed" ? (
				<p>{text(TEXTS.failed)}</p>
			) : hooks.length === 0 ? (
				<p className="demo-muted">{text(TEXTS.hooksNone)}</p>
			) : (
				hooks.map(({ hook, deliveries }) => (
					<section key={hook.id}>
						<h3 className="demo-url">{hook.url}</h3>
						{deliveries.length === 0 ? (
							<p className="demo-muted">{text(TEXTS.hooksQuiet)}</p>
						) : (
							<ul className="demo-list">
								{deliveries.map((delivery) => (
									<li key={delivery.id}>
										<strong>{delivery.event}</strong>
										<span>{text(TEXTS.hooksPending)}</span>
										<time className="demo-muted">
											{time(delivery.createdAt)}
										</time>
									</li>
								))}
							</ul>
						)}
					</section>
				))
			)}
		</>
	);
}
