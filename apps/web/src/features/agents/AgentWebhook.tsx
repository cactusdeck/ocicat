import type { AgentDTO } from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useSetAgentWebhook } from "../../api/agents";
import { ApiError } from "../../api/client";
import { type MessageKey, useLocale, useT } from "../../i18n";
import { Button, Field, Input, useToast } from "../../ui";
import { formatDate } from "../common/dates";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { describeError } from "../common/validation";
import styles from "./Agents.module.css";
import { CodeBlock } from "./CodeBlock";

/** The server's refusal codes for an address (`webhooks.ts`), each with its own words. */
const REFUSALS: Record<string, MessageKey> = {
	invalid: "webhook.refused.invalid",
	scheme: "webhook.refused.scheme",
	credentials: "webhook.refused.credentials",
	http: "webhook.refused.http",
	dns: "webhook.refused.dns",
	blocked: "webhook.refused.blocked",
	private: "webhook.refused.private",
	self: "webhook.refused.self",
	refused: "webhook.refused.refused",
};

/** The interface's words for a refused address or mark; `null` for anything else. */
function refusalKey(e: unknown): MessageKey | null {
	if (!(e instanceof ApiError)) return null;
	if (e.code === "forbidden" && e.details?.field === "allowPrivate")
		return "webhook.refused.mark";
	const reason = e.details?.reason;
	if (e.code !== "validation" || typeof reason !== "string") return null;
	return REFUSALS[reason] ?? null;
}

/** The agent's wake-up webhook: address, "local network", secret (shown once) and last delivery. */
export function AgentWebhook({
	workspaceId,
	agent,
}: {
	workspaceId: string;
	agent: AgentDTO;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const save = useSetAgentWebhook(workspaceId, agent.id);
	const hook = agent.webhook;
	const [url, setUrl] = useState(hook?.url ?? "");
	const [local, setLocal] = useState(hook?.allowPrivate ?? false);
	const [error, setError] = useState<string | null>(null);
	const [invalid, setInvalid] = useState<string | undefined>();
	// The secret lives only here until the admin says they copied it: never in the query cache.
	const [secret, setSecret] = useState<string | null>(null);

	async function send(
		input: Parameters<typeof save.mutateAsync>[0],
		done: string,
	) {
		setError(null);
		setInvalid(undefined);
		try {
			const result = await save.mutateAsync(input);
			if (result.secret) setSecret(result.secret);
			save.reset();
			toast.show({ title: done, tone: "success" });
			return result;
		} catch (e) {
			const refused = refusalKey(e);
			if (refused === "webhook.refused.mark") {
				setError(t(refused));
				return null;
			}
			if (refused) {
				setInvalid(t(refused));
				return null;
			}
			const described = describeError(e, { fields: ["url"] });
			if (described.field) setInvalid(described.field.message);
			else setError(described.form ?? t("errors.generic"));
			return null;
		}
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const trimmed = url.trim();
		if (trimmed === "") {
			setInvalid(t("validation.required"));
			return;
		}
		void send({ url: trimmed, allowPrivate: local }, t("webhook.saved"));
	}

	async function remove() {
		const result = await send({ url: null }, t("webhook.removed"));
		if (result) {
			setUrl("");
			setLocal(false);
		}
	}

	const when = (ms: number | null) => (ms ? formatDate(ms, locale) : "");
	const status = !hook
		? null
		: hook.lastStatus === null
			? t("webhook.status.none")
			: hook.lastStatus === 0
				? t("webhook.status.noAnswer", { date: when(hook.lastAt) })
				: hook.lastStatus >= 200 && hook.lastStatus < 300
					? t("webhook.status.ok", {
							status: hook.lastStatus,
							date: when(hook.lastAt),
						})
					: t("webhook.status.error", {
							status: hook.lastStatus,
							date: when(hook.lastAt),
						});

	return (
		<div className={styles.form}>
			{secret ? (
				<div className={styles.fresh} role="status">
					<p className={styles.freshTitle}>{t("webhook.secret.title")}</p>
					<p className={styles.note}>{t("webhook.secret.help")}</p>
					<CodeBlock
						text={secret}
						copyLabel={t("webhook.secret.copy")}
						focusCopy
					/>
					<div>
						<Button onClick={() => setSecret(null)}>
							{t("webhook.secret.dismiss")}
						</Button>
					</div>
				</div>
			) : null}
			<form className={styles.form} onSubmit={submit} noValidate>
				<FormError message={error} />
				<Field label={t("webhook.url")} error={invalid}>
					<Input
						value={url}
						type="url"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						maxLength={2000}
						placeholder={t("webhook.urlPlaceholder")}
						onChange={(e) => setUrl(e.target.value)}
					/>
				</Field>
				<label className={styles.choice}>
					<input
						type="checkbox"
						checked={local}
						onChange={(e) => setLocal(e.target.checked)}
					/>
					<span>
						{t("webhook.local")}
						<small>{t("webhook.localHelp")}</small>
					</span>
				</label>
				<div className={styles.actions}>
					<Button type="submit" variant="primary" loading={save.isPending}>
						{t("webhook.save")}
					</Button>
					{hook ? (
						<>
							<Button
								onClick={() =>
									void send(
										{ url: hook.url, rotateSecret: true },
										t("webhook.saved"),
									)
								}
							>
								{t("webhook.rotate")}
							</Button>
							<Button variant="ghost" onClick={remove}>
								{t("webhook.remove")}
							</Button>
						</>
					) : null}
				</div>
			</form>
			{hook ? (
				<>
					<p className={styles.note}>{status}</p>
					{hook.paused === "failures" ? (
						<div className={styles.actions}>
							<Notice>{t("webhook.pausedFailures")}</Notice>
							<Button
								onClick={() =>
									void send(
										{ url: hook.url, resume: true },
										t("webhook.resumed"),
									)
								}
							>
								{t("webhook.resume")}
							</Button>
						</div>
					) : null}
					{hook.paused === "secret" ? (
						<Notice>{t("webhook.pausedSecret")}</Notice>
					) : null}
				</>
			) : null}
		</div>
	);
}
