import {
	NOTIFICATION_KINDS,
	type NotificationKind,
	type NotifyPrefsPatch,
} from "@cactusdeck/pulso-shared";
import { useId, useState } from "react";
import { ApiError } from "../../api/client";
import { useInstance, useUpdateProfile } from "../../api/queries";
import { useT } from "../../i18n";
import { Field, Select, useToast } from "../../ui";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { useShell } from "../shell/ShellContext";
import styles from "./NotificationsSection.module.css";
import { NOTIFICATIONS_SECTION_ID } from "./notificationsAnchor";
import settings from "./Settings.module.css";

const HOURS = Array.from({ length: 24 }, (_, hour) => ({
	value: String(hour),
	label: `${String(hour).padStart(2, "0")}:00`,
}));

/** A change not yet answered, by the preference it touches (`email.comment`, `digest.hour`…). */
type Pending = Record<string, boolean | number>;

/**
 * Ajustes → Personal → Avisos: which notices also arrive by mail (the inbox gets them all) and
 * the daily digest with its hour, in the installation's zone. Each change is saved at once and
 * shows at once; one the server does not keep goes back. Without mail in the installation, or
 * with the email not verified, nothing can be mailed: everything is off and says why.
 */
export function NotificationsSection() {
	const t = useT();
	const toast = useToast();
	const { me } = useShell();
	const instance = useInstance();
	const update = useUpdateProfile();
	const [pending, setPending] = useState<Pending>({});
	const reasonId = useId();
	const saved = me.user.notifyPrefs;
	const reason = !instance.data?.mail
		? t("notify.noMail")
		: !me.user.emailVerified
			? t("notify.unverified")
			: null;
	const off = reason !== null;

	async function change(
		key: string,
		value: boolean | number,
		patch: NotifyPrefsPatch,
	) {
		setPending((p) => ({ ...p, [key]: value }));
		try {
			await update.mutateAsync({ notifyPrefs: patch });
		} catch (error) {
			toast.show({
				title:
					error instanceof ApiError && error.code === "validation"
						? error.message
						: t("errors.generic"),
				tone: "error",
			});
		} finally {
			// What `me` says now is the truth; a later change to the same preference keeps its own.
			setPending((p) => {
				if (p[key] !== value) return p;
				const { [key]: _, ...rest } = p;
				return rest;
			});
		}
	}

	const mailed = (kind: NotificationKind) => {
		const value = pending[`email.${kind}`];
		return typeof value === "boolean" ? value : (saved.email[kind] ?? false);
	};
	const digestOn = pending["digest.enabled"] ?? saved.digest.enabled;
	const hour = pending["digest.hour"] ?? saved.digest.hour;

	return (
		<section
			className={`${settings.section} ${styles.section}`}
			id={NOTIFICATIONS_SECTION_ID}
			aria-label={t("notify.title")}
		>
			<SectionHeader
				title={t("notify.title")}
				description={t("notify.description")}
			/>
			<div className={settings.formCard}>
				{reason ? (
					<div id={reasonId}>
						<Notice>{reason}</Notice>
					</div>
				) : null}
				<fieldset className={styles.group}>
					<legend className={styles.legend}>{t("notify.email")}</legend>
					{NOTIFICATION_KINDS.map((kind) => (
						<SwitchRow
							key={kind}
							name={t(`notify.kind.${kind}`)}
							help={t(`notify.kind.${kind}.help`)}
							checked={mailed(kind)}
							disabled={off}
							reasonId={reason ? reasonId : undefined}
							onChange={(on) =>
								void change(`email.${kind}`, on, { email: { [kind]: on } })
							}
						/>
					))}
				</fieldset>
				<div className={styles.group}>
					<SwitchRow
						name={t("notify.digest")}
						help={t("notify.digest.help")}
						checked={Boolean(digestOn)}
						disabled={off}
						reasonId={reason ? reasonId : undefined}
						onChange={(on) =>
							void change("digest.enabled", on, { digest: { enabled: on } })
						}
					/>
					<Field
						label={t("notify.digest.hour")}
						hint={t("notify.digest.zone", {
							zone: instance.data?.timeZone ?? "UTC",
						})}
					>
						<Select
							value={String(hour)}
							disabled={off}
							options={HOURS}
							onValueChange={(value) => {
								const next = Number(value);
								if (next !== hour)
									void change("digest.hour", next, { digest: { hour: next } });
							}}
						/>
					</Field>
				</div>
			</div>
		</section>
	);
}

/** A labelled switch with one line of help; its reason to be off, if any, is part of its description. */
function SwitchRow({
	name,
	help,
	checked,
	disabled,
	reasonId,
	onChange,
}: {
	name: string;
	help: string;
	checked: boolean;
	disabled: boolean;
	reasonId: string | undefined;
	onChange(on: boolean): void;
}) {
	const id = useId();
	return (
		<label className={styles.row} data-disabled={disabled || undefined}>
			<input
				type="checkbox"
				role="switch"
				className={styles.switch}
				aria-checked={checked}
				aria-labelledby={`${id}-name`}
				aria-describedby={[`${id}-help`, reasonId].filter(Boolean).join(" ")}
				checked={checked}
				disabled={disabled}
				onChange={(e) => onChange(e.target.checked)}
			/>
			<span className={styles.text}>
				<span id={`${id}-name`} className={styles.name}>
					{name}
				</span>
				<span id={`${id}-help`} className={styles.help}>
					{help}
				</span>
			</span>
		</label>
	);
}
