import { useRevokeToken, useTokens } from "../../api/tokens";
import { useT } from "../../i18n";
import { EmptyState, ErrorState } from "../common/states";
import { TokenRows } from "./TokenRows";

/** The person's live tokens: when each was last used and by which client, and "Revocar". */
export function TokensList({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const tokens = useTokens(workspaceId);
	const revoke = useRevokeToken(workspaceId);
	// A revoked token is gone for good: the list only has what still works (or just expired).
	const live = tokens.data?.filter((token) => token.revokedAt === null);

	if (tokens.isError)
		return (
			<ErrorState
				message={t("agents.tokens.loadError")}
				onRetry={() => tokens.refetch()}
			/>
		);
	if (live && live.length === 0)
		return (
			<EmptyState
				title={t("agents.tokens.empty.title")}
				description={t("agents.tokens.empty.description")}
			/>
		);
	return (
		<TokenRows
			live={live}
			pending={tokens.isPending}
			label={t("agents.tokens.label")}
			revoke={(id) => revoke.mutateAsync(id)}
			revoking={revoke.isPending}
		/>
	);
}
