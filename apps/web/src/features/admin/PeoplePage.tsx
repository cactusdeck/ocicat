import type { AdminUserDTO } from "@cactusdeck/pulso-shared";
import { useEffect, useState } from "react";
import {
	useCreateUserResetLink,
	useInstanceUsers,
	useSetInstanceAdmin,
	useSetUserDisabled,
} from "../../api/admin";
import { useLocale, useT } from "../../i18n";
import { Avatar, Button, Dialog, Input, Menu, useToast } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { CopyLink } from "../common/CopyLink";
import { formatDate } from "../common/dates";
import { EmptyMark } from "../common/EmptyMark";
import { FormError } from "../common/FormError";
import { SectionHeader } from "../common/SectionHeader";
import { SkeletonRows } from "../common/SkeletonRows";
import { EmptyState, ErrorState } from "../common/states";
import tableStyles from "../common/table.module.css";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { type TargetDialog, useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import settings from "../settings/Settings.module.css";
import { useShell } from "../shell/ShellContext";
import styles from "./Admin.module.css";

export default function PeoplePage() {
	const t = useT();
	const { me } = useShell();
	const users = useInstanceUsers();
	const [filter, setFilter] = useState("");
	const toggle = useTargetDialog<AdminUserDTO>();
	const reset = useTargetDialog<AdminUserDTO>();
	const admin = useTargetDialog<AdminUserDTO>();
	useDocumentTitle(t("admin.people.title"), t("admin.title"));

	const needle = filter.trim().toLowerCase();
	const shown = (users.data ?? []).filter(
		(u) =>
			needle === "" ||
			u.name.toLowerCase().includes(needle) ||
			(u.email ?? "").toLowerCase().includes(needle),
	);

	return (
		<section>
			<SectionHeader
				title={t("admin.people.title")}
				description={t("admin.people.description")}
			/>
			<div className={styles.toolbar}>
				<div className={styles.filter}>
					<Input
						type="search"
						value={filter}
						onChange={(e) => setFilter(e.target.value)}
						aria-label={t("admin.people.filter")}
						placeholder={t("admin.people.filter")}
						autoComplete="off"
					/>
				</div>
			</div>
			<div className={tableStyles.wrap}>
				{users.isError ? (
					<ErrorState
						message={t("admin.people.loadError")}
						onRetry={() => users.refetch()}
					/>
				) : (
					<table
						className={tableStyles.table}
						aria-busy={users.isPending || undefined}
					>
						<caption className={settings.srOnly}>
							{t("admin.people.title")}
						</caption>
						<thead>
							<tr>
								<th scope="col">{t("admin.people.col.name")}</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.people.col.kind")}
								</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.people.col.spaces")}
								</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.people.col.lastSeen")}
								</th>
								<th scope="col">{t("admin.people.col.status")}</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("admin.people.col.admin")}
								</th>
								<th scope="col" className={tableStyles.actions}>
									<span className={settings.srOnly}>
										{t("admin.people.col.actions")}
									</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{users.isPending ? (
								<SkeletonRows cols={7} />
							) : (
								shown.map((user) => (
									<PersonRow
										key={user.id}
										user={user}
										self={user.id === me.user.id}
										dialogs={{ toggle, reset, admin }}
									/>
								))
							)}
						</tbody>
					</table>
				)}
				{users.isSuccess && shown.length === 0 ? (
					<EmptyState title={t("admin.people.empty")} />
				) : null}
			</div>
			<ToggleDisabledDialog control={toggle} />
			<ResetLinkDialog control={reset} />
			<ToggleAdminDialog control={admin} />
		</section>
	);
}

function PersonRow({
	user,
	self,
	dialogs,
}: {
	user: AdminUserDTO;
	self: boolean;
	dialogs: {
		toggle: TargetDialog<AdminUserDTO>;
		reset: TargetDialog<AdminUserDTO>;
		admin: TargetDialog<AdminUserDTO>;
	};
}) {
	const t = useT();
	const { locale } = useLocale();
	const person = user.kind === "person";
	const items = [
		{
			id: "toggle",
			label: user.disabled
				? t("admin.people.enable")
				: t("admin.people.disable"),
			onSelect: dialogs.toggle.openFor(user),
		},
		...(person && !user.disabled && !self
			? [
					{
						id: "reset",
						label: t("admin.people.resetLink"),
						onSelect: dialogs.reset.openFor(user),
					},
				]
			: []),
		...(user.isInstanceAdmin || (person && !user.disabled)
			? [
					{
						id: "admin",
						label: user.isInstanceAdmin
							? t("admin.people.removeAdmin")
							: t("admin.people.makeAdmin"),
						onSelect: dialogs.admin.openFor(user),
					},
				]
			: []),
	];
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
			<td className={tableStyles.hideSmall}>
				{t(
					user.kind === "person"
						? "admin.people.kind.person"
						: "admin.people.kind.agent",
				)}
			</td>
			<td className={`${tableStyles.hideSmall} ${styles.num}`}>
				{user.workspaceCount}
			</td>
			<td className={tableStyles.hideSmall}>
				{user.lastSeenAt === null ? (
					<span className={tableStyles.muted}>{t("admin.people.never")}</span>
				) : (
					formatDate(user.lastSeenAt, locale)
				)}
			</td>
			<td>
				<span className={styles.chip}>
					{user.disabled
						? t("admin.people.status.disabled")
						: t("admin.people.status.active")}
				</span>
			</td>
			<td className={tableStyles.hideSmall}>
				{user.isInstanceAdmin ? (
					t("admin.people.adminYes")
				) : (
					<EmptyMark label={t("admin.people.col.admin")} />
				)}
			</td>
			<td className={tableStyles.actions}>
				<Menu
					align="end"
					trigger={
						<Button
							variant="ghost"
							size="sm"
							aria-label={t("admin.people.actionsOf", { name: user.name })}
						>
							<MoreIcon />
						</Button>
					}
					items={items}
				/>
			</td>
		</tr>
	);
}

/** Clears a dialog's state whenever it closes. */
function useClearOnClose(open: boolean, clear: () => void) {
	useEffect(() => {
		if (!open) clear();
	}, [open, clear]);
}

function ToggleDisabledDialog({
	control,
}: {
	control: TargetDialog<AdminUserDTO>;
}) {
	const t = useT();
	const toast = useToast();
	const setDisabled = useSetUserDisabled();
	const [error, setError] = useState<string | null>(null);
	useClearOnClose(control.open, () => setError(null));
	const user = control.item;
	const name = user?.name ?? "";
	const enabling = user?.disabled === true;

	async function confirm() {
		if (!user) return;
		try {
			await setDisabled.mutateAsync({
				userId: user.id,
				disabled: !user.disabled,
			});
			toast.show({
				title: t(enabling ? "admin.people.enabled" : "admin.people.disabled", {
					name,
				}),
				tone: "success",
			});
			// The row stays, so cancelling and finishing both hand focus back to its menu button.
			control.close();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t(
				enabling ? "admin.people.enableTitle" : "admin.people.disableTitle",
				{
					name,
				},
			)}
			description={t(
				enabling
					? "admin.people.enableDescription"
					: "admin.people.disableDescription",
			)}
			confirmLabel={t(
				enabling ? "admin.people.enable" : "admin.people.disable",
			)}
			tone={enabling ? "primary" : "danger"}
			pending={setDisabled.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}

function ToggleAdminDialog({
	control,
}: {
	control: TargetDialog<AdminUserDTO>;
}) {
	const t = useT();
	const toast = useToast();
	const setAdmin = useSetInstanceAdmin();
	const [error, setError] = useState<string | null>(null);
	useClearOnClose(control.open, () => setError(null));
	const user = control.item;
	const name = user?.name ?? "";
	const removing = user?.isInstanceAdmin === true;

	async function confirm() {
		if (!user) return;
		try {
			await setAdmin.mutateAsync({
				userId: user.id,
				isInstanceAdmin: !user.isInstanceAdmin,
			});
			toast.show({
				title: t(
					removing ? "admin.people.adminRemoved" : "admin.people.adminMade",
					{
						name,
					},
				),
				tone: "success",
			});
			control.close();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t(
				removing
					? "admin.people.removeAdminTitle"
					: "admin.people.makeAdminTitle",
				{ name },
			)}
			description={t(
				removing
					? "admin.people.removeAdminDescription"
					: "admin.people.makeAdminDescription",
			)}
			confirmLabel={t(
				removing ? "admin.people.removeAdmin" : "admin.people.makeAdmin",
			)}
			tone={removing ? "danger" : "primary"}
			pending={setAdmin.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}

function ResetLinkDialog({ control }: { control: TargetDialog<AdminUserDTO> }) {
	const t = useT();
	const create = useCreateUserResetLink();
	const error = create.error ? describeError(create.error).form : null;
	// The link is shown once: closing the dialog forgets it.
	const forget = create.reset;
	useClearOnClose(control.open, forget);
	const user = control.item;

	return (
		<Dialog
			{...control.dialogProps}
			title={t("admin.people.resetTitle")}
			description={t("admin.people.resetDescription", {
				name: user?.name ?? "",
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
							onClick={() => user && create.mutate(user.id)}
						>
							{t("admin.people.resetCreate")}
						</Button>
					</>
				)
			}
		>
			<div className={settings.dialogBody}>
				<FormError message={error} />
				{user && !user.hasPassword && !create.data ? (
					<p>{t("admin.people.resetNoPassword")}</p>
				) : null}
				{create.data ? (
					<>
						<CopyLink
							url={create.data.url}
							label={t("admin.people.resetLinkLabel")}
						/>
						<p>{t("admin.people.resetWarning")}</p>
					</>
				) : null}
			</div>
		</Dialog>
	);
}
