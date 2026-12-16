import {
	type CreateStatusInput,
	generateKeyBetween,
	type ProjectDetailDTO,
	type StatusDTO,
	type UpdateStatusInput,
} from "@ocicat/shared";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import {
	useCreateStatus,
	useMoveStatus,
	useUpdateStatus,
} from "../../api/projects";
import { useT } from "../../i18n";
import { type MenuSelectContext, useToast } from "../../ui";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { DeleteStatusDialog } from "../projects/settings/DeleteStatusDialog";
import { categoryKey } from "../projects/settings/statusCategories";

/** One step to the left (-1) or to the right (1). */
export type Side = -1 | 1;

/**
 * What a project's board offers whoever may manage its statuses (`project.manage`): its columns are
 * added, renamed, recoloured, limited, reordered and deleted right there. Without it there is none.
 */
export interface ColumnTools {
	/** The columns in board order. */
	statuses: readonly StatusDTO[];
	/** Adds a column; rejects with the server's error, which the form shows. */
	create(input: CreateStatusInput): Promise<StatusDTO>;
	/** Changes a column; rejects with the server's error, already shown in a toast. */
	update(status: StatusDTO, patch: UpdateStatusInput): Promise<StatusDTO>;
	/** Puts `status` right after `afterStatusId` (first with null); it shows there at once. */
	move(status: StatusDTO, afterStatusId: string | null): Promise<void>;
	/**
	 * Where one step to `side` puts `status` inside its group (the status it would go after, null
	 * for first), or undefined at the group's edge: a column never leaves its group.
	 */
	stepTarget(status: StatusDTO, side: Side): string | null | undefined;
	/** One step to `side` inside its group, said in a toast. */
	step(status: StatusDTO, side: Side): void;
	/** A column dropped in another group: it stays, and the toast says why. */
	refuse(status: StatusDTO): void;
	/** Opens the delete dialog, which asks where its tasks go. */
	remove(status: StatusDTO): (context: MenuSelectContext) => void;
	/** The name of a status's group ("En curso"). */
	groupOf(status: StatusDTO): string;
}

const Tools = createContext<ColumnTools | null>(null);

/** The column tools of the board, or null where the person cannot manage the statuses. */
export function useColumnTools(): ColumnTools | null {
	return useContext(Tools);
}

const isDetail = (q: { queryKey: readonly unknown[] }) =>
	q.queryKey[0] === "workspaces" &&
	q.queryKey[2] === "projects" &&
	q.queryKey[3] === "detail";

/**
 * The project's details with `id` already in its new place, as the server will put it (the same
 * key between the same neighbours), so a dropped column does not jump back while the answer comes.
 */
export function withStatusMoved(
	project: ProjectDetailDTO,
	id: string,
	afterStatusId: string | null,
): ProjectDetailDTO {
	if (!project.statuses.some((s) => s.id === id)) return project;
	const others = [...project.statuses]
		.filter((s) => s.id !== id)
		.sort((a, b) =>
			a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
		);
	const at =
		afterStatusId === null
			? -1
			: others.findIndex((s) => s.id === afterStatusId);
	if (at < 0 && afterStatusId !== null) return project;
	const position = generateKeyBetween(
		others[at]?.position ?? null,
		others[at + 1]?.position ?? null,
	);
	return {
		...project,
		statuses: project.statuses
			.map((s) => (s.id === id ? { ...s, position } : s))
			.sort((a, b) =>
				a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
			),
	};
}

async function placeAtOnce(
	qc: QueryClient,
	id: string,
	afterStatusId: string | null,
) {
	await qc.cancelQueries({ predicate: isDetail });
	qc.setQueriesData<ProjectDetailDTO>({ predicate: isDetail }, (old) =>
		old ? withStatusMoved(old, id, afterStatusId) : old,
	);
}

/** The status `status` would go after one step to `side` inside its group (see `ColumnTools.stepTarget`). */
export function stepTargetOf(
	statuses: readonly StatusDTO[],
	status: StatusDTO,
	side: Side,
): string | null | undefined {
	const group = statuses.filter((s) => s.category === status.category);
	const at = group.findIndex((s) => s.id === status.id);
	const neighbour = group[at + side];
	if (at < 0 || !neighbour) return undefined;
	if (side === 1) return neighbour.id;
	const overall = statuses.findIndex((s) => s.id === neighbour.id);
	return statuses[overall - 1]?.id ?? null;
}

/**
 * Gives the board its column tools (see `ColumnTools`) and keeps the delete dialog. Render it only
 * for whoever may manage the project's statuses, on a project that is not archived.
 */
export function ColumnToolsProvider({
	projectId,
	statuses,
	children,
}: {
	projectId: string;
	/** The columns in board order. */
	statuses: readonly StatusDTO[];
	children: ReactNode;
}) {
	const t = useT();
	const qc = useQueryClient();
	const toast = useToast();
	const create = useCreateStatus(projectId);
	const update = useUpdateStatus(projectId);
	const move = useMoveStatus(projectId);
	const removal = useTargetDialog<StatusDTO>();
	const { mutateAsync: createAsync } = create;
	const { mutateAsync: updateAsync } = update;
	const { mutateAsync: moveAsync } = move;
	const { openFor } = removal;

	const tools = useMemo<ColumnTools>(() => {
		const fail = (e: unknown) =>
			toast.show({ title: describeError(e).form ?? "", tone: "error" });
		const groupOf = (status: StatusDTO) => t(categoryKey(status.category));
		const moveTo = async (status: StatusDTO, afterStatusId: string | null) => {
			await placeAtOnce(qc, status.id, afterStatusId);
			try {
				await moveAsync({ id: status.id, afterStatusId });
			} catch (e) {
				// The answer puts it back where the server has it.
				void qc.invalidateQueries({ predicate: isDetail });
				fail(e);
				throw e;
			}
		};
		return {
			statuses,
			create: (input) => createAsync(input),
			update: (status, patch) =>
				updateAsync({ id: status.id, ...patch }).catch((e: unknown) => {
					fail(e);
					throw e;
				}),
			move: moveTo,
			stepTarget: (status, side) => stepTargetOf(statuses, status, side),
			step: (status, side) => {
				const target = stepTargetOf(statuses, status, side);
				if (target === undefined) return;
				const group = statuses.filter((s) => s.category === status.category);
				const at = group.findIndex((s) => s.id === status.id) + side;
				moveTo(status, target).then(
					() =>
						toast.show({
							title: t("statuses.moved", {
								name: status.name,
								position: at + 1,
								total: group.length,
							}),
							tone: "info",
						}),
					() => {},
				);
			},
			refuse: (status) =>
				toast.show({
					title: t("board.columns.refusedTitle", {
						name: status.name,
						group: groupOf(status),
					}),
					description: t("board.columns.refusedHelp"),
					tone: "info",
				}),
			remove: (status) => openFor(status),
			groupOf,
		};
	}, [statuses, createAsync, updateAsync, moveAsync, openFor, qc, t, toast]);

	return (
		<Tools.Provider value={tools}>
			{children}
			<DeleteStatusDialog
				control={removal}
				projectId={projectId}
				statuses={statuses}
			/>
		</Tools.Provider>
	);
}
