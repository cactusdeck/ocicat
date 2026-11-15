import type { MemberDTO, Role } from "@cactusdeck/pulso-shared";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
	useCreateMemberResetLink,
	useLeaveWorkspace,
	useMembers,
	useRemoveMember,
	useTeams,
	useUpdateMemberRole,
} from "../../api/queries";
import { useT } from "../../i18n";
import { Avatar, Button, Dialog, Menu, Select, useToast } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { CopyLink } from "../common/CopyLink";
import { EmptyMark } from "../common/EmptyMark";
import { FormError } from "../common/FormError";
import { ROLE_KEY } from "../common/roles";
import { SectionHeader } from "../common/SectionHeader";
import { SkeletonRows } from "../common/SkeletonRows";
import { ErrorState } from "../common/states";
import tableStyles from "../common/table.module.css";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { type TargetDialog, useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Settings.module.css";

const ROLES: Role[] = ["admin", "member", "guest"];

export default function MembersPage() {
	const t = useT();
	const { workspace, isAdmin, me } = useShell();
	const ws = workspace?.id;
	const members = useMembers(ws);
	const teams = useTeams(ws);
	const changeRole = useUpdateMemberRole(ws ?? "");
	const [error, setError] = useState<string | null>(null);
	const remove = useTargetDialog<MemberDTO>();
	const resetLink = useTargetDialog<MemberDTO>();
	const leave = useTargetDialog<MemberDTO>();
	useDocumentTitle(t("settings.nav.members"), workspace?.name);
	if (!workspace) return null;

	const teamName = new Map((teams.data ?? []).map((x) => [x.id, x.name]));

	async function onRoleChange(member: MemberDTO, role: string) {
		setError(null);
		try {
			await changeRole.mutateAsync({
				userId: member.user.id,
				role: role as Role,
			});
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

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
								<th scope="col" className={tableStyles.actions}>
									<span className={styles.srOnly}>
										{t("members.col.actions")}
									</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{members.isPending ? (
								<SkeletonRows cols={4} />
							) : (
								members.data.map((member) => (
									<MemberRow
										key={member.user.id}
										member={member}
										teamNames={member.teamIds.flatMap(
											(id) => teamName.get(id) ?? [],
										)}
										self={member.user.id === me.user.id}
										roleBusy={
											changeRole.isPending &&
											changeRole.variables?.userId === member.user.id
										}
										onRoleChange={(role) => onRoleChange(member, role)}
										dialogs={{ remove, resetLink, leave }}
									/>
								))
							)}
						</tbody>
					</table>
				</div>
			)}
			<RemoveMemberDialog
				control={remove}
				ws={workspace.id}
				workspaceName={workspace.name}
			/>
			<ResetLinkDialog control={resetLink} ws={workspace.id} />
			<LeaveDialog
				control={leave}
				ws={workspace.id}
				workspaceName={workspace.name}
			/>
		</section>
	);
}

function MemberRow({
	member,
	teamNames,
	self,
	roleBusy,
	onRoleChange,
	dialogs,
}: {
	member: MemberDTO;
	teamNames: string[];
	self: boolean;
	roleBusy: boolean;
	onRoleChange(role: string): void;
	dialogs: {
		remove: TargetDialog<MemberDTO>;
		resetLink: TargetDialog<MemberDTO>;
		leave: TargetDialog<MemberDTO>;
	};
}) {
	const t = useT();
	const { isAdmin } = useShell();
	const { user } = member;
	// Everyone can leave; admins can also act on other people.
	const items = self
		? [
				{
					id: "leave",
					label: t("members.leave"),
					tone: "danger" as const,
					onSelect: dialogs.leave.openFor(member),
				},
			]
		: isAdmin
			? [
					{
						id: "reset",
						label: t("members.resetLink"),
						onSelect: dialogs.resetLink.openFor(member),
					},
					{ separator: true as const },
					{
						id: "remove",
						label: t("members.remove"),
						tone: "danger" as const,
						onSelect: dialogs.remove.openFor(member),
					},
				]
			: [];

	return (
		<tr>
			<td>
				<div className={tableStyles.person}>
					<Avatar
						name={user.name}
						src={user.avatarUrl}
						size="md"
						agent={user.kind === "agent"}
					/>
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
							disabled={roleBusy}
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
					<EmptyMark label={t("members.noTeams")} />
				)}
			</td>
			<td className={tableStyles.actions}>
				{items.length > 0 ? (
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
						items={items}
					/>
				) : null}
			</td>
		</tr>
	);
}

/** Clears a dialog's error whenever it closes. */
function useClearOnClose(open: boolean, clear: () => void) {
	useEffect(() => {
		if (!open) clear();
	}, [open, clear]);
}

function RemoveMemberDialog({
	control,
	ws,
	workspaceName,
}: {
	control: TargetDialog<MemberDTO>;
	ws: string;
	workspaceName: string;
}) {
	const t = useT();
	const toast = useToast();
	const remove = useRemoveMember(ws);
	const [error, setError] = useState<string | null>(null);
	useClearOnClose(control.open, () => setError(null));
	const name = control.item?.user.name ?? "";

	async function confirm() {
		if (!control.item) return;
		try {
			await remove.mutateAsync(control.item.user.id);
			toast.show({ title: t("members.removed", { name }), tone: "success" });
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("members.removeTitle", { name })}
			description={t("members.removeDescription", {
				name,
				workspace: workspaceName,
			})}
			confirmLabel={t("members.remove")}
			pending={remove.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}

function LeaveDialog({
	control,
	ws,
	workspaceName,
}: {
	control: TargetDialog<MemberDTO>;
	ws: string;
	workspaceName: string;
}) {
	const t = useT();
	const navigate = useNavigate();
	const leave = useLeaveWorkspace(ws);
	const [error, setError] = useState<string | null>(null);
	useClearOnClose(control.open, () => setError(null));

	async function confirm() {
		try {
			await leave.mutateAsync();
			control.close();
			// "/" re-reads the session and lands in another workspace, or on the empty state.
			navigate("/", { replace: true });
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("members.leaveTitle", { workspace: workspaceName })}
			description={t("members.leaveDescription")}
			confirmLabel={t("members.leave")}
			pending={leave.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}

function ResetLinkDialog({
	control,
	ws,
}: {
	control: TargetDialog<MemberDTO>;
	ws: string;
}) {
	const t = useT();
	const create = useCreateMemberResetLink(ws);
	const error = create.error ? describeError(create.error).form : null;
	const reset = create.reset;
	useClearOnClose(control.open, reset);
	const member = control.item;

	return (
		<Dialog
			{...control.dialogProps}
			title={t("members.resetTitle")}
			description={t("members.resetDescription", {
				name: member?.user.name ?? "",
			})}
			footer={
				create.data ? (
					<Button variant="primary" onClick={control.close}>
						{t("common.done")}
					</Button>
				) : (
					<>
						<Button onClick={control.close}>{t("common.cancel")}</Button>
						<Button
							variant="primary"
							loading={create.isPending}
							onClick={() => member && create.mutate(member.user.id)}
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
