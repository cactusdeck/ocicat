import {
	IMPORT_SOURCE_NAMES,
	type ImportJobDTO,
	type ImportPreview,
	STATUS_CATEGORIES,
	type StatusCategory,
	TRELLO_ARCHIVED_STATUS,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useId, useMemo, useState } from "react";
import { ApiError } from "../../api/client";
import { useStartImport } from "../../api/imports";
import { useProjects } from "../../api/projects";
import { useMembers } from "../../api/queries";
import { useLocale, useT } from "../../i18n";
import { Button, Field, Input, Select, useToast } from "../../ui";
import { FormError } from "../common/FormError";
import { Skeleton } from "../common/Skeleton";
import { describeError } from "../common/validation";
import styles from "./Integrations.module.css";
import {
	canTakeTasks,
	draftFrom,
	type ImportDraft,
	type KeyProblem,
	keyProblems,
	PROJECT_NAME_MAX,
	startInput,
	statusKey,
} from "./importModel";

/** The value of "Sin asignar" in a member picker (a picker value cannot be empty). */
const UNASSIGNED = "unassigned:";

/**
 * The review: the projects the file brought (each a new project, with an editable name and key
 * checked as it is typed), the category of each of their statuses, the member who takes each
 * person's tasks, and the reader's warnings. "Importar" sends the choices and the import starts.
 */
export function ImportReview({
	job,
	preview,
	workspaceId,
	onDiscard,
}: {
	job: ImportJobDTO;
	preview: ImportPreview;
	workspaceId: string;
	onDiscard(button: HTMLElement): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const id = useId();
	const start = useStartImport(workspaceId);
	const members = useMembers(workspaceId);
	const active = useProjects(workspaceId);
	const archived = useProjects(workspaceId, { archived: true });
	const [draft, setDraft] = useState<ImportDraft>(() => draftFrom(preview));
	const [submitted, setSubmitted] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	/** Keys the server refused (it also knows retired keys), by project, until edited. */
	const [refused, setRefused] = useState<Record<string, KeyProblem>>({});

	const taken = useMemo(
		() =>
			new Set(
				[...(active.data ?? []), ...(archived.data ?? [])].map((p) => p.key),
			),
		[active.data, archived.data],
	);
	const assignable = useMemo(
		() =>
			(members.data ?? [])
				.filter(canTakeTasks)
				.sort((a, b) => a.user.name.localeCompare(b.user.name)),
		[members.data],
	);
	const assignableIds = useMemo(
		() => new Set(assignable.map((m) => m.user.id)),
		[assignable],
	);
	const problems = keyProblems(draft, taken);
	const chosen = draft.projects.filter((p) => p.include);
	const noneChosen = submitted && chosen.length === 0;

	if (!members.data || !active.data || !archived.data)
		return <Skeleton width="60%" height={20} />;

	const setProject = (
		externalId: string,
		patch: Partial<ImportDraft["projects"][number]>,
	) =>
		setDraft((d) => ({
			...d,
			projects: d.projects.map((p) =>
				p.externalId === externalId ? { ...p, ...patch } : p,
			),
		}));
	const setKey = (externalId: string, key: string) => {
		setProject(externalId, { key: key.toUpperCase().replace(/\s/g, "") });
		setRefused(({ [externalId]: _gone, ...rest }) => rest);
	};

	async function submit(event: FormEvent) {
		event.preventDefault();
		setSubmitted(true);
		setFormError(null);
		const names = chosen.every((p) => p.name.trim() !== "");
		if (
			chosen.length === 0 ||
			!names ||
			problems.size > 0 ||
			chosen.some((p) => refused[p.externalId])
		)
			return;
		try {
			await start.mutateAsync({
				id: job.id,
				input: startInput(draft, preview, assignableIds),
			});
			toast.show({ title: t("import.started"), tone: "success" });
		} catch (e) {
			if (
				e instanceof ApiError &&
				e.details?.field === "key" &&
				typeof e.details.value === "string"
			) {
				const project = chosen.find((p) => p.key === e.details?.value);
				const suggestion = e.details.suggestion;
				if (project) {
					setRefused((r) => ({
						...r,
						[project.externalId]: {
							message:
								e.code === "conflict"
									? "import.review.key.taken"
									: "import.review.key.repeated",
							...(typeof suggestion === "string" ? { suggestion } : {}),
						},
					}));
					return;
				}
			}
			setFormError(describeError(e).form ?? t("errors.generic"));
		}
	}

	return (
		<section className={styles.importSection} aria-labelledby={`${id}-title`}>
			<h3
				id={`${id}-title`}
				className={styles.stepTitle}
				tabIndex={-1}
				data-step-heading=""
			>
				{t("import.review.title")}
			</h3>
			<p className={styles.note}>
				{t("import.review.summary", {
					file: job.fileName,
					source: IMPORT_SOURCE_NAMES[job.source],
					tasks: job.total,
				})}
			</p>
			{preview.warnings.length > 0 ? (
				<div className={styles.warnings}>
					<h4 id={`${id}-warnings`} className={styles.groupTitle}>
						{t("import.review.warnings")}
					</h4>
					<ul aria-labelledby={`${id}-warnings`}>
						{preview.warnings.map((w) => (
							<li key={w.en}>{w[locale]}</li>
						))}
					</ul>
				</div>
			) : null}
			<form className={styles.form} onSubmit={submit} noValidate>
				<FormError message={formError} />
				<fieldset className={styles.fieldset}>
					<legend className={styles.groupTitle}>
						{t("import.review.projects")}
					</legend>
					<p className={styles.note}>{t("import.review.projects.help")}</p>
					{noneChosen ? (
						<p role="alert" className={styles.error}>
							{t("import.review.none")}
						</p>
					) : null}
					<ul className={styles.list}>
						{draft.projects.map((p) => {
							const problem =
								refused[p.externalId] ?? problems.get(p.externalId);
							const nameError =
								submitted && p.include && p.name.trim() === ""
									? t("validation.required")
									: undefined;
							return (
								<li key={p.externalId} className={styles.item}>
									<label className={styles.choice}>
										<input
											type="checkbox"
											checked={p.include}
											aria-labelledby={`${id}-${p.externalId}-name`}
											aria-describedby={`${id}-${p.externalId}-count`}
											onChange={(e) =>
												setProject(p.externalId, { include: e.target.checked })
											}
										/>
										<span className={styles.choiceText}>
											<span id={`${id}-${p.externalId}-name`}>
												{t("import.review.include", { name: p.sourceName })}
											</span>
											<small id={`${id}-${p.externalId}-count`}>
												{p.taskCount === 1
													? t("import.review.tasks.one")
													: t("import.review.tasks", { count: p.taskCount })}
											</small>
										</span>
									</label>
									{p.include ? (
										<div className={styles.reviewRow}>
											<div className={styles.reviewName}>
												<Field
													label={t("projects.dialog.name")}
													error={nameError}
												>
													<Input
														value={p.name}
														maxLength={PROJECT_NAME_MAX}
														aria-label={t("import.review.nameOf", {
															name: p.sourceName,
														})}
														onChange={(e) =>
															setProject(p.externalId, { name: e.target.value })
														}
													/>
												</Field>
											</div>
											<div className={styles.reviewKey}>
												<Field
													label={t("projects.dialog.key")}
													error={problem ? t(problem.message) : undefined}
												>
													<Input
														value={p.key}
														maxLength={10}
														autoComplete="off"
														spellCheck={false}
														aria-label={t("import.review.keyOf", {
															name: p.sourceName,
														})}
														onChange={(e) =>
															setKey(p.externalId, e.target.value)
														}
													/>
												</Field>
												{problem?.suggestion ? (
													<Button
														size="sm"
														variant="ghost"
														onClick={() =>
															setKey(p.externalId, problem.suggestion ?? p.key)
														}
													>
														{t("projects.dialog.useKey", {
															key: problem.suggestion,
														})}
													</Button>
												) : null}
											</div>
										</div>
									) : null}
								</li>
							);
						})}
					</ul>
				</fieldset>
				{chosen.length > 0 ? (
					<fieldset className={styles.fieldset}>
						<legend className={styles.groupTitle}>
							{t("import.review.statuses")}
						</legend>
						<p className={styles.note}>{t("import.review.statuses.help")}</p>
						{chosen.map((p) => (
							<StatusGroup
								key={p.externalId}
								project={p}
								preview={preview}
								categories={draft.categories}
								onCategory={(status, category) =>
									setDraft((d) => ({
										...d,
										categories: {
											...d.categories,
											[statusKey(p.externalId, status)]: category,
										},
									}))
								}
							/>
						))}
					</fieldset>
				) : null}
				<fieldset className={styles.fieldset}>
					<legend className={styles.groupTitle}>
						{t("import.review.people")}
					</legend>
					{preview.people.length === 0 ? (
						<p className={styles.note}>{t("import.review.noPeople")}</p>
					) : (
						<>
							<p className={styles.note}>{t("import.review.people.help")}</p>
							<ul className={styles.list}>
								{preview.people.map((person) => {
									const chosenId = draft.people[person.externalId] ?? null;
									const value =
										chosenId !== null && assignableIds.has(chosenId)
											? chosenId
											: UNASSIGNED;
									return (
										<li key={person.externalId} className={styles.reviewRow}>
											<span
												className={`${styles.choiceText} ${styles.reviewLabel}`}
											>
												<span>{person.name}</span>
												{person.email ? <small>{person.email}</small> : null}
											</span>
											<div className={styles.reviewPicker}>
												<Select
													aria-label={t("import.review.memberFor", {
														name: person.name,
													})}
													value={value}
													onValueChange={(next) =>
														setDraft((d) => ({
															...d,
															people: {
																...d.people,
																[person.externalId]:
																	next === UNASSIGNED ? null : next,
															},
														}))
													}
													options={[
														{
															value: UNASSIGNED,
															label: t("import.review.unassigned"),
														},
														...assignable.map((m) => ({
															value: m.user.id,
															label: m.user.name,
														})),
													]}
												/>
											</div>
										</li>
									);
								})}
							</ul>
						</>
					)}
				</fieldset>
				<div className={styles.actions}>
					<Button type="submit" variant="primary" loading={start.isPending}>
						{t("import.start")}
					</Button>
					<Button onClick={(e) => onDiscard(e.currentTarget)}>
						{t("import.discard")}
					</Button>
				</div>
			</form>
		</section>
	);
}

/** The statuses of one project of the file, each with its Pulso category. */
function StatusGroup({
	project,
	preview,
	categories,
	onCategory,
}: {
	project: ImportDraft["projects"][number];
	preview: ImportPreview;
	categories: ImportDraft["categories"];
	onCategory(status: string, category: StatusCategory): void;
}) {
	const t = useT();
	const id = useId();
	const statuses = preview.statuses.filter(
		(s) => s.projectExternalId === project.externalId,
	);
	const options = STATUS_CATEGORIES.map((c) => ({
		value: c,
		label: t(`statuses.category.${c}`),
	}));
	return (
		<fieldset className={`${styles.fieldset} ${styles.group}`}>
			<legend className={styles.groupTitle}>
				{t("import.review.statusesOf", { name: project.sourceName })}
			</legend>
			<ul className={styles.list}>
				{statuses.map((s) => {
					const archived = s.externalId === TRELLO_ARCHIVED_STATUS;
					return (
						<li key={s.externalId} className={styles.reviewRow}>
							<span className={styles.reviewLabel}>{s.name}</span>
							<div className={styles.reviewPicker}>
								<Select
									aria-label={t("statuses.categoryOf", { name: s.name })}
									{...(archived
										? { "aria-describedby": `${id}-${s.externalId}` }
										: {})}
									value={
										categories[statusKey(project.externalId, s.externalId)] ??
										s.category
									}
									onValueChange={(next) =>
										onCategory(s.externalId, next as StatusCategory)
									}
									options={options}
								/>
							</div>
							{archived ? (
								<p id={`${id}-${s.externalId}`} className={styles.hint}>
									{t("import.review.archived", { name: s.name })}
								</p>
							) : null}
						</li>
					);
				})}
			</ul>
		</fieldset>
	);
}
