import {
	type AdminWorkspaceDTO,
	CreateWorkspaceInput,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
	useClaimWorkspace,
	useCreateWorkspace,
	useInstanceWorkspaces,
} from "../../api/admin";
import { useT } from "../../i18n";
import { Button, Dialog, Field, Input, Menu, useToast } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { FormError } from "../common/FormError";
import { SectionHeader } from "../common/SectionHeader";
import { SkeletonRows } from "../common/SkeletonRows";
import { ErrorState } from "../common/states";
import tableStyles from "../common/table.module.css";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { describeError, validate } from "../common/validation";
import settings from "../settings/Settings.module.css";
import { useShell } from "../shell/ShellContext";
import styles from "./Admin.module.css";

export default function WorkspacesPage() {
	const t = useT();
	const { me } = useShell();
	const list = useInstanceWorkspaces();
	const claim = useClaimWorkspace();
	const toast = useToast();
	const navigate = useNavigate();
	const [createOpen, setCreateOpen] = useState(false);
	const createButton = useRef<HTMLButtonElement>(null);
	useDocumentTitle(t("admin.workspaces.title"), t("admin.title"));
	const adminOf = new Set(
		me.workspaces.filter((w) => w.role === "admin").map((w) => w.workspace.id),
	);

	async function onClaim(row: AdminWorkspaceDTO) {
		try {
			await claim.mutateAsync(row.workspace.slug);
			toast.show({
				title: t("admin.workspaces.claimed", { name: row.workspace.name }),
				tone: "success",
			});
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	return (
		<section>
			<SectionHeader
				title={t("admin.workspaces.title")}
				description={t("admin.workspaces.description")}
				actions={
					<Button
						ref={createButton}
						variant="primary"
						onClick={() => setCreateOpen(true)}
					>
						{t("admin.workspaces.create")}
					</Button>
				}
			/>
			<div className={tableStyles.wrap}>
				{list.isError ? (
					<ErrorState
						message={t("admin.workspaces.loadError")}
						onRetry={() => list.refetch()}
					/>
				) : (
					<table
						className={tableStyles.table}
						aria-busy={list.isPending || undefined}
					>
						<caption className={settings.srOnly}>
							{t("admin.workspaces.title")}
						</caption>
						<thead>
							<tr>
								<th scope="col">{t("admin.workspaces.col.name")}</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.workspaces.col.address")}
								</th>
								<th scope="col">{t("admin.workspaces.col.members")}</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.workspaces.col.admins")}
								</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.workspaces.col.projects")}
								</th>
								<th scope="col" className={tableStyles.actions}>
									<span className={settings.srOnly}>
										{t("admin.workspaces.col.actions")}
									</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{list.isPending ? (
								<SkeletonRows cols={6} />
							) : (
								list.data.map((row) => {
									const { workspace } = row;
									return (
										<tr key={workspace.id}>
											<td>
												<div className={styles.wsName}>
													<span className={tableStyles.personName}>
														{workspace.name}
													</span>
													{row.activeAdminCount === 0 ? (
														<span className={`${styles.chip} ${styles.warn}`}>
															{t("admin.workspaces.noAdmin")}
														</span>
													) : null}
												</div>
											</td>
											<td
												className={`${tableStyles.hideSmall} ${styles.address}`}
											>
												{workspace.slug}
											</td>
											<td className={styles.num}>{row.memberCount}</td>
											<td className={`${tableStyles.hideSmall} ${styles.num}`}>
												{row.activeAdminCount}
											</td>
											<td className={`${tableStyles.hideSmall} ${styles.num}`}>
												{row.projectCount}
											</td>
											<td className={tableStyles.actions}>
												<Menu
													align="end"
													trigger={
														<Button
															variant="ghost"
															size="sm"
															aria-label={t("admin.workspaces.actionsOf", {
																name: workspace.name,
															})}
														>
															<MoreIcon />
														</Button>
													}
													items={[
														{
															id: "members",
															label: t("admin.workspaces.openMembers"),
															onSelect: () =>
																navigate(
																	`/w/${workspace.slug}/settings/members`,
																),
														},
														...(adminOf.has(workspace.id)
															? []
															: [
																	{
																		id: "claim",
																		label: t("admin.workspaces.claim"),
																		onSelect: () => void onClaim(row),
																	},
																]),
													]}
												/>
											</td>
										</tr>
									);
								})
							)}
						</tbody>
					</table>
				)}
			</div>
			<CreateWorkspaceDialog
				open={createOpen}
				onOpenChange={setCreateOpen}
				returnFocusTo={createButton}
			/>
		</section>
	);
}

const FIELDS = ["name", "slug"] as const;

function CreateWorkspaceDialog({
	open,
	onOpenChange,
	returnFocusTo,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const toast = useToast();
	const create = useCreateWorkspace();
	const form = useFormErrors(FIELDS);
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");

	function close(next: boolean) {
		if (!next) {
			form.clear();
			setName("");
			setSlug("");
		}
		onOpenChange(next);
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (create.isPending) return;
		const result = validate(
			CreateWorkspaceInput,
			{ name, ...(slug.trim() ? { slug: slug.trim() } : {}) },
			["name"],
		);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			const created = await create.mutateAsync(result.data);
			toast.show({
				title: t("admin.workspaces.created", { name: created.name }),
				tone: "success",
			});
			close(false);
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={close}
			returnFocusTo={returnFocusTo}
			title={t("admin.workspaces.createTitle")}
			footer={
				<>
					<Button onClick={() => close(false)}>{t("common.cancel")}</Button>
					<Button
						type="submit"
						form="create-workspace-form"
						variant="primary"
						loading={create.isPending}
					>
						{t("admin.workspaces.create")}
					</Button>
				</>
			}
		>
			<form
				id="create-workspace-form"
				ref={form.formRef}
				className={settings.dialogBody}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				<Field
					label={t("admin.workspaces.name")}
					error={form.fieldErrors.name}
					required
				>
					<Input
						name="name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						autoComplete="off"
					/>
				</Field>
				<Field
					label={t("admin.workspaces.slug")}
					hint={t("admin.workspaces.slugHint")}
					error={form.fieldErrors.slug}
				>
					<Input
						name="slug"
						value={slug}
						autoCapitalize="none"
						spellCheck={false}
						autoComplete="off"
						onChange={(e) => setSlug(e.target.value.toLowerCase())}
					/>
				</Field>
			</form>
		</Dialog>
	);
}
