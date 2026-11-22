import { DEFAULT_MCP_NAME } from "@cactusdeck/pulso-shared";
import { type ReactNode, useState } from "react";
import { useInstance, usePulsoJson } from "../../api/queries";
import { useT } from "../../i18n";
import { Spinner, Tabs } from "../../ui";
import { CopyLink } from "../common/CopyLink";
import { Notice } from "../common/Notice";
import styles from "./Agents.module.css";
import { CodeBlock } from "./CodeBlock";
import {
	bridgeCommand,
	claudeCodeCommand,
	cursorJson,
	cursorLink,
	vscodeJson,
	vscodeLink,
	windsurfJson,
} from "./connect";

type Client = "claude" | "code" | "cursor" | "vscode" | "windsurf" | "other";

/** An install button is a link to a custom scheme: the client opens it. */
function InstallLink({
	href,
	children,
}: {
	href: string;
	children: ReactNode;
}) {
	return (
		<a className={styles.install} href={href}>
			{children}
		</a>
	);
}

/**
 * The address of this installation's MCP and, per client, what to paste. `token` is the secret
 * just created (kept by the page only until it is dismissed): blocks carry it while it is there.
 */
export function ConnectAgent({ token }: { token: string | null }) {
	const t = useT();
	const [client, setClient] = useState<Client>("claude");
	const published = usePulsoJson();
	const url = published.data?.mcp.url;
	// The name the server gives itself, which an extension may change.
	const server = useInstance().data?.branding.mcpName ?? DEFAULT_MCP_NAME;
	if (!url) {
		return (
			<div className={styles.connect}>
				{published.isError ? (
					<Notice>{t("agents.url.failed")}</Notice>
				) : (
					<Spinner size={20} />
				)}
			</div>
		);
	}
	const header = `Authorization: Bearer ${token ?? t("agents.token.placeholder")}`;
	const tabs: { id: Client; label: string }[] = [
		{ id: "claude", label: t("agents.client.claude") },
		{ id: "code", label: t("agents.client.code") },
		{ id: "cursor", label: t("agents.client.cursor") },
		{ id: "vscode", label: t("agents.client.vscode") },
		{ id: "windsurf", label: t("agents.client.windsurf") },
		{ id: "other", label: t("agents.client.other") },
	];
	return (
		<div className={styles.connect}>
			<CopyLink url={url} label={t("agents.url.label")} />
			{published.data?.mcp.requiresHttps === false ? (
				<Notice>{t("agents.url.local")}</Notice>
			) : null}
			<Tabs
				tabs={tabs}
				value={client}
				onValueChange={(id) => setClient(id as Client)}
				aria-label={t("agents.clients.label")}
			>
				{client === "claude" ? (
					<div className={styles.panelBody}>
						<p>{t("agents.claude.steps")}</p>
						<p className={styles.note}>{t("agents.claude.oauth")}</p>
					</div>
				) : null}
				{client === "code" ? (
					<div className={styles.panelBody}>
						<p>{t("agents.code.help")}</p>
						<CodeBlock
							text={claudeCodeCommand(url, token, server)}
							copyLabel={t("agents.copyCommand")}
						/>
					</div>
				) : null}
				{client === "cursor" ? (
					<div className={styles.panelBody}>
						<InstallLink href={cursorLink(url, token, server)}>
							{t("agents.cursor.install")}
						</InstallLink>
						<p>{t("agents.cursor.json")}</p>
						<CodeBlock
							text={cursorJson(url, token, server)}
							copyLabel={t("agents.copyConfig")}
						/>
					</div>
				) : null}
				{client === "vscode" ? (
					<div className={styles.panelBody}>
						<InstallLink href={vscodeLink(url, token, server)}>
							{t("agents.vscode.install")}
						</InstallLink>
						<p>{t("agents.vscode.json")}</p>
						<CodeBlock
							text={vscodeJson(url, token, server)}
							copyLabel={t("agents.copyConfig")}
						/>
					</div>
				) : null}
				{client === "windsurf" ? (
					<div className={styles.panelBody}>
						<p>{t("agents.windsurf.json")}</p>
						<CodeBlock
							text={windsurfJson(url, token, server)}
							copyLabel={t("agents.copyConfig")}
						/>
					</div>
				) : null}
				{client === "other" ? (
					<div className={styles.panelBody}>
						<p>{t("agents.other.http")}</p>
						<CodeBlock text={url} copyLabel={t("agents.copyUrl")} />
						<CodeBlock text={header} copyLabel={t("agents.copyHeader")} />
						<p>{t("agents.other.bridge")}</p>
						<CodeBlock
							text={bridgeCommand(url, token ?? t("agents.token.placeholder"))}
							copyLabel={t("agents.copyCommand")}
						/>
					</div>
				) : null}
			</Tabs>
		</div>
	);
}
