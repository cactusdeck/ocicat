import type { MemberDTO, Role } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import {
	useCreateMemberResetLink,
	useMembers,
	useRemoveMember,
	useTeams,
	useUpdateMemberRole,
} from "../../api/queries";
import { useT } from "../../i18n";
import { Avatar, Button, Dialog, Menu, Select, useMenuDialog } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { CopyLink } from "../common/CopyLink";
import { FormError } from "../common/FormError";
import { ROLE_KEY } from "../common/roles";
import { SectionHeader } from "../common/SectionHeader";
import { SkeletonRows } from "../common/SkeletonRows";
import { ErrorState } from "../common/states";
import tableStyles from "../common/table.module.css";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Settings.module.css";

const ROLES: Role[] = ["admin", "member", "guest"];

export default function MembersPage() {
	const t = useT();
	const { workspace, isAdmin } = useShell();
	const ws = workspace?.id;
	const members = useMembers(ws);
	const teams = useTeams(ws);
	const [error, setError] = useState<string | null>(null);
	useDocumentTitle(t("settings.nav.members"), workspace?.name);
	if (!workspace) return null;

	const teamName = new Map((teams.data ?? []).map((x) => [x.id, x.name]));
	return (
		<section>
			<SectionHeader
				title={t("members.title")}
				description={
					isAdmin ? t("members.description") : t("members.descriptionReadonly")
				}
			/>
			<FormError message={error} spaced />
			{members.isError ? (
				<div className={tableStyles.wrap}>
					<ErrorState
						message={t("members.loadError")}
						onRetry={() => members.refetch()}
					/>
				</div>
			) : (
				<div className={tableStyles.wrap}>
					<table
						className={tableStyles.table}
						aria-busy={members.isPending || undefined}
					>
						<caption className={styles.srOnly}>{t("members.title")}</caption>
						<thead>
							<tr>
								<th scope="col">{t("members.col.person")}</th>
								<th scope="col">{t("members.col.role")}</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("members.col.teams")}
								</th>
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
							{members.isPending ? (
								<SkeletonRows cols={isAdmin ? 4 : 3} />
							) : (
								members.data.map((member) => (
									<MemberRow
										key={member.user.id}
										member={member}
										teamNames={member.teamIds.flatMap(
											(id) => teamName.get(id) ?? [],
										)}
										ws={workspace.id}
										onError={setError}
									/>
								))
							)}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}

function MemberRow({
	member,
	teamNames,
	ws,
	onError,
}: {
	member: MemberDTO;
	teamNames: string[];
	ws: string;
	onError(message: string | null): void;
}) {
	const t = useT();
	const { isAdmin, me, workspace } = useShell();
	const changeRole = useUpdateMemberRole(ws);
	const remove = useMenuDialog();
	const resetLink = useMenuDialog();
	const { user } = member;
	const self = user.id === me.user.id;

	function onRoleChange(role: string) {
		onError(null);
		changeRole.mutate(
			{ userId: user.id, role: role as Role },
			{ onError: (e) => onError(describeError(e).form ?? null) },
		);
	}

	return (
		<tr>
			<td>
				<div className={tableStyles.person}>
					<Avatar name={user.name} src={user.avatarUrl} size="md" />
					<div className={tableStyles.personText}>
						<span className={tableStyles.personName}>{user.name}</span>
						{user.email ? (
							<span className={tableStyles.personEmail}>{user.email}</span>
						) : null}
					</div>
				</div>
			</td>
			<td>
				{isAdmin ? (
					<div className={styles.roleSelect}>
						<Select
							aria-label={t("members.roleOf", { name: user.name })}
							value={member.role}
							onValueChange={onRoleChange}
							disabled={changeRole.isPending}
							options={ROLES.map((role) => ({
								value: role,
								label: t(ROLE_KEY[role]),
							}))}
						/>
					</div>
				) : (
					t(ROLE_KEY[member.role])
				)}
			</td>
			<td className={tableStyles.hideSmall}>
				{teamNames.length > 0 ? (
					<div className={tableStyles.chips}>
						{teamNames.map((name) => (
							<span key={name} className={tableStyles.chip}>
								{name}
							</span>
						))}
					</div>
				) : (
					<span className={tableStyles.muted}>—</span>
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
								aria-label={t("members.actionsOf", { name: user.name })}
							>
								<MoreIcon />
							</Button>
						}
						items={[
							{
								id: "reset",
								label: t("members.resetLink"),
								onSelect: resetLink.openFrom,
							},
							{ separator: true },
							{
								id: "remove",
								label: t("members.remove"),
								tone: "danger",
								onSelect: remove.openFrom,
							},
						]}
					/>
					<RemoveMemberDialog
						dialog={remove.dialogProps}
						member={member}
						ws={ws}
						workspaceName={workspace?.name ?? ""}
						self={self}
					/>
					<ResetLinkDialog
						dialog={resetLink.dialogProps}
						member={member}
						ws={ws}
					/>
				</td>
			) : null}
		</tr>
	);
}

type DialogControl = ReturnType<typeof useMenuDialog>["dialogProps"];

function RemoveMemberDialog({
	dialog,
	member,
	ws,
	workspaceName,
	self,
}: {
	dialog: DialogControl;
	member: MemberDTO;
	ws: string;
	workspaceName: string;
	self: boolean;
}) {
	const t = useT();
	const navigate = useNavigate();
	const remove = useRemoveMember(ws);
	const [error, setError] = useState<string | null>(null);
	return (
		<ConfirmDialog
			{...dialog}
			onOpenChange={(open) => {
				if (!open) setError(null);
				dialog.onOpenChange(open);
			}}
			title={t("members.removeTitle", { name: member.user.name })}
			description={t("members.removeDescription", {
				name: member.user.name,
				workspace: workspaceName,
			})}
			confirmLabel={t("members.remove")}
			pending={remove.isPending}
			error={error}
			onConfirm={() =>
				remove.mutate(member.user.id, {
					onSuccess: () => {
						dialog.onOpenChange(false);
						if (self) navigate("/", { replace: true });
					},
					onError: (e) => setError(describeError(e).form ?? null),
				})
			}
		/>
	);
}

function ResetLinkDialog({
	dialog,
	member,
	ws,
}: {
	dialog: DialogControl;
	member: MemberDTO;
	ws: string;
}) {
	const t = useT();
	const create = useCreateMemberResetLink(ws);
	const error = create.error ? describeError(create.error).form : null;
	return (
		<Dialog
			{...dialog}
			onOpenChange={(open) => {
				if (!open) create.reset();
				dialog.onOpenChange(open);
			}}
			title={t("members.resetTitle")}
			description={t("members.resetDescription", { name: member.user.name })}
			footer={
				create.data ? (
					<Button variant="primary" onClick={() => dialog.onOpenChange(false)}>
						{t("common.done")}
					</Button>
				) : (
					<>
						<Button onClick={() => dialog.onOpenChange(false)}>
							{t("common.cancel")}
						</Button>
						<Button
							variant="primary"
							loading={create.isPending}
							onClick={() => create.mutate(member.user.id)}
						>
							{t("members.resetCreate")}
						</Button>
					</>
				)
			}
		>
			<div className={styles.dialogBody}>
				<FormError message={error} />
				{create.data ? (
					<>
						<CopyLink
							url={create.data.url}
							label={t("members.resetLinkLabel")}
						/>
						<p>{t("members.resetWarning")}</p>
					</>
				) : null}
			</div>
		</Dialog>
	);
}
