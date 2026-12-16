import {
	type ColorName,
	CreateProjectInput,
	type ProjectIcon,
	type ProjectVisibility,
	suggestProjectKey,
} from "@ocicat/shared";
import { type FormEvent, useId, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useTeams } from "../../api/queries";
import { useT } from "../../i18n";
import {
	Button,
	ColorPicker,
	Field,
	IconPicker,
	Input,
	Textarea,
} from "../../ui";
import { CheckRow } from "../common/CheckRow";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Projects.module.css";

/** What the form hands over; in edit mode `visibility` and `teamIds` are not offered and stay default. */
export interface ProjectFormData {
	name: string;
	key: string;
	color: ColorName;
	icon: ProjectIcon;
	description: string;
	visibility: ProjectVisibility;
	teamIds: string[];
}

export interface ProjectFormInitial {
	name: string;
	key: string;
	color: ColorName;
	icon: ProjectIcon;
	description: string;
}

const FIELDS = ["name", "key", "description", "color", "icon"] as const;
const sanitizeKey = (raw: string) =>
	raw
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "")
		.slice(0, 10);

/**
 * Name, key, color, icon and description of a project (plus who can see it, when creating).
 * `onSubmit` may reject: a key conflict shows the server's suggestion, anything else its message.
 */
export function ProjectForm({
	initial,
	takenKeys,
	onSubmit,
	mode,
	onCancel,
}: {
	initial?: ProjectFormInitial;
	/** Keys already in use, so the suggestion made from the name is free. */
	takenKeys: readonly string[];
	onSubmit(data: ProjectFormData): Promise<void>;
	mode: "create" | "edit";
	onCancel?: () => void;
}) {
	const t = useT();
	const { workspace } = useShell();
	const form = useFormErrors(FIELDS);
	const teams = useTeams(mode === "create" ? workspace?.id : undefined);
	const [name, setName] = useState(initial?.name ?? "");
	const [key, setKey] = useState(initial?.key ?? "");
	// An existing project's key is never re-suggested; a new one follows the name until it is typed.
	const [keyTouched, setKeyTouched] = useState(mode === "edit");
	const [color, setColor] = useState<ColorName>(initial?.color ?? "green");
	const [icon, setIcon] = useState<ProjectIcon>(initial?.icon ?? "box");
	const [description, setDescription] = useState(initial?.description ?? "");
	const [visibility, setVisibility] = useState<ProjectVisibility>("workspace");
	const [teamIds, setTeamIds] = useState<string[]>([]);
	const [suggestion, setSuggestion] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const radioName = useId();
	const keyInput = useRef<HTMLInputElement>(null);

	function changeName(next: string) {
		setName(next);
		if (!keyTouched) {
			setKey(next.trim() === "" ? "" : suggestProjectKey(next, takenKeys));
		}
	}
	function changeKey(raw: string) {
		const next = sanitizeKey(raw);
		setKey(next);
		setKeyTouched(next !== "");
		setSuggestion(null);
	}
	function applySuggestion() {
		if (!suggestion) return;
		setKey(suggestion);
		setKeyTouched(true);
		setSuggestion(null);
		form.clear();
		keyInput.current?.focus();
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const result = validate(
			CreateProjectInput,
			{ name, key, color, icon, description, visibility, teamIds },
			["name", "key"],
		);
		if (!result.ok) {
			const errors = { ...result.errors };
			if (errors.key && key !== "")
				errors.key = t("projects.dialog.keyInvalid");
			return form.fail(errors);
		}
		form.clear();
		setSuggestion(null);
		setPending(true);
		try {
			await onSubmit({
				name: result.data.name,
				key: result.data.key ?? key,
				color: result.data.color,
				icon: result.data.icon,
				description: result.data.description,
				visibility: result.data.visibility,
				teamIds: result.data.teamIds,
			});
		} catch (error) {
			if (
				error instanceof ApiError &&
				error.status === 409 &&
				error.details?.field === "key"
			) {
				form.fail({ key: error.message });
				const next = error.details.suggestion;
				setSuggestion(typeof next === "string" ? next : null);
			} else {
				form.failFrom(error);
			}
		} finally {
			setPending(false);
		}
	}

	return (
		<form
			ref={form.formRef}
			className={styles.form}
			onSubmit={submit}
			noValidate
		>
			<FormError message={form.formError} />
			<Field
				label={t("projects.dialog.name")}
				error={form.fieldErrors.name}
				required
			>
				<Input
					name="name"
					value={name}
					onChange={(e) => changeName(e.target.value)}
					autoComplete="off"
					maxLength={60}
				/>
			</Field>
			<div className={styles.keyRow}>
				<Field
					label={t("projects.dialog.key")}
					error={form.fieldErrors.key}
					hint={
						mode === "edit" && initial && key !== initial.key
							? t("projects.dialog.keyChanged", { key: initial.key })
							: t("projects.dialog.keyHint")
					}
					required
				>
					<Input
						ref={keyInput}
						name="key"
						value={key}
						onChange={(e) => changeKey(e.target.value)}
						autoComplete="off"
						spellCheck={false}
						className={styles.keyInput}
					/>
				</Field>
				{suggestion ? (
					<Button size="sm" onClick={applySuggestion}>
						{t("projects.dialog.useKey", { key: suggestion })}
					</Button>
				) : null}
			</div>
			<div className={styles.group}>
				<span className={styles.groupLabel} aria-hidden="true">
					{t("projects.dialog.color")}
				</span>
				<ColorPicker
					value={color}
					onChange={setColor}
					aria-label={t("projects.dialog.color")}
				/>
			</div>
			<div className={styles.group}>
				<span className={styles.groupLabel} aria-hidden="true">
					{t("projects.dialog.icon")}
				</span>
				<IconPicker
					value={icon}
					color={color}
					onChange={setIcon}
					aria-label={t("projects.dialog.icon")}
				/>
			</div>
			<Field
				label={t("projects.dialog.description")}
				error={form.fieldErrors.description}
			>
				<Textarea
					name="description"
					value={description}
					onChange={(e) => setDescription(e.target.value)}
					maxLength={500}
				/>
			</Field>
			{mode === "create" ? (
				<fieldset className={styles.fieldset}>
					<legend className={styles.groupLabel}>
						{t("projects.dialog.visibility")}
					</legend>
					{(["workspace", "restricted"] as const).map((value) => (
						<label key={value} className={styles.radioRow}>
							<input
								type="radio"
								name={`${radioName}-visibility`}
								value={value}
								checked={visibility === value}
								onChange={() => setVisibility(value)}
							/>
							{t(`projects.dialog.visibility.${value}`)}
						</label>
					))}
					{visibility === "restricted" ? (
						<div className={styles.restricted}>
							<p className={styles.hint}>{t("projects.dialog.teams")}</p>
							{teams.data && teams.data.length === 0 ? (
								<p className={styles.hint}>{t("projects.dialog.noTeams")}</p>
							) : (
								<div className={styles.teamList}>
									{(teams.data ?? []).map((team) => (
										<CheckRow
											key={team.id}
											checked={teamIds.includes(team.id)}
											onChange={(on) =>
												setTeamIds((ids) =>
													on
														? [...ids, team.id]
														: ids.filter((id) => id !== team.id),
												)
											}
										>
											{team.name}
										</CheckRow>
									))}
								</div>
							)}
							<p className={styles.hint}>{t("projects.dialog.peopleHint")}</p>
						</div>
					) : null}
				</fieldset>
			) : null}
			<div className={styles.actions} data-mode={mode}>
				{onCancel ? (
					<Button onClick={onCancel}>{t("common.cancel")}</Button>
				) : null}
				<Button type="submit" variant="primary" loading={pending}>
					{mode === "create" ? t("projects.dialog.create") : t("common.save")}
				</Button>
			</div>
		</form>
	);
}
