import {
	type ImportJobDTO,
	type ImportResult,
	JIRA_ENGLISH_COLUMNS,
} from "@cactusdeck/pulso-shared";
import { type ReactNode, useId } from "react";
import { Link } from "react-router";
import { type Locale, useLocale, useT } from "../../i18n";
import { Button, Spinner } from "../../ui";
import { Progress } from "./ImportChooser";
import styles from "./Integrations.module.css";

/**
 * What a failed import says. The server writes in Spanish; the one message the web knows (Jira's
 * columns in another language) is shown in the reader's language.
 */
export function importErrorText(error: string, locale: Locale): string {
	return error === JIRA_ENGLISH_COLUMNS.es
		? JIRA_ENGLISH_COLUMNS[locale]
		: error;
}

/** A step of the import: a region named by its heading, which takes the focus when the step replaces the focused one. */
function StepSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<section className={styles.importSection} aria-labelledby={id}>
			<h3
				id={id}
				className={styles.stepTitle}
				tabIndex={-1}
				data-step-heading=""
			>
				{title}
			</h3>
			{children}
		</section>
	);
}

/** The server is reading the file (in the background) to propose the review. */
export function ImportReading({
	job,
	onDiscard,
}: {
	job: ImportJobDTO;
	onDiscard(button: HTMLElement): void;
}) {
	const t = useT();
	return (
		<StepSection title={t("import.reading.title", { name: job.fileName })}>
			<p className={styles.waiting}>
				<Spinner size={16} decorative />
				<span>{t("import.reading.help")}</span>
			</p>
			<div className={styles.actions}>
				<Button onClick={(e) => onDiscard(e.currentTarget)}>
					{t("import.discard")}
				</Button>
			</div>
		</StepSection>
	);
}

/** Queued or running: the tasks written so far, live, and the way to stop it. */
export function ImportRunning({
	job,
	onCancel,
}: {
	job: ImportJobDTO;
	onCancel(button: HTMLElement): void;
}) {
	const t = useT();
	return (
		<StepSection title={t("import.running.title", { name: job.fileName })}>
			{job.state === "queued" ? (
				<p className={styles.note}>{t("import.running.queued")}</p>
			) : null}
			<Progress
				label={t("import.progress")}
				value={job.done}
				max={job.total}
				text={t("import.progress.text", { done: job.done, total: job.total })}
			/>
			<p className={styles.note}>{t("import.running.help")}</p>
			<div className={styles.actions}>
				<Button variant="danger" onClick={(e) => onCancel(e.currentTarget)}>
					{t("import.cancel")}
				</Button>
			</div>
		</StepSection>
	);
}

/** Links to the projects the import created. */
function ProjectLinks({
	title,
	projects,
	workspaceSlug,
}: {
	title: string;
	projects: ImportResult["projects"];
	workspaceSlug: string;
}) {
	const t = useT();
	const id = useId();
	return (
		<div className={styles.group}>
			<h4 id={id} className={styles.groupTitle}>
				{title}
			</h4>
			<ul aria-labelledby={id} className={styles.links}>
				{projects.map((p) => (
					<li key={p.id}>
						<Link to={`/w/${workspaceSlug}/p/${p.key}`}>
							{t("import.projectLink", { name: p.name, key: p.key })}
						</Link>
					</li>
				))}
			</ul>
		</div>
	);
}

/** The summary: what was created, a link to each project, and what was left out and why. */
export function ImportDone({
	job,
	workspaceSlug,
	onAgain,
}: {
	job: ImportJobDTO;
	workspaceSlug: string;
	onAgain(): void;
}) {
	const t = useT();
	const skippedId = useId();
	const result = job.result;
	return (
		<StepSection title={t("import.done.title")}>
			{result ? (
				<>
					<p className={styles.result}>
						{t("import.done.summary", {
							tasks: result.created,
							comments: result.comments,
						})}
					</p>
					{result.projects.length > 0 ? (
						<ProjectLinks
							title={t("import.done.projects")}
							projects={result.projects}
							workspaceSlug={workspaceSlug}
						/>
					) : null}
					{result.skipped.length > 0 ? (
						<div className={styles.group}>
							<h4 id={skippedId} className={styles.groupTitle}>
								{t("import.skipped", { count: result.skipped.length })}
							</h4>
							<ul aria-labelledby={skippedId} className={styles.skipped}>
								{result.skipped.map((s, i) => (
									// The same reason can repeat; the list never changes once done.
									// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
									<li key={i}>
										{s.ref
											? t("import.skipped.item", {
													ref: s.ref,
													reason: s.reason,
												})
											: s.reason}
									</li>
								))}
							</ul>
						</div>
					) : null}
				</>
			) : null}
			<div className={styles.actions}>
				<Button onClick={onAgain}>{t("import.again")}</Button>
			</div>
		</StepSection>
	);
}

/**
 * The reader (or the writer) gave up: its reason in plain words, the projects it had already
 * created (they stay; another try makes new ones), and another try.
 */
export function ImportFailed({
	job,
	workspaceSlug,
	onAgain,
}: {
	job: ImportJobDTO;
	workspaceSlug: string;
	onAgain(): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const id = useId();
	const projects = job.result?.projects ?? [];
	return (
		<section className={styles.importSection} aria-labelledby={id}>
			<div role="alert" className={styles.failure}>
				<h3
					id={id}
					className={styles.stepTitle}
					tabIndex={-1}
					data-step-heading=""
				>
					{t("import.failed.title", { name: job.fileName })}
				</h3>
				{job.error ? (
					<p className={styles.failureText}>
						{importErrorText(job.error, locale)}
					</p>
				) : null}
			</div>
			{projects.length > 0 ? (
				<>
					<ProjectLinks
						title={t("import.cancelled.projects")}
						projects={projects}
						workspaceSlug={workspaceSlug}
					/>
					<p className={styles.note}>{t("import.failed.projects")}</p>
				</>
			) : null}
			<div className={styles.actions}>
				<Button onClick={onAgain}>{t("import.retry")}</Button>
			</div>
		</section>
	);
}

/** Stopped by an admin: what had been created stays, with its links. */
export function ImportCancelled({
	job,
	workspaceSlug,
	onAgain,
}: {
	job: ImportJobDTO;
	workspaceSlug: string;
	onAgain(): void;
}) {
	const t = useT();
	const projects = job.result?.projects ?? [];
	return (
		<StepSection title={t("import.cancelled")}>
			{projects.length > 0 ? (
				<ProjectLinks
					title={t("import.cancelled.projects")}
					projects={projects}
					workspaceSlug={workspaceSlug}
				/>
			) : (
				<p className={styles.note}>{t("import.cancelled.nothing")}</p>
			)}
			<div className={styles.actions}>
				<Button onClick={onAgain}>{t("import.again")}</Button>
			</div>
		</StepSection>
	);
}
