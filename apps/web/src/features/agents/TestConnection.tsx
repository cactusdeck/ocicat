import { useAgentConnections } from "../../api/agents";
import { useMcpConnections } from "../../api/tokens";
import { useLocale, useT } from "../../i18n";
import { Button } from "../../ui";
import { formatDate } from "../common/dates";
import styles from "./Agents.module.css";

const time = (ms: number, locale: string) =>
	new Intl.DateTimeFormat(locale, {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	}).format(new Date(ms));

/**
 * "Probar conexión": the person's recent MCP sessions. The page asks again when the live channel
 * says they changed; the button asks by hand. A session that has called a tool is proof it works.
 */
export function TestConnection({
	workspaceId,
	agentId,
}: {
	workspaceId: string;
	/** An admin looking at an agent's sessions instead of their own. */
	agentId?: string;
}) {
	const t = useT();
	const { locale } = useLocale();
	const own = useMcpConnections(agentId ? undefined : workspaceId);
	const theirs = useAgentConnections(agentId);
	const sessions = agentId ? theirs : own;
	const list = sessions.data ?? [];
	return (
		<div className={styles.panelBody}>
			<div>
				<Button
					variant="secondary"
					loading={sessions.isFetching}
					onClick={() => sessions.refetch()}
				>
					{t("agents.test.button")}
				</Button>
			</div>
			<div aria-live="polite">
				{sessions.isError ? (
					<p className={styles.note}>{t("agents.test.error")}</p>
				) : list.length === 0 ? (
					<p className={styles.note}>{t("agents.test.empty")}</p>
				) : (
					<ul className={styles.sessions}>
						{list.map((s, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: an agent's sessions carry no id on purpose (it holds the token prefix); the list is read-only and replaced whole
							<li key={`${s.startedAt}:${i}`} className={styles.session}>
								<strong>
									{s.clientName ?? t("agents.test.unknownClient")}
								</strong>
								<span className={styles.meta}>
									{s.lastCallAt === null
										? t("agents.test.connected")
										: `${t("agents.test.works")} · ${t("agents.test.lastCall", {
												time: time(s.lastCallAt, locale),
											})} · ${s.tools.join(", ")}`}
									{` · ${t("agents.test.started", {
										date: formatDate(s.startedAt, locale),
										time: time(s.startedAt, locale),
									})}`}
								</span>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
