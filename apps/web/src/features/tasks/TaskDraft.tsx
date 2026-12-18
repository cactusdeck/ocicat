import type { ProjectDetailDTO } from "@ocicat/shared";
import * as RadixDialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import {
	type FormEvent,
	type KeyboardEvent,
	type RefObject,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useNavigate } from "react-router";
import { useCustomFields } from "../../api/customFields";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import { patchTaskDescription, uploadTaskAttachment } from "../../api/tasks";
import { useTemplates } from "../../api/templates";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { CloseIcon } from "../../ui/icons";
import { ariaKeys, formatKeys } from "../../ui/shortcutKeys";
import { FormError } from "../common/FormError";
import { focusHeading } from "../common/focusHeading";
import { ProjectBadge } from "../projects/ProjectBadge";
import { useShell } from "../shell/ShellContext";
import { AttachmentDropZone } from "./AttachmentDropZone";
import { formatBytes } from "./AttachmentsSection";
import { DescriptionEditor, MAX_UPLOAD_BYTES } from "./DescriptionEditor";
import type { DraftGuard } from "./DraftChanged";
import { type DraftChips, DraftProperties } from "./DraftProperties";
import {
	descriptionForCreate,
	filesToUpload,
	uploadQueued,
	useDraftAttachments,
} from "./draftAttachments";
import { openTaskSheet } from "./peekHost";
import { SurfaceSwitch } from "./SurfaceSwitch";
import detail from "./TaskDetail.module.css";
import styles from "./TaskDraft.module.css";
import { TaskLayout } from "./TaskLayout";
import { TaskSurface } from "./TaskSurface";
import { TemplateNotes, TemplatePicker } from "./TemplatePicker";
import { defaultStatusId, useTaskDraft } from "./useTaskDraft";

/** Tells this code apart in the build: it loads with the screens that create tasks, never at startup. */
const CHUNK_MARKER = "ocicat-task-draft";

/** A new task has nobody else editing it: nothing to watch, nothing to keep if it goes away. */
const NO_GUARD: DraftGuard = {
	changed: false,
	begin: () => {},
	end: () => {},
	report: () => {},
};
const SUBMIT_KEYS = "mod+enter";

/**
 * A task being created, in the same sheet and layout as a task being viewed (`TaskSurface` +
 * `TaskLayout`, as a side panel or a centered window): title, description and files on the left,
 * the properties on the right, «Plantilla», «Crear otra» and «Crear tarea» at the foot.
 * Ctrl/⌘+Enter creates it from anywhere in the sheet. Every opening starts empty.
 */
export function TaskDraft({
	open,
	onOpenChange,
	project,
	returnFocusTo,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	project: ProjectDetailDTO;
	/** Where focus goes on close when the opener is gone (the shortcut's project picker). */
	returnFocusTo?: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const opener = useRef<HTMLElement | null>(null);
	const unsaved = useRef(false);
	const title = useRef<HTMLTextAreaElement>(null);
	// Before the sheet takes the focus: whoever had it gets it back on close.
	useLayoutEffect(() => {
		if (open)
			opener.current =
				document.activeElement instanceof HTMLElement
					? document.activeElement
					: null;
	}, [open]);
	const close = () => onOpenChange(false);
	return (
		<TaskSurface
			open={open}
			onClose={close}
			restoreFocus={() => {
				const to = returnFocusTo?.current ?? opener.current;
				if (to?.isConnected) to.focus();
				else focusHeading();
			}}
			hasUnsaved={() => unsaved.current}
			unsavedMessage={t("tasks.draft.unsaved")}
			guardEscape
			initialFocus={title}
			chunk={CHUNK_MARKER}
		>
			{/* Inside the sheet, so every opening starts from a clean task. */}
			<DraftSheet
				project={project}
				titleRef={title}
				unsaved={unsaved}
				onClose={close}
			/>
		</TaskSurface>
	);
}

function DraftSheet({
	project,
	titleRef,
	unsaved,
	onClose,
}: {
	project: ProjectDetailDTO;
	titleRef: RefObject<HTMLTextAreaElement | null>;
	/** Kept up to date for the sheet: something here would be lost by a click outside. */
	unsaved: { current: boolean };
	onClose(): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const navigate = useNavigate();
	const qc = useQueryClient();
	const { workspace } = useShell();
	const workspaceId = workspace?.id ?? "";
	const draft = useTaskDraft(project);
	const { values, set, errors } = draft;
	const files = useDraftAttachments();
	const people = useProjectPeople(project.id).data ?? [];
	const labels = useLabels(workspace?.id).data ?? [];
	const customFields = useCustomFields(project.id).data ?? [];
	const templates = useTemplates(project.id).data ?? [];
	const peopleById = useMemo(
		() => new Map(people.map((p) => [p.id, p])),
		[people],
	);
	const [chips, setChips] = useState<DraftChips>({ epic: null, parent: null });
	const [another, setAnother] = useState(false);
	// The editor starts from this text; a description replaced from outside (a template, the next
	// task) gets a new editor. While the person types, it is the editor's own.
	const [editorSeed, setEditorSeed] = useState({ key: 0, text: "" });
	const reseed = (text: string) =>
		setEditorSeed((seed) => ({ key: seed.key + 1, text }));
	const titleErrorId = useId();
	const dropped = files.queued.filter((q) => q.url === null);

	unsaved.current =
		draft.dirty ||
		files.queued.length > 0 ||
		values.statusId !== defaultStatusId(project) ||
		[
			values.startDate,
			values.dueDate,
			values.epicId,
			values.parentId,
			values.cycleId,
			values.milestoneId,
		].some((v) => v !== null);

	function applyTemplate(chosen: Parameters<typeof draft.applyTemplate>[0]) {
		draft.applyTemplate(chosen);
		reseed(chosen?.body.description ?? "");
	}

	function addFiles(list: File[]) {
		const fit = list.filter((file) => {
			if (file.size <= MAX_UPLOAD_BYTES) return true;
			toast.show({
				title: t("task.upload.tooBig", { name: file.name }),
				tone: "error",
			});
			return false;
		});
		if (fit.length > 0) files.add(fit);
	}

	async function create() {
		if (draft.pending) return;
		const md = draft.current().description;
		const queued = filesToUpload(md, files.queued);
		const task = await draft.submit({
			description: descriptionForCreate(md, queued),
		});
		if (!task) return;
		files.takeAll();
		// Not awaited, and tied to no screen: the files go up after the sheet has closed.
		if (queued.length > 0)
			void uploadQueued({
				taskId: task.id,
				description: task.description,
				files: queued,
				upload: (id, file, name) => uploadTaskAttachment(qc, id, file, name),
				patchDescription: (id, text) => patchTaskDescription(qc, id, text),
				toast,
				t,
			});
		toast.show({
			title: t("tasks.created", { ref: task.ref }),
			tone: "success",
			action: {
				label: t("tasks.open"),
				onSelect: () =>
					openTaskSheet(task.ref, () =>
						navigate(
							`/w/${workspace?.slug}/p/${project.key}/board?peek=${encodeURIComponent(task.ref)}`,
						),
					),
			},
		});
		if (!another) return onClose();
		draft.resetForAnother();
		// The pasted images went with the task: the next one starts without their links.
		if (queued.some((q) => q.url !== null)) {
			set({ description: "" });
			reseed("");
		}
		titleRef.current?.focus();
	}

	function onSubmit(event: FormEvent) {
		event.preventDefault();
		void create();
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
		event.preventDefault();
		void create();
	}

	// The title grows with what it holds, line by line (it wraps instead of scrolling sideways).
	// biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the title changes
	useLayoutEffect(() => {
		const box = titleRef.current;
		if (!box) return;
		box.style.height = "auto";
		box.style.height = `${box.scrollHeight}px`;
	}, [values.title, titleRef]);

	const titleError = errors.fieldErrors.title;
	return (
		<form
			ref={errors.formRef}
			className={styles.sheet}
			onSubmit={onSubmit}
			onKeyDown={onKeyDown}
			noValidate
		>
			<TaskLayout
				header={
					<div className={detail.top}>
						<div className={detail.crumbs}>
							<span className={styles.project}>
								<ProjectBadge project={project} />
							</span>
							<span aria-hidden="true" className={detail.crumbSep} />
							<RadixDialog.Title className={styles.heading}>
								{t("tasks.new")}
							</RadixDialog.Title>
						</div>
						<div className={detail.topActions}>
							<SurfaceSwitch />
							<RadixDialog.Close asChild>
								<Button size="sm" variant="ghost" aria-label={t("peek.close")}>
									<CloseIcon />
								</Button>
							</RadixDialog.Close>
						</div>
					</div>
				}
				title={
					<div className={styles.titleBox}>
						<textarea
							ref={titleRef}
							name="title"
							rows={1}
							className={styles.title}
							value={values.title}
							// A title is one line: what is pasted on several becomes one.
							onChange={(e) =>
								set({ title: e.target.value.replace(/\s*\n\s*/g, " ") })
							}
							onKeyDown={(e) => {
								// Enter creates the task, as in any one-line field of a form.
								if (
									e.key !== "Enter" ||
									e.shiftKey ||
									e.nativeEvent.isComposing
								)
									return;
								e.preventDefault();
								if (!(e.ctrlKey || e.metaKey)) void create();
							}}
							aria-label={t("tasks.dialog.title")}
							placeholder={t("tasks.draft.titlePlaceholder")}
							autoComplete="off"
							aria-invalid={titleError ? true : undefined}
							aria-describedby={titleError ? titleErrorId : undefined}
							// While a task is being created the title cannot change, so «Crear otra» never erases typing.
							readOnly={draft.pending}
						/>
						{titleError ? (
							<p id={titleErrorId} role="alert" className={detail.titleError}>
								{titleError}
							</p>
						) : null}
					</div>
				}
				notices={
					errors.formError || draft.template ? (
						<>
							<FormError message={errors.formError} />
							<TemplateNotes projectId={project.id} selected={draft.template} />
						</>
					) : undefined
				}
				column={
					<DraftProperties
						project={project}
						values={values}
						set={set}
						chips={chips}
						onChips={setChips}
						people={people}
						labels={labels}
						customFields={customFields}
						invalidFields={draft.invalidFields}
						workspaceId={workspaceId}
						datesError={errors.fieldErrors.dueDate}
					/>
				}
				document={
					<>
						<section className={detail.section}>
							<div className={detail.sectionHead}>
								<h3 className={detail.sectionTitle}>{t("task.description")}</h3>
							</div>
							<DescriptionEditor
								key={editorSeed.key}
								use="draft"
								initial={editorSeed.text}
								current={editorSeed.text}
								guard={NO_GUARD}
								people={peopleById}
								onSave={async () => true}
								onCancel={() => {}}
								onUpload={files.pasted}
								onChange={(description) => set({ description })}
							/>
						</section>
						<section className={detail.section}>
							<div className={detail.sectionHead}>
								<h3 className={detail.sectionTitle}>{t("task.attachments")}</h3>
							</div>
							{dropped.length > 0 ? (
								<ul className={`${detail.refList} ${styles.files}`}>
									{dropped.map((q) => (
										<li key={q.id} className={detail.refItem}>
											<div className={detail.fileInfo}>
												<span className={styles.fileName}>{q.name}</span>
												<span className={detail.muted}>
													{formatBytes(q.file.size, locale)}
												</span>
											</div>
											<Button
												size="sm"
												variant="ghost"
												aria-label={t("tasks.draft.removeFile", {
													name: q.name,
												})}
												onClick={() => files.remove(q.id)}
											>
												<CloseIcon size={14} />
											</Button>
										</li>
									))}
								</ul>
							) : null}
							<AttachmentDropZone onFiles={addFiles} />
						</section>
					</>
				}
				footer={
					<div className={styles.footer}>
						{templates.length > 0 ? (
							<div className={styles.template}>
								<TemplatePicker
									templates={templates}
									selected={draft.template}
									dirty={draft.dirty}
									onApply={applyTemplate}
								/>
							</div>
						) : null}
						<div className={styles.submit}>
							<label className={styles.another}>
								<input
									type="checkbox"
									checked={another}
									onChange={(e) => setAnother(e.target.checked)}
								/>
								{t("tasks.dialog.createAnother")}
							</label>
							<Button
								type="submit"
								variant="primary"
								loading={draft.pending}
								aria-keyshortcuts={ariaKeys(SUBMIT_KEYS)}
							>
								{t("tasks.dialog.create")}
								<span aria-hidden="true" className={styles.keys}>
									{formatKeys(SUBMIT_KEYS)}
								</span>
							</Button>
						</div>
					</div>
				}
			/>
		</form>
	);
}
