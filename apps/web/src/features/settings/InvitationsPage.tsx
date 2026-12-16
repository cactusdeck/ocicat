import type { InvitationDTO, Role } from "@ocicat/shared";
import { CreateInvitationInput } from "@ocicat/shared";
import { type FormEvent, useEffect, useState } from "react";
import { Link } from "react-router";
import {
	useCreateInvitation,
	useInvitations,
	useRevokeInvitation,
	useTeams,
} from "../../api/queries";
import { useLocale, useT } from "../../i18n";
import {
	Button,
	Dialog,
	Field,
	Input,
	Menu,
	Select,
	Tabs,
	useToast,
} from "../../ui";
import { MoreIcon, PlusIcon } from "../../ui/icons";
import { CheckRow } from "../common/CheckRow";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { CopyLink } from "../common/CopyLink";
import { formatDate } from "../common/dates";
import { EmptyMark } from "../common/EmptyMark";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { ROLE_KEY } from "../common/roles";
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

export default function InvitationsPage() {
	const t = useT();
	const { workspace } = useShell();
	const ws = workspace?.id;
	const invitations = useInvitations(ws);
	const teams = useTeams(ws);
	const [inviting, setInviting] = useState(false);
	const revoke = useTargetDialog<InvitationDTO>();
	useDocumentTitle(t("settings.nav.invitations"), workspace?.name);
	if (!workspace) return null;

	const teamName = new Map((teams.data ?? []).map((x) => [x.id, x.name]));
	const inviteButton = (
		<Button variant="primary" onClick={() => setInviting(true)}>
			<PlusIcon />
			{t("invitations.invite")}
		</Button>
	);

	return (
		<section>
			<SectionHeader
				title={t("invitations.title")}
				description={t("invitations.description")}
				actions={invitations.data?.length ? inviteButton : undefined}
			/>
			{invitations.isError ? (
				<div className={tableStyles.wrap}>
					<ErrorState
						message={t("invitations.loadError")}
						onRetry={() => invitations.refetch()}
					/>
				</div>
			) : invitations.data && invitations.data.length === 0 ? (
				<div className={tableStyles.wrap}>
					<EmptyState
						title={t("invitations.empty.title")}
						description={t("invitations.empty.description")}
						action={inviteButton}
					/>
				</div>
			) : (
				<div className={tableStyles.wrap}>
					<table
						className={tableStyles.table}
						aria-busy={invitations.isPending || undefined}
					>
						<caption className={styles.srOnly}>
							{t("invitations.title")}
						</caption>
						<thead>
							<tr>
								<th scope="col">{t("invitations.col.invitation")}</th>
								<th scope="col">{t("members.col.role")}</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("members.col.teams")}
								</th>
								<th scope="col" className={tableStyles.hideSmall}>
									{t("invitations.col.expires")}
								</th>
								<th scope="col" className={tableStyles.actions}>
									<span className={styles.srOnly}>
										{t("members.col.actions")}
									</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{invitations.isPending ? (
								<SkeletonRows cols={5} />
							) : (
								invitations.data.map((invitation) => (
									<InvitationRow
										key={invitation.id}
										invitation={invitation}
										teamNames={invitation.teamIds.flatMap(
											(id) => teamName.get(id) ?? [],
										)}
										revoke={revoke}
									/>
								))
							)}
						</tbody>
					</table>
				</div>
			)}
			<InviteDialog
				open={inviting}
				onOpenChange={setInviting}
				ws={workspace.id}
			/>
			<RevokeDialog control={revoke} ws={workspace.id} />
		</section>
	);
}

function InvitationRow({
	invitation,
	teamNames,
	revoke,
}: {
	invitation: InvitationDTO;
	teamNames: string[];
	revoke: TargetDialog<InvitationDTO>;
}) {
	const t = useT();
	const { locale } = useLocale();
	const target = invitation.email ?? t("invitations.openLink");
	return (
		<tr>
			<td>
				<span className={tableStyles.personName}>{target}</span>
			</td>
			<td>{t(ROLE_KEY[invitation.role])}</td>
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
					<EmptyMark label={t("invitations.noTeams")} />
				)}
			</td>
			<td className={tableStyles.hideSmall}>
				<span className={tableStyles.muted}>
					{formatDate(invitation.expiresAt, locale)}
				</span>
			</td>
			<td className={tableStyles.actions}>
				<Menu
					align="end"
					trigger={
						<Button
							variant="ghost"
							size="sm"
							aria-label={t("invitations.actionsOf", { name: target })}
						>
							<MoreIcon />
						</Button>
					}
					items={[
						{
							id: "revoke",
							label: t("invitations.revoke"),
							tone: "danger",
							onSelect: revoke.openFor(invitation),
						},
					]}
				/>
			</td>
		</tr>
	);
}

function RevokeDialog({
	control,
	ws,
}: {
	control: TargetDialog<InvitationDTO>;
	ws: string;
}) {
	const t = useT();
	const toast = useToast();
	const revoke = useRevokeInvitation(ws);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (!control.open) setError(null);
	}, [control.open]);
	const name = control.item?.email ?? t("invitations.openLink");

	async function confirm() {
		if (!control.item) return;
		try {
			await revoke.mutateAsync(control.item.id);
			toast.show({
				title: t("invitations.revoked", { name }),
				tone: "success",
			});
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("invitations.revokeTitle", { name })}
			description={t("invitations.revokeDescription")}
			confirmLabel={t("invitations.revoke")}
			pending={revoke.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}

type Mode = "email" | "link";

function InviteDialog({
	open,
	onOpenChange,
	ws,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	ws: string;
}) {
	const t = useT();
	const { me } = useShell();
	const teams = useTeams(ws);
	const create = useCreateInvitation(ws);
	const form = useFormErrors(["email", "role"]);
	const [mode, setMode] = useState<Mode>("email");
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<Role>("member");
	const [teamIds, setTeamIds] = useState<string[]>([]);
	const result = create.data;

	function reset() {
		create.reset();
		form.clear();
		setEmail("");
		setRole("member");
		setTeamIds([]);
	}

	function close(next: boolean) {
		onOpenChange(next);
		if (!next) {
			reset();
			setMode("email");
		}
	}

	// Guests cannot be in teams: picking Guest drops whatever was chosen.
	function changeRole(next: string) {
		setRole(next as Role);
		if (next === "guest") setTeamIds([]);
	}

	function changeMode(next: string) {
		setMode(next as Mode);
		form.clear();
		// Open links cannot grant admin.
		if (next === "link" && role === "admin") setRole("member");
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (create.isPending) return;
		const values = {
			...(mode === "email" ? { email } : {}),
			role,
			teamIds,
		};
		const checked = validate(
			CreateInvitationInput,
			values,
			mode === "email" ? ["email"] : [],
		);
		if (!checked.ok) return form.fail(checked.errors);
		form.clear();
		try {
			await create.mutateAsync(checked.data);
		} catch (error) {
			form.failFrom(error);
		}
	}

	const roles: Role[] =
		mode === "email" ? ["admin", "member", "guest"] : ["member", "guest"];
	const sentTo = result?.invitation.email;

	return (
		<Dialog
			open={open}
			onOpenChange={close}
			title={t("invitations.dialogTitle")}
			description={result ? undefined : t("invitations.dialogDescription")}
			footer={
				result ? (
					<>
						<Button onClick={reset}>{t("invitations.another")}</Button>
						<Button variant="primary" onClick={() => close(false)}>
							{t("common.done")}
						</Button>
					</>
				) : (
					<>
						<Button onClick={() => close(false)}>{t("common.cancel")}</Button>
						<Button
							type="submit"
							form="invite-form"
							variant="primary"
							loading={create.isPending}
						>
							{mode === "email"
								? t("invitations.send")
								: t("invitations.createLink")}
						</Button>
					</>
				)
			}
		>
			{result ? (
				<div className={styles.dialogBody}>
					<p>
						{sentTo
							? t("invitations.createdFor", { email: sentTo })
							: t("invitations.createdLink")}
					</p>
					{/* A mailed invitation's link reaches only the address it was sent to. */}
					{result.url !== null ? (
						<CopyLink url={result.url} label={t("invitations.linkLabel")} />
					) : null}
					{sentTo && !result.emailed ? (
						<Notice>
							{t("invitations.noMail")}
							{/* Only an installation admin can set the mail up. */}
							{me.user.isInstanceAdmin ? (
								<>
									{" "}
									<Link to="/admin/mail">{t("invitations.configureMail")}</Link>
								</>
							) : null}
						</Notice>
					) : null}
					{sentTo && result.emailed ? (
						<Notice>{t("invitations.mailed", { email: sentTo })}</Notice>
					) : null}
				</div>
			) : (
				<Tabs
					aria-label={t("invitations.dialogTitle")}
					value={mode}
					onValueChange={changeMode}
					tabs={[
						{ id: "email", label: t("invitations.byEmail") },
						{ id: "link", label: t("invitations.byLink") },
					]}
				>
					<form
						id="invite-form"
						ref={form.formRef}
						className={styles.dialogBody}
						onSubmit={onSubmit}
						noValidate
					>
						<FormError message={form.formError} />
						{mode === "email" ? (
							<Field
								label={t("auth.login.email")}
								error={form.fieldErrors.email}
								required
							>
								<Input
									type="email"
									name="email"
									autoComplete="off"
									value={email}
									onChange={(e) => setEmail(e.target.value)}
								/>
							</Field>
						) : (
							<p>{t("invitations.linkHelp")}</p>
						)}
						<Field label={t("members.col.role")} error={form.fieldErrors.role}>
							<Select
								value={role}
								onValueChange={changeRole}
								options={roles.map((r) => ({
									value: r,
									label: t(ROLE_KEY[r]),
								}))}
							/>
						</Field>
						{teams.data && teams.data.length > 0 ? (
							<fieldset className={styles.fieldset}>
								<legend className={styles.legend}>
									{t("invitations.teams")}
								</legend>
								{role === "guest" ? (
									<p className={styles.fieldNote}>
										{t("invitations.teamsGuest")}
									</p>
								) : null}
								<div className={styles.checkList}>
									{teams.data.map((team) => (
										<CheckRow
											key={team.id}
											disabled={role === "guest"}
											checked={teamIds.includes(team.id)}
											onChange={(checked) =>
												setTeamIds((ids) =>
													checked
														? [...ids, team.id]
														: ids.filter((id) => id !== team.id),
												)
											}
										>
											{team.name}
										</CheckRow>
									))}
								</div>
							</fieldset>
						) : null}
					</form>
				</Tabs>
			)}
		</Dialog>
	);
}
