import {
	type ColorName,
	CreateStatusInput,
	type StatusCategory,
	type StatusDTO,
} from "@ocicat/shared";
import { type FormEvent, useEffect, useState } from "react";
import {
	useCreateStatus,
	useDeleteStatus,
	useMoveStatus,
	useUpdateStatus,
} from "../../../api/projects";
import { type MessageKey, useT } from "../../../i18n";
import { Button, Dialog, Field, Input, Select, useToast } from "../../../ui";
import { ArrowDownIcon, ArrowUpIcon } from "../../../ui/icons";
import { ColorPopover } from "../../common/ColorPopover";
import { FormError } from "../../common/FormError";
import { InlineName } from "../../common/InlineName";
import { SectionHeader } from "../../common/SectionHeader";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { useTargetDialog } from "../../common/useTargetDialog";
import { describeError, validate } from "../../common/validation";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import styles from "./ProjectSettings.module.css";
import { WipLimitField } from "./WipLimitField";

const CATEGORIES = ["unstarted", "started", "done", "canceled"] as const;
const DEFAULT_COLOR: Record<StatusCategory, ColorName> = {
	unstarted: "gray",
	started: "amber",
	done: "green",
	canceled: "gray",
};
const categoryKey = (c: StatusCategory): MessageKey =>
	`statuses.category.${c}` as MessageKey;

/** The project's statuses by category: rename, recolour, recategorise, reorder, add and delete. */
export default function StatusesPage() {
	const t = useT();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const update = useUpdateStatus(project.id);
	const move = useMoveStatus(project.id);
	const remove = useTargetDialog<StatusDTO>();
	const toast = useToast();
	const [error, setError] = useState<string | null>(null);
	/** The row and button that just moved a status: focus must not stay on a button that became disabled. */
	const [moved, setMoved] = useState<{ id: string; dir: "up" | "down" } | null>(
		null,
	);
	useDocumentTitle(
		`${t("projectSettings.statuses")} · ${project.name}`,
		workspace?.name,
	);

	const sorted = [...project.statuses].sort((a, b) =>
		a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the statuses arrive, so the button is enabled by then
	useEffect(() => {
		if (!moved) return;
		const target = document.querySelector<HTMLButtonElement>(
			`[data-move="${moved.id}:${moved.dir}"]`,
		);
		if (target && !target.disabled) {
			target.focus();
			setMoved(null);
		}
	}, [moved, project.statuses]);

	/** Runs a change and shows the server's message when it is refused. */
	async function attempt(action: () => Promise<unknown>) {
		setError(null);
		try {
			await action();
		} catch (e) {
			setError(describeError(e).form ?? null);
			throw e;
		}
	}
	const quiet = (action: () => Promise<unknown>) =>
		attempt(action).catch(() => {});

	/** Moves `status` one place within its category: `afterStatusId` is the status it ends up behind. */
	function shift(status: StatusDTO, direction: -1 | 1) {
		const group = sorted.filter((s) => s.category === status.category);
		const at = group.findIndex((s) => s.id === status.id);
		const neighbour = group[at + direction];
		if (!neighbour) return;
		const overall = sorted.findIndex((s) => s.id === neighbour.id);
		const afterStatusId =
			direction === 1 ? neighbour.id : (sorted[overall - 1]?.id ?? null);
		return quiet(async () => {
			await move.mutateAsync({ id: status.id, afterStatusId });
			// The pressed button is disabled when the status reached the edge: use the other one.
			const atEdge =
				direction === -1
					? at + direction === 0
					: at + direction === group.length - 1;
			const pressed = direction === -1 ? "up" : "down";
			setMoved({
				id: status.id,
				dir: atEdge ? (pressed === "up" ? "down" : "up") : pressed,
			});
			toast.show({
				title: t("statuses.moved", {
					name: status.name,
					position: at + direction + 1,
					total: group.length,
				}),
				tone: "info",
			});
		});
	}

	return (
		<div className={`${styles.card} ${styles.wide}`}>
			<SectionHeader
				title={t("projectSettings.statuses")}
				description={t("statuses.help")}
			/>
			<FormError message={error} />
			{CATEGORIES.map((category) => {
				const group = sorted.filter((s) => s.category === category);
				return (
					<section
						key={category}
						className={styles.group}
						aria-labelledby={`status-group-${category}`}
					>
						<h3 id={`status-group-${category}`} className={styles.groupTitle}>
							{t(categoryKey(category))}
						</h3>
						<ul className={styles.list}>
							{group.map((status, index) => (
								<li key={status.id} className={styles.statusRow}>
									<ColorPopover
										value={status.color}
										label={t("statuses.colorOf", { name: status.name })}
										onChange={(color) =>
											quiet(() => update.mutateAsync({ id: status.id, color }))
										}
									/>
									<div className={styles.grow}>
										<InlineName
											value={status.name}
											maxLength={40}
											label={t("statuses.nameOf", { name: status.name })}
											onSave={(name) =>
												attempt(() =>
													update.mutateAsync({ id: status.id, name }),
												)
											}
										/>
									</div>
									<div className={styles.category}>
										<Select
											aria-label={t("statuses.categoryOf", {
												name: status.name,
											})}
											value={status.category}
											options={CATEGORIES.map((c) => ({
												value: c,
												label: t(categoryKey(c)),
											}))}
											onValueChange={(next) =>
												quiet(() =>
													update.mutateAsync({
														id: status.id,
														category: next as StatusCategory,
													}),
												)
											}
										/>
									</div>
									<WipLimitField
										name={status.name}
										value={status.wipLimit}
										onSave={(wipLimit) =>
											attempt(() =>
												update.mutateAsync({ id: status.id, wipLimit }),
											)
										}
										onInvalid={setError}
									/>
									<span className={styles.count}>
										{t("statuses.tasks", { count: status.taskCount })}
									</span>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("statuses.upOf", { name: status.name })}
										data-move={`${status.id}:up`}
										disabled={index === 0}
										title={t("statuses.up")}
										onClick={() => shift(status, -1)}
									>
										<ArrowUpIcon />
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("statuses.downOf", { name: status.name })}
										data-move={`${status.id}:down`}
										disabled={index === group.length - 1}
										title={t("statuses.down")}
										onClick={() => shift(status, 1)}
									>
										<ArrowDownIcon />
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("statuses.deleteOf", { name: status.name })}
										onClick={(e) =>
											remove.openFor(status)({
												triggerRef: { current: e.currentTarget },
											})
										}
									>
										{t("statuses.delete")}
									</Button>
								</li>
							))}
						</ul>
						<AddStatus
							projectId={project.id}
							category={category}
							onError={setError}
						/>
					</section>
				);
			})}
			<DeleteStatusDialog
				control={remove}
				projectId={project.id}
				statuses={sorted}
			/>
		</div>
	);
}

function AddStatus({
	projectId,
	category,
	onError,
}: {
	projectId: string;
	category: StatusCategory;
	onError(message: string | null): void;
}) {
	const t = useT();
	const create = useCreateStatus(projectId);
	const [name, setName] = useState("");
	const [invalid, setInvalid] = useState<string | undefined>();
	const label = t("statuses.addIn", { category: t(categoryKey(category)) });

	async function submit(event: FormEvent) {
		event.preventDefault();
		onError(null);
		const result = validate(
			CreateStatusInput,
			{ name, category, color: DEFAULT_COLOR[category] },
			["name"],
		);
		if (!result.ok)
			return setInvalid(result.errors.name ?? t("validation.invalid"));
		setInvalid(undefined);
		try {
			await create.mutateAsync(result.data);
			setName("");
		} catch (e) {
			onError(describeError(e).form ?? null);
		}
	}

	return (
		<form className={styles.addForm} onSubmit={submit} noValidate>
			<Field label={label} error={invalid}>
				<Input
					value={name}
					maxLength={40}
					autoComplete="off"
					placeholder={t("statuses.addPlaceholder")}
					onChange={(e) => setName(e.target.value)}
				/>
			</Field>
			<Button type="submit" loading={create.isPending}>
				{t("statuses.add")}
			</Button>
		</form>
	);
}

function DeleteStatusDialog({
	control,
	projectId,
	statuses,
}: {
	control: ReturnType<typeof useTargetDialog<StatusDTO>>;
	projectId: string;
	statuses: StatusDTO[];
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteStatus(projectId);
	const status = control.item;
	const options = statuses.filter((s) => s.id !== status?.id);
	// Another status of the same category first, otherwise the first one there is.
	const preferred =
		options.find((s) => s.category === status?.category) ?? options[0];
	const [replacement, setReplacement] = useState("");
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (control.open) {
			setReplacement(preferred?.id ?? "");
			setError(null);
		}
	}, [control.open, preferred?.id]);

	async function confirm() {
		if (!status || !replacement) return;
		setError(null);
		try {
			await remove.mutateAsync({ id: status.id, replacementId: replacement });
			toast.show({
				title: t("statuses.deleted", { name: status.name }),
				tone: "success",
			});
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<Dialog
			{...control.dialogProps}
			title={t("statuses.deleteTitle", { name: status?.name ?? "" })}
			description={t("statuses.deleteHelp", { count: status?.taskCount ?? 0 })}
			footer={
				<>
					<Button onClick={control.close}>{t("common.cancel")}</Button>
					<Button variant="danger" loading={remove.isPending} onClick={confirm}>
						{t("statuses.delete")}
					</Button>
				</>
			}
		>
			<div className={styles.dialogBody}>
				<FormError message={error} />
				<Field label={t("statuses.replacement")}>
					<Select
						value={replacement}
						onValueChange={setReplacement}
						options={options.map((s) => ({ value: s.id, label: s.name }))}
					/>
				</Field>
			</div>
		</Dialog>
	);
}
