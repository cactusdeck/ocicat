import type { MemberDTO, TeamDTO } from "@cactusdeck/pulso-shared";
import { CreateTeamInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useEffect, useState } from "react";
import {
	useCreateTeam,
	useDeleteTeam,
	useMembers,
	useRenameTeam,
	useSetTeamMember,
	useTeams,
} from "../../api/queries";
import { useT } from "../../i18n";
import { Avatar, Button, Dialog, Field, Input, Menu, useToast } from "../../ui";
import { MoreIcon, PlusIcon } from "../../ui/icons";
import { CheckRow } from "../common/CheckRow";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { FormError } from "../common/FormError";
import { SectionHeader } from "../common/SectionHeader";
import { SkeletonRows } from "../common/SkeletonRows";
import { EmptyState, ErrorState } from "../common/states";
import tableStyles from "../common/table.module.css";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { type TargetDialog, useTargetDialog } from "../common/useTargetDialog";
import { describeError, validate } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Settings.module.css";

const COLS = 3;

export default function TeamsPage() {
	const t = useT();
	const { workspace, isAdmin } = useShell();
	const ws = workspace?.id;
	const teams = useTeams(ws);
	const members = useMembers(ws);
	const [creating, setCreating] = useState(false);
	const rename = useTargetDialog<TeamDTO>();
	const manage = useTargetDialog<TeamDTO>();
	const remove = useTargetDialog<TeamDTO>();
	useDocumentTitle(t("settings.nav.teams"), workspace?.name);
	if (!workspace) return null;

	const people = new Map((members.data ?? []).map((m) => [m.user.id, m]));
	const createButton = (
		<Button variant="primary" onClick={() => setCreating(true)}>
			<PlusIcon />
			{t("teams.new")}
		</Button>
	);

	return (
		<section>
			<SectionHeader
				title={t("teams.title")}
				description={
					isAdmin ? t("teams.description") : t("teams.descriptionReadonly")
				}
				actions={isAdmin && teams.data?.length ? createButton : undefined}
			/>
			{teams.isError ? (
				<div className={tableStyles.wrap}>
					<ErrorState
						message={t("teams.loadError")}
						onRetry={() => teams.refetch()}
					/>
				</div>
			) : teams.data && teams.data.length === 0 ? (
				<div className={tableStyles.wrap}>
					<EmptyState
						title={t("teams.empty.title")}
						description={t("teams.empty.description")}
						action={isAdmin ? createButton : undefined}
					/>
				</div>
			) : (
				<div className={tableStyles.wrap}>
					<table
						className={tableStyles.table}
						aria-busy={teams.isPending || undefined}
					>
						<caption className={styles.srOnly}>{t("teams.title")}</caption>
						<thead>
							<tr>
								<th scope="col">{t("teams.col.name")}</th>
								<th scope="col">{t("teams.col.people")}</th>
								{isAdmin ? (
									<th scope="col" className={tableStyles.actions}>
										<span className={styles.srOnly}>
											{t("members.col.actions")}
										</span>
									</th>
								) : null}
							</tr>
						</thead>
						<tbody>
							{teams.isPending ? (
								<SkeletonRows cols={isAdmin ? COLS : COLS - 1} />
							) : (
								teams.data.map((team) => (
									<TeamRow
										key={team.id}
										team={team}
										people={team.memberIds.flatMap(
											(id) => people.get(id) ?? [],
										)}
										dialogs={{ rename, manage, remove }}
									/>
								))
							)}
						</tbody>
					</table>
				</div>
			)}
			<TeamNameDialog
				open={creating}
				onOpenChange={setCreating}
				ws={workspace.id}
			/>
			<TeamNameDialog
				{...rename.dialogProps}
				ws={workspace.id}
				{...(rename.item ? { team: rename.item } : {})}
			/>
			<TeamPeopleDialog control={manage} ws={workspace.id} />
			<DeleteTeamDialog control={remove} ws={workspace.id} />
		</section>
	);
}

function TeamRow({
	team,
	people,
	dialogs,
}: {
	team: TeamDTO;
	people: MemberDTO[];
	dialogs: {
		rename: TargetDialog<TeamDTO>;
		manage: TargetDialog<TeamDTO>;
		remove: TargetDialog<TeamDTO>;
	};
}) {
	const t = useT();
	const { isAdmin } = useShell();
	return (
		<tr>
			<td>
				<span className={tableStyles.personName}>{team.name}</span>
			</td>
			<td>
				{people.length === 0 ? (
					<span className={tableStyles.muted}>{t("teams.noPeople")}</span>
				) : (
					<div className={styles.inline}>
						<div className={styles.avatars}>
							{people.slice(0, 4).map((m) => (
								<Avatar
									key={m.user.id}
									name={m.user.name}
									src={m.user.avatarUrl}
									size="sm"
								/>
							))}
						</div>
						<span className={tableStyles.muted}>
							{people.length === 1
								? t("teams.peopleOne")
								: t("teams.peopleCount", { count: people.length })}
						</span>
					</div>
				)}
			</td>
			{isAdmin ? (
				<td className={tableStyles.actions}>
					<Menu
						align="end"
						trigger={
							<Button
								variant="ghost"
								size="sm"
								aria-label={t("teams.actionsOf", { name: team.name })}
							>
								<MoreIcon />
							</Button>
						}
						items={[
							{
								id: "people",
								label: t("teams.managePeople"),
								onSelect: dialogs.manage.openFor(team),
							},
							{
								id: "rename",
								label: t("teams.rename"),
								onSelect: dialogs.rename.openFor(team),
							},
							{ separator: true },
							{
								id: "delete",
								label: t("teams.delete"),
								tone: "danger",
								onSelect: dialogs.remove.openFor(team),
							},
						]}
					/>
				</td>
			) : null}
		</tr>
	);
}

function TeamNameDialog({
	open,
	onOpenChange,
	returnFocusTo,
	ws,
	team,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo?: TargetDialog<TeamDTO>["dialogProps"]["returnFocusTo"];
	ws: string;
	team?: TeamDTO;
}) {
	const t = useT();
	const create = useCreateTeam(ws);
	const rename = useRenameTeam(ws);
	const form = useFormErrors(["name"]);
	const [name, setName] = useState(team?.name ?? "");
	const pending = create.isPending || rename.isPending;
	// The same dialog instance serves every team: start from the selected team's name each time it opens.
	const teamNameNow = team?.name ?? "";
	useEffect(() => {
		if (open) setName(teamNameNow);
	}, [open, teamNameNow]);

	function close(next: boolean) {
		if (!next) {
			form.clear();
			setName(team?.name ?? "");
		}
		onOpenChange(next);
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const result = validate(CreateTeamInput, { name }, ["name"]);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			if (team)
				await rename.mutateAsync({ id: team.id, name: result.data.name });
			else await create.mutateAsync(result.data.name);
			close(false);
			if (!team) setName("");
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={close}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			title={team ? t("teams.renameTitle") : t("teams.newTitle")}
			footer={
				<>
					<Button onClick={() => close(false)}>{t("common.cancel")}</Button>
					<Button
						type="submit"
						form={`team-form-${team?.id ?? "new"}`}
						variant="primary"
						loading={pending}
					>
						{team ? t("common.save") : t("teams.create")}
					</Button>
				</>
			}
		>
			<form
				id={`team-form-${team?.id ?? "new"}`}
				ref={form.formRef}
				className={styles.dialogBody}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				<Field label={t("teams.name")} error={form.fieldErrors.name} required>
					<Input
						name="name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						autoComplete="off"
					/>
				</Field>
			</form>
		</Dialog>
	);
}

function TeamPeopleDialog({
	control,
	ws,
}: {
	control: TargetDialog<TeamDTO>;
	ws: string;
}) {
	const t = useT();
	const teams = useTeams(ws);
	const members = useMembers(ws);
	const setMember = useSetTeamMember(ws);
	const [error, setError] = useState<string | null>(null);
	// Each person has their own pending state: ticking two people quickly must not mix them up.
	const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
	useEffect(() => {
		if (!control.open) setError(null);
	}, [control.open]);
	const teamId = control.item?.id ?? "";
	const team = teams.data?.find((x) => x.id === teamId);

	async function toggle(userId: string, member: boolean) {
		setError(null);
		setPending((p) => new Set(p).add(userId));
		try {
			await setMember.mutateAsync({ teamId, userId, member });
		} catch (e) {
			setError(describeError(e).form ?? null);
		} finally {
			setPending((p) => {
				const next = new Set(p);
				next.delete(userId);
				return next;
			});
		}
	}

	return (
		<Dialog
			{...control.dialogProps}
			title={t("teams.peopleTitle", {
				name: team?.name ?? control.item?.name ?? "",
			})}
			description={t("teams.peopleDescription")}
			footer={
				<Button variant="primary" onClick={control.close}>
					{t("common.done")}
				</Button>
			}
		>
			<div className={styles.dialogBody}>
				<FormError message={error} />
				<div className={styles.checkList}>
					{(members.data ?? []).map((m) => (
						<CheckRow
							key={m.user.id}
							checked={team?.memberIds.includes(m.user.id) ?? false}
							disabled={pending.has(m.user.id)}
							onChange={(checked) => toggle(m.user.id, checked)}
						>
							<Avatar name={m.user.name} src={m.user.avatarUrl} size="sm" />
							{m.user.name}
						</CheckRow>
					))}
				</div>
			</div>
		</Dialog>
	);
}

function DeleteTeamDialog({
	control,
	ws,
}: {
	control: TargetDialog<TeamDTO>;
	ws: string;
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteTeam(ws);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (!control.open) setError(null);
	}, [control.open]);
	const name = control.item?.name ?? "";

	async function confirm() {
		if (!control.item) return;
		try {
			await remove.mutateAsync(control.item.id);
			toast.show({ title: t("teams.deleted", { name }), tone: "success" });
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("teams.deleteTitle", { name })}
			description={t("teams.deleteDescription")}
			confirmLabel={t("teams.delete")}
			pending={remove.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}
