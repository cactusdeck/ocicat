import type { ViewConfig, ViewDTO } from "@ocicat/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDeleteView, useUpdateView, useViews } from "../../api/views";
import { useExtensionLayouts } from "../../extensions/Slot";
import { useT } from "../../i18n";
import { Button, Menu, type MenuItem, useMenuDialog, useToast } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { Notice } from "../common/Notice";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { filterSentence } from "./filterSentence";
import { SaveViewDialog } from "./SaveViewDialog";
import { type Scope, scopeLookups } from "./TaskScope";
import styles from "./ViewPicker.module.css";
import { sameConfig } from "./viewConfig";
import { openableLayout, type ViewState } from "./viewState";

/**
 * The saved views of a scope, next to the filter bar: a menu with the person's own and the shared
 * ones, and what can be done with the current one (save, save as new, rename, share, delete). The
 * address stays the source of truth: `?view=` only says where it started, and "Cambios sin guardar"
 * means the address now describes something else than the saved config.
 *
 * `scope.project` decides where the views live (a project's, or the whole workspace's) and the
 * wording of sharing. `ready` is false while the names the filter needs are still loading.
 */
export function ViewPicker({
	scope,
	view,
	ready,
}: {
	scope: Scope;
	view: ViewState;
	ready: boolean;
}) {
	const t = useT();
	const toast = useToast();
	// In a project, sharing is `project.write` (its `rights`); on a workspace page, its role decides.
	const { isGuest } = useShell();
	const rights = useProjectRights(scope.project);
	const { workspace, project } = scope;
	const views = useViews({ workspaceId: workspace.id, projectId: project?.id });
	const update = useUpdateView(workspace.id);
	const remove = useDeleteView(workspace.id);
	const saveAs = useMenuDialog();
	const renaming = useMenuDialog();
	const confirm = useTargetDialog<ViewDTO>();
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [gone, setGone] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const { viewId, open, setViewId, config } = view;

	const archived = project?.archivedAt != null;
	const canShare = project ? rights.write : !isGuest;
	const notSharedBecause = isGuest ? "guest" : "rights";
	const list = views.data;
	const current = viewId ? list?.find((v) => v.id === viewId) : undefined;
	const layouts = useExtensionLayouts();
	/**
	 * A view keeps the layout it was saved with where the page has a route for each layout (a
	 * project's pages, the workspace's list and board); elsewhere it opens as a list. An extension's
	 * layout is a project's, and only while the extension brings it: otherwise, the list too.
	 */
	const routed = project !== undefined || view.routesLayouts;
	const target = (v: ViewDTO): ViewConfig => {
		const brought = (layout: string) =>
			project !== undefined && layouts.some((l) => l.layout === layout);
		return routed &&
			openableLayout(v.config.layout, brought) === v.config.layout
			? v.config
			: { ...v.config, layout: "list" };
	};
	const dirty =
		current !== undefined &&
		!sameConfig(config, target(current), { ignoreLayout: !routed });

	// A `?view=` that names nothing the person can see: say so once and go back to the default view.
	const mountedAt = useRef(Date.now());
	const rechecked = useRef(new Set<string>());
	const leaving = useRef<string | null>(null);
	useEffect(() => {
		if (!viewId || current || !views.isSuccess || views.isFetching) return;
		if (viewId === leaving.current) return;
		// A list cached before this page opened may just be old: ask once before saying it is gone.
		if (
			views.dataUpdatedAt < mountedAt.current &&
			!rechecked.current.has(viewId)
		) {
			rechecked.current.add(viewId);
			void views.refetch();
			return;
		}
		setGone(true);
		setViewId(null);
	}, [viewId, current, views, setViewId]);
	useEffect(() => {
		if (viewId && current) setGone(false);
	}, [viewId, current]);

	// A link that names a view and nothing else ("?view=…") means "open it": applied once per page.
	const applied = useRef<string | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per view, on arrival
	useEffect(() => {
		if (!current || applied.current === current.id) return;
		applied.current = current.id;
		if (!view.isDefault) return;
		const wanted = target(current);
		if (sameConfig(config, wanted, { ignoreLayout: !routed })) return;
		open(wanted, current.id, { replace: true });
	}, [current]);

	const lookups = useMemo(() => scopeLookups(scope), [scope]);
	const usesMissing =
		ready &&
		current !== undefined &&
		!current.broken &&
		filterSentence(config.filter, lookups, t).some((c) =>
			c.values.some((v) => v.missing),
		);

	async function save() {
		if (!current) return;
		try {
			await update.mutateAsync({ id: current.id, config });
			// The strip (and the button that was used) is gone now.
			trigger.current?.focus();
			toast.show({ title: t("views.toast.saved"), tone: "success" });
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	async function toggleShared(next: ViewDTO) {
		try {
			await update.mutateAsync({ id: next.id, shared: !next.shared });
			toast.show({
				title: t(next.shared ? "views.toast.unshared" : "views.toast.shared"),
				tone: "success",
			});
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	async function doDelete() {
		const doomed = confirm.item;
		if (!doomed) return;
		setDeleteError(null);
		leaving.current = doomed.id;
		try {
			await remove.mutateAsync(doomed.id);
			if (viewId === doomed.id) setViewId(null);
			toast.show({
				title: t("views.toast.deleted", { name: doomed.name }),
				tone: "success",
			});
			confirm.finish();
		} catch (e) {
			leaving.current = null;
			setDeleteError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const canEdit = current?.canEdit === true;
	const mine = (list ?? []).filter((v) => !v.shared);
	const shared = (list ?? []).filter((v) => v.shared);
	const viewItem = (v: ViewDTO): MenuItem => ({
		id: `view-${v.id}`,
		label: v.name,
		checked: v.id === current?.id,
		onSelect: () => open(target(v), v.id),
	});
	const items: MenuItem[] = [];
	if (views.isError) {
		items.push({
			id: "load-error",
			label: t("views.loadError"),
			disabled: true,
			onSelect: () => {},
		});
	} else if (list && mine.length + shared.length === 0) {
		items.push({
			id: "empty",
			label: t("views.menu.empty"),
			disabled: true,
			onSelect: () => {},
		});
	}
	if (mine.length > 0)
		items.push({ heading: t("views.menu.mine") }, ...mine.map(viewItem));
	if (shared.length > 0)
		items.push({ heading: t("views.menu.shared") }, ...shared.map(viewItem));
	const actions: MenuItem[] = [];
	if (!archived)
		actions.push({
			id: "save-as",
			label: t("views.saveAs"),
			onSelect: saveAs.openFrom,
		});
	if (current && canEdit && !archived)
		actions.push({
			id: "rename",
			label: t("views.rename"),
			onSelect: renaming.openFrom,
		});
	if (current?.mine && !archived && (current.shared || canShare))
		actions.push({
			id: "toggle-share",
			label: current.shared
				? t("views.unshare")
				: t(project ? "views.share.project" : "views.share.workspace"),
			onSelect: () => void toggleShared(current),
		});
	// The owner may always delete their view, as the server allows, also when
	// they may no longer edit it (shared where they lost the right to share,
	// or in an archived project).
	if (current && (current.mine || canEdit))
		actions.push({
			id: "delete",
			label: t("views.delete"),
			tone: "danger",
			onSelect: confirm.openFor(current),
		});
	if (actions.length > 0) items.push({ separator: true }, ...actions);

	const label = current
		? current.name
		: viewId && !views.isError
			? t("common.loading")
			: t("views.untitled");
	return (
		<>
			{/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own box and legend */}
			<div
				className={styles.picker}
				role="group"
				aria-label={t("views.picker.label")}
			>
				<Menu
					trigger={
						<Button ref={trigger} size="sm" className={styles.trigger}>
							<span className={styles.name}>{label}</span>
							<ChevronDownIcon size={14} />
						</Button>
					}
					items={items}
				/>
				{current ? (
					<div className={styles.strip}>
						{/* Always there, so a screen reader hears the text arrive. */}
						<span role="status" className={styles.dirty}>
							{dirty ? t("views.dirty") : null}
						</span>
						{dirty ? (
							<>
								{canEdit && !archived ? (
									<Button
										size="sm"
										variant="primary"
										loading={update.isPending}
										onClick={() => void save()}
									>
										{t("views.save")}
									</Button>
								) : null}
								{archived ? null : (
									<Button
										size="sm"
										onClick={() => saveAs.openFrom({ triggerRef: trigger })}
									>
										{t("views.saveAs")}
									</Button>
								)}
								<Button
									size="sm"
									variant="ghost"
									onClick={() => {
										// The discarded edits leave the history too: Back must not bring them back.
										open(target(current), current.id, { replace: true });
										trigger.current?.focus();
									}}
								>
									{t("views.discard")}
								</Button>
							</>
						) : null}
					</div>
				) : null}
			</div>
			{gone || current?.broken || usesMissing ? (
				<div className={styles.notices}>
					{gone ? <Notice>{t("views.notice.gone")}</Notice> : null}
					{current?.broken ? <Notice>{t("views.notice.broken")}</Notice> : null}
					{usesMissing ? <Notice>{t("views.notice.missing")}</Notice> : null}
				</div>
			) : null}
			<SaveViewDialog
				{...saveAs.dialogProps}
				workspaceId={workspace.id}
				projectId={project?.id ?? null}
				config={config}
				canShare={canShare}
				notSharedBecause={notSharedBecause}
				onSaved={(saved) => {
					setViewId(saved.id);
					toast.show({
						title: t("views.toast.created", { name: saved.name }),
						tone: "success",
					});
				}}
			/>
			<SaveViewDialog
				{...renaming.dialogProps}
				workspaceId={workspace.id}
				projectId={project?.id ?? null}
				config={config}
				rename={current}
				canShare={canShare}
				notSharedBecause={notSharedBecause}
				onSaved={() =>
					toast.show({ title: t("views.toast.renamed"), tone: "success" })
				}
			/>
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("views.deleteTitle", { name: confirm.item?.name ?? "" })}
				description={t(
					confirm.item?.shared
						? "views.deleteHelpShared"
						: "views.deleteHelpPersonal",
				)}
				confirmLabel={t("views.delete")}
				pending={remove.isPending}
				error={deleteError}
				onConfirm={() => void doDelete()}
			/>
		</>
	);
}
