import {
	type CreatedWebhookDTO,
	isValidWebhookUrl,
	type ProjectDTO,
	WEBHOOK_EVENTS,
	type WebhookDTO,
	type WebhookEvent,
} from "@cactusdeck/pulso-shared";
import {
	type FormEvent,
	type RefObject,
	useEffect,
	useId,
	useState,
} from "react";
import { ApiError } from "../../api/client";
import { useCreateWebhook, useUpdateWebhook } from "../../api/webhooks";
import { type MessageKey, useT } from "../../i18n";
import { Button, Dialog, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import { describeError } from "../common/validation";
import styles from "./Integrations.module.css";

/** The server's refusal codes for an address (`apps/server/src/webhooks.ts`), each with its own words. */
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

/** What each event's checkbox is called and what it means. */
export const EVENT_LABELS: Record<
	WebhookEvent | "ping",
	{ label: MessageKey; help?: MessageKey }
> = {
	"task.created": {
		label: "webhook.event.task.created",
		help: "webhook.event.task.created.help",
	},
	"task.updated": {
		label: "webhook.event.task.updated",
		help: "webhook.event.task.updated.help",
	},
	"task.status_changed": {
		label: "webhook.event.task.status_changed",
		help: "webhook.event.task.status_changed.help",
	},
	"task.deleted": {
		label: "webhook.event.task.deleted",
		help: "webhook.event.task.deleted.help",
	},
	"task.restored": {
		label: "webhook.event.task.restored",
		help: "webhook.event.task.restored.help",
	},
	"comment.created": {
		label: "webhook.event.comment.created",
		help: "webhook.event.comment.created.help",
	},
	ping: { label: "webhook.event.ping" },
};

type Errors = { url?: string; events?: string; projects?: string };

/**
 * Adds a webhook, or changes one: address, events, projects (all, also later ones, or
 * a list) and, for whoever runs the installation, the "local network" mark.
 */
export function WebhookDialog({
	open,
	onOpenChange,
	workspaceId,
	projects,
	hook,
	canMark,
	onCreated,
	onSaved,
	returnFocusTo,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	workspaceId: string;
	projects: ProjectDTO[];
	/** Present: change it. Absent: add a new one. */
	hook?: WebhookDTO | undefined;
	/** Only an installation admin marks an address as a local-network one. */
	canMark: boolean;
	onCreated(created: CreatedWebhookDTO): void;
	onSaved(): void;
	/** Where focus goes on close: the new secret's copy button, or the menu that opened an edit. */
	returnFocusTo?: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const id = useId();
	const create = useCreateWebhook(workspaceId);
	const update = useUpdateWebhook(workspaceId);
	const [url, setUrl] = useState("");
	const [events, setEvents] = useState<WebhookEvent[]>([]);
	const [some, setSome] = useState(false);
	const [picked, setPicked] = useState<string[]>([]);
	const [local, setLocal] = useState(false);
	const [errors, setErrors] = useState<Errors>({});
	const [formError, setFormError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setUrl(hook?.url ?? "");
		setEvents(hook?.events ?? []);
		setSome(Boolean(hook?.projectIds));
		setPicked(hook?.projectIds ?? []);
		setLocal(hook?.allowPrivate ?? false);
		setErrors({});
		setFormError(null);
	}, [open, hook]);

	const toggle = <T,>(list: T[], item: T, on: boolean) =>
		on ? [...list, item] : list.filter((x) => x !== item);

	function refused(e: unknown): Errors | string | null {
		if (!(e instanceof ApiError)) return null;
		if (e.code === "forbidden" && e.details?.field === "allowPrivate")
			return t("webhook.refused.mark");
		const reason = e.details?.reason;
		if (e.code !== "validation" || typeof reason !== "string") return null;
		// Someone who cannot mark an address is not told to mark it.
		if (reason === "http" && !canMark)
			return { url: t("webhooks.refused.https") };
		const key = REFUSALS[reason];
		return key ? { url: t(key) } : null;
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFormError(null);
		const address = url.trim();
		const found: Errors = {};
		if (address === "") found.url = t("validation.required");
		else if (!isValidWebhookUrl(address))
			found.url = t("webhook.refused.invalid");
		if (events.length === 0) found.events = t("webhooks.form.noEvents");
		if (some && picked.length === 0)
			found.projects = t("webhooks.form.noProjects");
		setErrors(found);
		if (Object.keys(found).length > 0) return;
		const input = {
			url: address,
			// In the catalog's order, whatever order they were ticked in.
			events: WEBHOOK_EVENTS.filter((x) => events.includes(x)),
			projectIds: some ? picked : null,
			...(canMark ? { allowPrivate: local } : {}),
		};
		try {
			if (hook) {
				await update.mutateAsync({ id: hook.id, ...input });
				update.reset();
				onSaved();
			} else {
				const made = await create.mutateAsync(input);
				// The answer holds the secret: the page keeps it on screen; the mutation forgets it now.
				create.reset();
				onCreated(made);
			}
			onOpenChange(false);
		} catch (e) {
			const refusal = refused(e);
			if (typeof refusal === "string") return setFormError(refusal);
			if (refusal) return setErrors(refusal);
			const described = describeError(e, {
				fields: ["url", "events", "projectIds"],
			});
			if (described.field) {
				const name = described.field.name;
				setErrors({
					[name === "projectIds" ? "projects" : name]: described.field.message,
				});
			} else setFormError(described.form ?? t("errors.generic"));
		}
	}

	const eventsError = `${id}-events-error`;
	const projectsError = `${id}-projects-error`;
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			title={
				hook ? t("webhooks.form.editTitle") : t("webhooks.form.createTitle")
			}
			description={hook ? undefined : t("webhooks.form.createDescription")}
			footer={
				<>
					<Button onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						type="submit"
						form={`${id}-form`}
						variant="primary"
						loading={create.isPending || update.isPending}
					>
						{hook
							? t("webhooks.form.submitEdit")
							: t("webhooks.form.submitCreate")}
					</Button>
				</>
			}
		>
			<form
				id={`${id}-form`}
				className={styles.form}
				onSubmit={submit}
				noValidate
			>
				<FormError message={formError} />
				<Field
					label={t("webhooks.form.url")}
					hint={
						canMark
							? t("webhooks.form.urlHintLocal")
							: t("webhooks.form.urlHint")
					}
					error={errors.url}
					required
				>
					<Input
						value={url}
						type="url"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						maxLength={2000}
						placeholder={t("webhooks.form.urlPlaceholder")}
						onChange={(e) => setUrl(e.target.value)}
					/>
				</Field>
				{canMark ? (
					<div className={styles.choice}>
						<input
							id={`${id}-local`}
							type="checkbox"
							checked={local}
							aria-describedby={`${id}-local-help`}
							onChange={(e) => setLocal(e.target.checked)}
						/>
						<span className={styles.choiceText}>
							<label htmlFor={`${id}-local`}>{t("webhook.local")}</label>
							<small id={`${id}-local-help`}>{t("webhook.localHelp")}</small>
						</span>
					</div>
				) : null}
				<fieldset
					className={styles.fieldset}
					aria-describedby={errors.events ? eventsError : undefined}
				>
					<legend className={styles.legend}>{t("webhooks.form.events")}</legend>
					{WEBHOOK_EVENTS.map((name) => {
						const words = EVENT_LABELS[name];
						const box = `${id}-event-${name}`;
						return (
							<div key={name} className={styles.choice}>
								<input
									id={box}
									type="checkbox"
									checked={events.includes(name)}
									aria-describedby={`${box}-help`}
									onChange={(e) =>
										setEvents((cur) => toggle(cur, name, e.target.checked))
									}
								/>
								<span className={styles.choiceText}>
									<label htmlFor={box}>{t(words.label)}</label>
									{words.help ? (
										<small id={`${box}-help`}>{t(words.help)}</small>
									) : null}
								</span>
							</div>
						);
					})}
					{errors.events ? (
						<p id={eventsError} role="alert" className={styles.error}>
							{errors.events}
						</p>
					) : null}
				</fieldset>
				<fieldset
					className={styles.fieldset}
					aria-describedby={errors.projects ? projectsError : undefined}
				>
					<legend className={styles.legend}>
						{t("webhooks.form.projects")}
					</legend>
					<div className={styles.choice}>
						<input
							id={`${id}-all`}
							type="radio"
							name={`${id}-scope`}
							checked={!some}
							aria-describedby={`${id}-all-help`}
							onChange={() => setSome(false)}
						/>
						<span className={styles.choiceText}>
							<label htmlFor={`${id}-all`}>
								{t("webhooks.form.projectsAll")}
							</label>
							<small id={`${id}-all-help`}>
								{t("webhooks.form.projectsAllHelp")}
							</small>
						</span>
					</div>
					<div className={styles.choice}>
						<input
							id={`${id}-some`}
							type="radio"
							name={`${id}-scope`}
							checked={some}
							onChange={() => setSome(true)}
						/>
						<label htmlFor={`${id}-some`}>
							{t("webhooks.form.projectsSome")}
						</label>
					</div>
					{some ? (
						projects.length === 0 ? (
							<p className={styles.note}>{t("webhooks.form.projectsEmpty")}</p>
						) : (
							<fieldset className={styles.checks}>
								<legend className={styles.srOnly}>
									{t("webhooks.form.projectsPicker")}
								</legend>
								{projects.map((p) => (
									<label key={p.id} className={styles.choice}>
										<input
											type="checkbox"
											checked={picked.includes(p.id)}
											onChange={(e) =>
												setPicked((cur) => toggle(cur, p.id, e.target.checked))
											}
										/>
										<span>
											{p.name} ({p.key})
										</span>
									</label>
								))}
							</fieldset>
						)
					) : null}
					{errors.projects ? (
						<p id={projectsError} role="alert" className={styles.error}>
							{errors.projects}
						</p>
					) : null}
				</fieldset>
			</form>
		</Dialog>
	);
}
