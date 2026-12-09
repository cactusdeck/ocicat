import {
	LICENSE_PROBLEMS,
	type LicenseProblem,
	type LicenseStatus,
} from "@cactusdeck/pulso-shared";
import {
	type ChangeEvent,
	type FormEvent,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import { ApiError } from "../../api/client";
import {
	useLicense,
	useRemoveLicenseKey,
	useRemoveModule,
	useSetLicenseKey,
	useUploadModule,
} from "../../api/license";
import { useInstance } from "../../api/queries";
import { type Locale, type MessageKey, useLocale, useT } from "../../i18n";
import { Button, Field, Input, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { FormError } from "../common/FormError";
import fileButton from "../common/ImageFileButton.module.css";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { describeError } from "../common/validation";
import settings from "../settings/Settings.module.css";
import styles from "./Admin.module.css";

/** Read by `scripts/check-bundle.mjs`: this string must be in the page's chunk and never in the initial JavaScript. */
const CHUNK_MARKER = "ocicat-license-page";

/** The server cuts a module's body here (413); a larger file is not sent at all. */
const MODULE_MAX_BYTES = 10 * 1024 * 1024;

const PROBLEM_KEY: Record<LicenseProblem, MessageKey> = {
	no_trusted_keys: "admin.license.problem.no_trusted_keys",
	malformed: "admin.license.problem.malformed",
	too_large: "admin.license.problem.too_large",
	unknown_key: "admin.license.problem.unknown_key",
	bad_signature: "admin.license.problem.bad_signature",
	bad_files: "admin.license.problem.bad_files",
	other_version: "admin.license.problem.other_version",
	other_api: "admin.license.problem.other_api",
	no_license: "admin.license.problem.no_license",
	after_updates: "admin.license.problem.after_updates",
	load_failed: "admin.license.problem.load_failed",
};

const EDITION_KEY: Record<
	NonNullable<LicenseStatus["license"]>["edition"],
	MessageKey
> = {
	pro: "admin.license.edition.pro",
	agency: "admin.license.edition.agency",
};

const STATE_KEY: Record<
	NonNullable<LicenseStatus["module"]>["state"],
	MessageKey
> = {
	active: "admin.license.state.active",
	inactive: "admin.license.state.inactive",
	disabled: "admin.license.state.disabled",
};

type Refusal = { problem: LicenseProblem; detail: string | null };

/** Why the last upload was refused, as the page says it. */
type UploadFailure = { message: string; detail: string | null };

const isProblem = (value: unknown): value is LicenseProblem =>
	LICENSE_PROBLEMS.some((p) => p === value);

/** Why the server refused a key or a file: its `details.problem`, or 413 (from Pulso or a proxy in front). */
function refusalOf(error: unknown): Refusal | null {
	if (!(error instanceof ApiError)) return null;
	if (error.status === 413) return { problem: "too_large", detail: null };
	const problem = error.details?.problem;
	if (!isProblem(problem)) return null;
	const detail = error.details?.detail;
	return { problem, detail: typeof detail === "string" ? detail : null };
}

/** A calendar day (`YYYY-MM-DD`) with its year, the same everywhere. */
function fullDate(day: string, locale: Locale): string {
	const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(Date.UTC(year, month - 1, date));
}

/** The words of a problem; `other_version` names the `<major>.<minor>` of the Pulso that runs. */
function useProblemWords(): (problem: LicenseProblem) => string {
	const t = useT();
	const version = useInstance().data?.version ?? "";
	const minor = /^(\d+\.\d+)/.exec(version)?.[1] ?? version;
	return (problem) => t(PROBLEM_KEY[problem], { version: minor });
}

/**
 * Administration → License: the installation's license key (never shown back: its buyer,
 * edition, end of updates and last 6 characters) and its signed module, with what keeps it off.
 */
export default function LicensePage() {
	const t = useT();
	const license = useLicense();
	// The last upload's refusal: it no longer applies once the key or the module changes.
	const [uploadFailure, setUploadFailure] = useState<UploadFailure | null>(
		null,
	);
	const forgetUpload = () => setUploadFailure(null);
	const removeKey = useRemovalDialog(
		useRemoveLicenseKey(),
		"admin.license.key.removed",
		forgetUpload,
	);
	const removeModule = useRemovalDialog(
		useRemoveModule(),
		"admin.license.module.removed",
		forgetUpload,
	);
	useDocumentTitle(t("admin.license.title"), t("admin.title"));

	let body: ReactNode;
	if (license.isError)
		body = (
			<ErrorState
				message={t("admin.license.loadError")}
				onRetry={() => license.refetch()}
			/>
		);
	else if (!license.data)
		body = (
			<div className={styles.license} aria-busy="true">
				<Skeleton height={32} />
				<Skeleton height={32} width="60%" />
			</div>
		);
	else
		body = (
			<div className={styles.license}>
				<KeySection
					license={license.data.license}
					onRemove={removeKey.openFrom}
					onSaved={forgetUpload}
				/>
				<ModuleSection
					module={license.data.module}
					onRemove={removeModule.openFrom}
					failure={uploadFailure}
					onFailure={setUploadFailure}
				/>
			</div>
		);

	return (
		<section data-chunk={CHUNK_MARKER}>
			<SectionHeader
				title={t("admin.license.title")}
				description={t("admin.license.description")}
			/>
			{body}
			<ConfirmDialog
				{...removeKey.dialogProps}
				title={t("admin.license.key.removeTitle")}
				description={t(
					license.data?.module
						? "admin.license.key.removeDescription"
						: "admin.license.key.removeDescriptionNoModule",
				)}
				confirmLabel={t("admin.license.key.remove")}
			/>
			<ConfirmDialog
				{...removeModule.dialogProps}
				title={t("admin.license.module.removeTitle")}
				description={t("admin.license.module.removeDescription")}
				confirmLabel={t("admin.license.module.remove")}
			/>
		</section>
	);
}

/** A titled part of the page whose facts are a group named by that title. */
function Part({
	title,
	facts,
	children,
}: {
	title: string;
	facts: [string, ReactNode][] | null;
	children: ReactNode;
}) {
	const titleId = useId();
	return (
		<section aria-labelledby={titleId} className={styles.licensePart}>
			<h3 id={titleId} className={styles.envTitle}>
				{title}
			</h3>
			{facts ? (
				// biome-ignore lint/a11y/useSemanticElements: facts named as one group; a fieldset is for controls
				<div role="group" aria-labelledby={titleId}>
					<dl className={styles.facts}>
						{facts.map(([label, value]) => (
							<div key={label} className={styles.fact}>
								<dt>{label}</dt>
								<dd>{value}</dd>
							</div>
						))}
					</dl>
				</div>
			) : null}
			{children}
		</section>
	);
}

function KeySection({
	license,
	onRemove,
	onSaved,
}: {
	license: LicenseStatus["license"];
	onRemove(trigger: HTMLElement): void;
	onSaved(): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const facts: [string, ReactNode][] | null = license
		? [
				[t("admin.license.key.buyer"), license.buyer],
				[t("admin.license.key.edition"), t(EDITION_KEY[license.edition])],
				[
					t("admin.license.key.updatesUntil"),
					fullDate(license.updatesUntil, locale),
				],
				[t("admin.license.key.endsWith"), `…${license.last6}`],
			]
		: null;
	return (
		<Part title={t("admin.license.key.title")} facts={facts}>
			{!license ? (
				<p className={styles.envHelp}>{t("admin.license.key.none")}</p>
			) : license.expired ? (
				<p className={styles.envHelp}>{t("admin.license.key.expired")}</p>
			) : null}
			<KeyForm replacing={license !== null} onSaved={onSaved} />
			{license ? (
				<div>
					<Button variant="ghost" onClick={(e) => onRemove(e.currentTarget)}>
						{t("admin.license.key.remove")}
					</Button>
				</div>
			) : null}
		</Part>
	);
}

/** Pastes a key; the box is emptied once it is saved, so the key is never left on the page. */
function KeyForm({
	replacing,
	onSaved,
}: {
	replacing: boolean;
	onSaved(): void;
}) {
	const t = useT();
	const toast = useToast();
	const words = useProblemWords();
	const save = useSetLicenseKey();
	const form = useFormErrors(["key"]);
	const [key, setKey] = useState("");

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (save.isPending) return;
		const text = key.trim();
		if (text === "") return form.fail({ key: t("validation.required") });
		form.clear();
		try {
			await save.mutateAsync({ key: text });
			setKey("");
			onSaved();
			toast.show({ title: t("admin.license.key.saved"), tone: "success" });
		} catch (error) {
			const refusal = refusalOf(error);
			if (refusal) form.fail({ key: words(refusal.problem) });
			else form.failFrom(error);
		}
	}

	return (
		<form
			ref={form.formRef}
			tabIndex={-1}
			className={`${settings.stack} ${styles.mailForm}`}
			onSubmit={onSubmit}
			noValidate
		>
			<FormError message={form.formError} />
			<Field
				label={t(
					replacing ? "admin.license.key.newLabel" : "admin.license.key.label",
				)}
				hint={t(
					replacing ? "admin.license.key.newHint" : "admin.license.key.hint",
				)}
				error={form.fieldErrors.key}
			>
				<Input
					name="key"
					autoCapitalize="none"
					autoComplete="off"
					autoCorrect="off"
					spellCheck={false}
					value={key}
					onChange={(e) => setKey(e.target.value)}
				/>
			</Field>
			<div>
				<Button type="submit" variant="primary" loading={save.isPending}>
					{t("admin.license.key.save")}
				</Button>
			</div>
		</form>
	);
}

function ModuleSection({
	module,
	onRemove,
	failure,
	onFailure,
}: {
	module: LicenseStatus["module"];
	onRemove(trigger: HTMLElement): void;
	failure: UploadFailure | null;
	onFailure(failure: UploadFailure | null): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const words = useProblemWords();
	let facts: [string, ReactNode][] | null = null;
	if (module) {
		facts = [
			[
				t("admin.license.module.id"),
				module.id ?? t("admin.license.module.unknown"),
			],
		];
		if (module.version)
			facts.push([t("admin.license.module.version"), module.version]);
		if (module.ocicat)
			facts.push([t("admin.license.module.ocicat"), module.ocicat]);
		if (module.publishedAt)
			facts.push([
				t("admin.license.module.publishedAt"),
				fullDate(module.publishedAt, locale),
			]);
		facts.push([t("admin.license.module.state"), t(STATE_KEY[module.state])]);
	}
	return (
		<Part title={t("admin.license.module.title")} facts={facts}>
			{!module ? (
				<p className={styles.envHelp}>{t("admin.license.module.none")}</p>
			) : module.state === "disabled" ? (
				<p className={styles.envHelp}>
					{t("admin.license.module.disabledHelp")}
				</p>
			) : module.problem ? (
				<div className={styles.problem}>
					<p>{words(module.problem)}</p>
					{module.detail ? (
						<p className={styles.detail}>
							{t("admin.license.module.detail", { detail: module.detail })}
						</p>
					) : null}
				</div>
			) : null}
			<ModuleUpload
				replacing={module !== null}
				failure={failure}
				onFailure={onFailure}
			/>
			{module ? (
				<div>
					<Button variant="ghost" onClick={(e) => onRemove(e.currentTarget)}>
						{t("admin.license.module.remove")}
					</Button>
				</div>
			) : null}
		</Part>
	);
}

/** Chooses a module file and sends it at once; a refusal says why (and the server's detail). */
function ModuleUpload({
	replacing,
	failure,
	onFailure: setFailure,
}: {
	replacing: boolean;
	failure: UploadFailure | null;
	onFailure(failure: UploadFailure | null): void;
}) {
	const t = useT();
	const toast = useToast();
	const words = useProblemWords();
	const send = useUploadModule();
	const helpId = useId();

	async function onChange(event: ChangeEvent<HTMLInputElement>) {
		const input = event.target;
		const file = input.files?.[0];
		// Choosing the same file again must fire a change.
		input.value = "";
		if (!file || send.isPending) return;
		setFailure(null);
		if (file.size > MODULE_MAX_BYTES)
			return setFailure({ message: words("too_large"), detail: null });
		try {
			const status = await send.mutateAsync(file);
			toast.show(
				status.module?.state === "active"
					? { title: t("admin.license.module.installed"), tone: "success" }
					: { title: t("admin.license.module.keptInactive") },
			);
		} catch (error) {
			const refusal = refusalOf(error);
			setFailure(
				refusal
					? { message: words(refusal.problem), detail: refusal.detail }
					: {
							message: describeError(error).form ?? t("errors.generic"),
							detail: null,
						},
			);
		}
	}

	return (
		<div className={settings.stack}>
			<div>
				<label
					className={fileButton.button}
					data-busy={send.isPending || undefined}
				>
					<span>
						{t(
							send.isPending
								? "admin.license.module.uploading"
								: replacing
									? "admin.license.module.replace"
									: "admin.license.module.upload",
						)}
					</span>
					<input
						type="file"
						accept=".ocicatmod"
						className={fileButton.input}
						disabled={send.isPending}
						aria-describedby={helpId}
						onChange={(e) => void onChange(e)}
					/>
				</label>
			</div>
			<p id={helpId} className={settings.fieldNote}>
				{t("admin.license.module.uploadHelp")}
			</p>
			<FormError message={failure?.message} />
			{failure?.detail ? (
				<p className={styles.detail}>
					{t("admin.license.module.detail", { detail: failure.detail })}
				</p>
			) : null}
		</div>
	);
}

/**
 * Asks before removing the key or the module, then removes it. The dialog lives on the page,
 * above the button the removal takes away, so it can hand the focus to the page heading.
 */
function useRemovalDialog(
	removal: { isPending: boolean; mutateAsync(): Promise<unknown> },
	done: MessageKey,
	onDone: () => void,
) {
	const t = useT();
	const toast = useToast();
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const returnFocusTo = useRef<HTMLElement | null>(null);

	async function confirm() {
		if (removal.isPending) return;
		try {
			await removal.mutateAsync();
			onDone();
			returnFocusTo.current = document.querySelector<HTMLElement>("main h1");
			setOpen(false);
			toast.show({ title: t(done), tone: "success" });
		} catch (e) {
			setError(describeError(e).form ?? t("errors.generic"));
		}
	}

	return {
		/** Opens the dialog; cancelling returns the focus to `trigger`. */
		openFrom(trigger: HTMLElement) {
			returnFocusTo.current = trigger;
			setError(null);
			setOpen(true);
		},
		dialogProps: {
			open,
			onOpenChange: setOpen,
			returnFocusTo,
			pending: removal.isPending,
			error,
			onConfirm: () => void confirm(),
		},
	};
}
