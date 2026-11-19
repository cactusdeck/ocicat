import {
	IMPORT_SOURCE_NAMES,
	IMPORT_SOURCES,
	type ImportSource,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useId, useState } from "react";
import { useUploadImport } from "../../api/imports";
import { type MessageKey, useT } from "../../i18n";
import { Button, Field, useFieldControl } from "../../ui";
import { FormError } from "../common/FormError";
import { describeError } from "../common/validation";
import styles from "./Integrations.module.css";
import { fileProblem, IMPORT_FILE } from "./importModel";

/** How to get each tool's export out of it, in order. */
const STEPS: Record<ImportSource, MessageKey[]> = {
	jira: ["import.steps.jira.1", "import.steps.jira.2", "import.steps.jira.3"],
	linear: ["import.steps.linear.1", "import.steps.linear.2"],
	trello: ["import.steps.trello.1", "import.steps.trello.2"],
};

const SOURCE_HELP: Record<ImportSource, MessageKey> = {
	jira: "import.source.jira.help",
	linear: "import.source.linear.help",
	trello: "import.source.trello.help",
};

/**
 * The first step: which tool the file comes from (with how to export it there) and the file,
 * checked here before it is sent (kind, 25 MB, not empty), then sent with a progress bar.
 */
export function ImportChooser({
	workspaceId,
	onUploaded,
}: {
	workspaceId: string;
	onUploaded(id: string): void;
}) {
	const t = useT();
	const id = useId();
	const upload = useUploadImport(workspaceId);
	const [source, setSource] = useState<ImportSource | null>(null);
	const [file, setFile] = useState<File | null>(null);
	const [sent, setSent] = useState<number | null>(null);
	const [sourceError, setSourceError] = useState<string | null>(null);
	const [fileError, setFileError] = useState<string | undefined>();
	const [formError, setFormError] = useState<string | null>(null);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFormError(null);
		setSourceError(source ? null : t("import.source.required"));
		let problem: string | undefined;
		if (!file) problem = t("import.file.required");
		else if (source) {
			const found = fileProblem(source, file);
			if (found === "wrongType")
				problem = t("import.file.wrongType", {
					source: IMPORT_SOURCE_NAMES[source],
					ext: IMPORT_FILE[source].ext,
				});
			else if (found) problem = t(`import.file.${found}`);
		}
		setFileError(problem);
		if (!source || !file || problem) return;
		setSent(0);
		try {
			const job = await upload.mutateAsync({
				source,
				file,
				onProgress: setSent,
			});
			upload.reset();
			onUploaded(job.id);
		} catch (e) {
			const described = describeError(e, { fields: ["file"] });
			if (described.field) setFileError(described.field.message);
			else setFormError(described.form ?? t("errors.generic"));
		} finally {
			setSent(null);
		}
	}

	const ext = source ? IMPORT_FILE[source].ext : null;
	return (
		<form
			className={styles.importSection}
			onSubmit={submit}
			noValidate
			aria-labelledby={`${id}-title`}
		>
			<h3
				id={`${id}-title`}
				className={styles.stepTitle}
				tabIndex={-1}
				data-step-heading=""
			>
				{t("import.source")}
			</h3>
			<FormError message={formError} />
			<div
				role="radiogroup"
				aria-labelledby={`${id}-title`}
				aria-describedby={sourceError ? `${id}-source-error` : undefined}
				className={styles.sources}
			>
				{IMPORT_SOURCES.map((s) => (
					<label key={s} className={styles.source}>
						<input
							type="radio"
							name={`${id}-source`}
							value={s}
							checked={source === s}
							aria-labelledby={`${id}-${s}-name`}
							aria-describedby={`${id}-${s}-help`}
							onChange={() => {
								setSource(s);
								setSourceError(null);
								setFileError(undefined);
							}}
						/>
						<span className={styles.choiceText}>
							<span id={`${id}-${s}-name`}>{IMPORT_SOURCE_NAMES[s]}</span>
							<small id={`${id}-${s}-help`}>{t(SOURCE_HELP[s])}</small>
						</span>
					</label>
				))}
			</div>
			{sourceError ? (
				<p id={`${id}-source-error`} role="alert" className={styles.error}>
					{sourceError}
				</p>
			) : null}
			{source ? (
				<ol
					aria-label={t("import.steps", {
						source: IMPORT_SOURCE_NAMES[source],
					})}
					className={styles.steps}
				>
					{STEPS[source].map((step) => (
						<li key={step}>{t(step)}</li>
					))}
				</ol>
			) : null}
			<Field
				label={t("import.file")}
				hint={ext ? t("import.file.hint", { ext }) : undefined}
				error={fileError}
			>
				<FileInput
					accept={source ? IMPORT_FILE[source].accept : ".csv,.json"}
					disabled={sent !== null}
					onFile={(f) => {
						setFile(f);
						setFileError(undefined);
					}}
				/>
			</Field>
			{sent !== null && file ? (
				<Progress
					label={t("import.uploading", { name: file.name })}
					value={Math.round(sent * 100)}
					max={100}
					text={t("import.percent", { percent: Math.round(sent * 100) })}
				/>
			) : null}
			<div className={styles.actions}>
				<Button type="submit" variant="primary" loading={sent !== null}>
					{t("import.upload")}
				</Button>
			</div>
		</form>
	);
}

/** A native file picker wired to its Field (label, hint and error). */
function FileInput({
	accept,
	disabled,
	onFile,
}: {
	accept: string;
	disabled: boolean;
	onFile(file: File | null): void;
}) {
	const field = useFieldControl();
	return (
		<input
			type="file"
			id={field.id}
			accept={accept}
			disabled={disabled}
			aria-describedby={field.describedBy}
			aria-invalid={field.invalid || undefined}
			className={styles.file}
			onChange={(e) => onFile(e.target.files?.[0] ?? null)}
		/>
	);
}

/** A determinate progress bar with its value in words beside it. */
export function Progress({
	label,
	value,
	max,
	text,
}: {
	label: string;
	value: number;
	max: number;
	text: string;
}) {
	const share = max > 0 ? Math.min(1, value / max) : 0;
	return (
		<div className={styles.progress}>
			<div
				role="progressbar"
				aria-label={label}
				aria-valuemin={0}
				aria-valuemax={max}
				aria-valuenow={value}
				aria-valuetext={text}
				className={styles.progressBar}
			>
				<span
					className={styles.progressFill}
					style={{ width: `${share * 100}%` }}
				/>
			</div>
			<p className={styles.progressText}>{text}</p>
		</div>
	);
}
