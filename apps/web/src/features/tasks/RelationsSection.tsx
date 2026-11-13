import type {
	ProjectDetailDTO,
	RelationDTO,
	RelationType,
	TaskDetailDTO,
} from "@cactusdeck/pulso-shared";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { useAddRelation, useRemoveRelation } from "../../api/tasks";
import { type MessageKey, useT } from "../../i18n";
import { Button, Select, useToast } from "../../ui";
import { CloseIcon, PlusIcon } from "../../ui/icons";
import { FormError } from "../common/FormError";
import { TaskChip } from "./TaskChip";
import styles from "./TaskDetail.module.css";
import { TaskPicker } from "./TaskPicker";

const TYPES: RelationType[] = ["blocks", "relates", "duplicates"];

/** Which of the five headings a relation belongs under (`relates` reads the same both ways). */
type Group = "blocks" | "blockedBy" | "relates" | "duplicates" | "duplicatedBy";
const GROUPS: Group[] = [
	"blocks",
	"blockedBy",
	"relates",
	"duplicates",
	"duplicatedBy",
];

function groupOf(relation: RelationDTO): Group {
	if (relation.type === "relates") return "relates";
	const outgoing = relation.direction === "outgoing";
	if (relation.type === "blocks") return outgoing ? "blocks" : "blockedBy";
	return outgoing ? "duplicates" : "duplicatedBy";
}

export function RelationsSection({
	task,
	project,
	workspaceId,
	slug,
	readOnly,
}: {
	task: TaskDetailDTO;
	project: ProjectDetailDTO | undefined;
	workspaceId: string;
	slug: string;
	readOnly: boolean;
}) {
	const t = useT();
	const toast = useToast();
	const add = useAddRelation(task.id);
	const remove = useRemoveRelation(task.id);
	const [adding, setAdding] = useState(false);
	const [type, setType] = useState<RelationType>("blocks");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const addButton = useRef<HTMLButtonElement>(null);
	const section = useRef<HTMLElement>(null);

	const grouped = GROUPS.map((group) => ({
		group,
		items: task.relations.filter((r) => groupOf(r) === group),
	})).filter((g) => g.items.length > 0);
	const hidden = task.hiddenRelationCount;

	function close() {
		setAdding(false);
		setError(null);
		queueMicrotask(() => addButton.current?.focus());
	}

	async function pick(ref: string) {
		setPending(true);
		setError(null);
		try {
			await add.mutateAsync({ type, taskId: ref });
			close();
		} catch (e) {
			setError(e instanceof Error ? e.message : t("errors.generic"));
		} finally {
			setPending(false);
		}
	}

	async function drop(relation: RelationDTO) {
		// The remove button leaves with its relation: focus the next one, else the previous, else "add".
		const buttons = [
			...(section.current?.querySelectorAll<HTMLElement>(
				"[data-remove-relation]",
			) ?? []),
		];
		const at = buttons.findIndex(
			(b) => b.dataset.removeRelation === relation.id,
		);
		const next = buttons[at + 1] ?? buttons[at - 1] ?? addButton.current;
		try {
			await remove.mutateAsync(relation.id);
			next?.focus();
		} catch (e) {
			toast.show({
				title: e instanceof Error ? e.message : t("errors.generic"),
				tone: "error",
			});
		}
	}

	return (
		<section
			ref={section}
			aria-labelledby="relations-title"
			className={styles.section}
		>
			<div className={styles.sectionHead}>
				<h2 id="relations-title" className={styles.sectionTitle}>
					{t("task.relations")}
				</h2>
				{adding || project === undefined ? null : (
					<Button
						ref={addButton}
						size="sm"
						disabled={readOnly}
						onClick={() => setAdding(true)}
					>
						<PlusIcon />
						{t("task.relations.add")}
					</Button>
				)}
			</div>
			{grouped.length === 0 && hidden === 0 && !adding ? (
				<p className={styles.muted}>{t("task.relations.empty")}</p>
			) : null}
			{grouped.map(({ group, items }) => (
				<div key={group} className={styles.relGroup}>
					<h3 className={styles.relTitle}>
						{t(`task.relations.${group}` satisfies MessageKey)}
					</h3>
					<ul className={styles.refList}>
						{items.map((relation) => (
							<li key={relation.id} className={styles.refItem}>
								<Link
									to={`/w/${slug}/t/${relation.task.ref}`}
									className={styles.refLink}
								>
									<TaskChip task={relation.task} />
								</Link>
								<Button
									size="sm"
									variant="ghost"
									disabled={readOnly}
									data-remove-relation={relation.id}
									aria-label={t("task.relations.remove", {
										ref: relation.task.ref,
									})}
									onClick={() => void drop(relation)}
								>
									<CloseIcon size={14} />
								</Button>
							</li>
						))}
					</ul>
				</div>
			))}
			{hidden > 0 ? (
				<p className={styles.muted}>
					{hidden === 1
						? t("task.relations.hiddenOne")
						: t("task.relations.hidden", { count: hidden })}
				</p>
			) : null}
			{adding && project ? (
				// biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the form from any control inside it
				<div
					className={styles.relAdd}
					onKeyDown={(event) => {
						if (event.key === "Escape" && !pending) {
							event.stopPropagation();
							close();
						}
					}}
				>
					<FormError message={error} />
					<div className={styles.relAddRow}>
						<Select
							aria-label={t("task.relations.type")}
							value={type}
							disabled={pending}
							onValueChange={(v) => setType(v as RelationType)}
							options={TYPES.map((value) => ({
								value,
								label: t(`task.relations.${value}` satisfies MessageKey),
							}))}
						/>
						<TaskPicker
							autoFocus
							workspaceId={workspaceId}
							project={project}
							excludeId={task.id}
							disabled={pending}
							label={t("task.picker.label")}
							onPick={(picked) => void pick(picked.ref)}
						/>
						<Button disabled={pending} onClick={close}>
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			) : null}
		</section>
	);
}
