import type { CreatedTokenDTO } from "@cactusdeck/pulso-shared";
import { useId, useRef, useState } from "react";
import { useProjects } from "../../api/projects";
import { useResumeTokenWrites } from "../../api/tokenWritePause";
import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { SectionHeader } from "../common/SectionHeader";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { describeError } from "../common/validation";
import styles from "../projects/settings/ProjectSettings.module.css";
import { useShell } from "../shell/ShellContext";
import { AgentSessionsPanel } from "./AgentSessionsPanel";
import agents from "./Agents.module.css";
import { CodeBlock } from "./CodeBlock";
import { ConnectAgent } from "./ConnectAgent";
import { CreateTokenDialog } from "./CreateTokenDialog";
import { TestConnection } from "./TestConnection";
import { TokensList } from "./TokensList";

/** Settings → Agents & MCP: connect a client, make and revoke personal tokens, check it works. */
export default function AgentsSettingsPage() {
	const t = useT();
	const { workspace, isAdmin, me } = useShell();
	const projects = useProjects(workspace?.id);
	const [creating, setCreating] = useState(false);
	const copyRef = useRef<HTMLButtonElement>(null);
	// The secret lives only here, until the person says they copied it: never in the query cache.
	const [fresh, setFresh] = useState<CreatedTokenDTO | null>(null);
	useDocumentTitle(t("settings.nav.agents"), workspace?.name);
	if (!workspace) return null;
	return (
		<div className={styles.stack}>
			{/* Shell's isAdmin is the role; an installation admin who is a plain member manages it too. */}
			{(isAdmin || me.user.isInstanceAdmin) && workspace.tokenWritesPaused ? (
				<WritesPaused workspaceId={workspace.id} />
			) : null}
			<section className={`${styles.card} ${styles.wide}`}>
				<SectionHeader
					title={t("agents.connect.title")}
					description={t("agents.connect.description")}
				/>
				<ConnectAgent token={fresh?.token ?? null} />
			</section>
			<section className={`${styles.card} ${styles.wide}`}>
				<SectionHeader
					title={t("agents.tokens.title")}
					description={t("agents.tokens.description")}
					actions={
						<Button variant="primary" onClick={() => setCreating(true)}>
							{t("agents.create.open")}
						</Button>
					}
				/>
				{fresh ? (
					<div className={agents.fresh} role="status">
						<p className={agents.freshTitle}>
							{t("agents.fresh.title", { name: fresh.name })}
						</p>
						<p className={agents.note}>{t("agents.fresh.help")}</p>
						<CodeBlock
							text={fresh.token}
							copyLabel={t("agents.fresh.copy")}
							copyRef={copyRef}
						/>
						<div>
							<Button onClick={() => setFresh(null)}>
								{t("agents.fresh.dismiss")}
							</Button>
						</div>
					</div>
				) : null}
				<TokensList workspaceId={workspace.id} />
			</section>
			<section className={`${styles.card} ${styles.wide}`}>
				<SectionHeader
					title={t("agents.test.title")}
					description={t("agents.test.description")}
				/>
				<TestConnection workspaceId={workspace.id} />
			</section>
			<section className={`${styles.card} ${styles.wide}`}>
				<SectionHeader
					title={t("sessions.title")}
					description={t("sessions.description")}
				/>
				<AgentSessionsPanel workspaceId={workspace.id} />
			</section>
			<CreateTokenDialog
				open={creating}
				onOpenChange={setCreating}
				workspaceId={workspace.id}
				projects={projects.data ?? []}
				onCreated={setFresh}
				returnFocusTo={copyRef}
			/>
		</div>
	);
}

/**
 * Only for the workspace's admins: token writes are paused because the
 * extension that controls them is missing. "Resume" asks first (the tokens
 * the pause reaches write again at once), then lifts the pause; while that
 * extension is active the server refuses (it is the extension's to change).
 * Only the text is a live region; the button stays outside it.
 */
function WritesPaused({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const toast = useToast();
	const titleId = useId();
	const resume = useResumeTokenWrites(workspaceId);
	const opener = useRef<HTMLButtonElement>(null);
	const [asking, setAsking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	function onOpenChange(open: boolean) {
		setAsking(open);
		if (!open) setError(null);
	}
	async function onResume() {
		setError(null);
		try {
			await resume.mutateAsync();
			setAsking(false);
			toast.show({ title: t("agents.paused.resumed"), tone: "success" });
		} catch (e) {
			setError(describeError(e).form ?? t("errors.generic"));
		}
	}
	return (
		<section
			className={`${styles.card} ${styles.wide}`}
			aria-labelledby={titleId}
		>
			<SectionHeader
				titleId={titleId}
				title={t("agents.paused.title")}
				actions={
					<Button
						ref={opener}
						variant="primary"
						onClick={() => setAsking(true)}
					>
						{t("agents.paused.resume")}
					</Button>
				}
			/>
			<p className={agents.note} role="status">
				{t("agents.paused.description")}
			</p>
			<ConfirmDialog
				open={asking}
				onOpenChange={onOpenChange}
				returnFocusTo={opener}
				title={t("agents.paused.confirm.title")}
				description={t("agents.paused.confirm.description")}
				confirmLabel={t("agents.paused.resume")}
				onConfirm={() => void onResume()}
				pending={resume.isPending}
				error={error}
			/>
		</section>
	);
}
