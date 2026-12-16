import { eq } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { oauthCodes, oauthRefresh } from "../db/schema";
import { tokenStillValid } from "../services/tokenAccess";
import {
	makeApiToken,
	makeOauthClient,
	makeOauthCode,
	makeOauthRefresh,
} from "./fixtures";

/**
 * One of each credential a person can hold besides a session, in one
 * workspace: a personal token, an OAuth authorization (live access token and
 * refresh token) and an authorization code not yet exchanged.
 */
export async function makeCredentials(
	ctx: Ctx,
	userId: string,
	workspaceId: string,
) {
	const pat = await makeApiToken(ctx, { userId, workspaceId });
	const client = await makeOauthClient(ctx);
	const grant = await makeApiToken(ctx, {
		userId,
		workspaceId,
		kind: "oauth",
		clientId: client.id,
		expiresAt: ctx.now() + 60 * 60_000,
	});
	const refresh = await makeOauthRefresh(ctx, { tokenId: grant.id });
	const code = await makeOauthCode(ctx, {
		clientId: client.id,
		userId,
		workspaceId,
	});
	return { pat, grant, refresh, code };
}

/** Which of `makeCredentials`' credentials still work: empty once all were revoked. */
export async function credentialsLeft(
	ctx: Ctx,
	made: Awaited<ReturnType<typeof makeCredentials>>,
): Promise<string[]> {
	const left: string[] = [];
	if (await tokenStillValid(ctx, made.pat.id)) left.push("personal token");
	if (await tokenStillValid(ctx, made.grant.id)) left.push("OAuth access");
	const [refresh] = await ctx.db
		.select({ usedAt: oauthRefresh.usedAt })
		.from(oauthRefresh)
		.where(eq(oauthRefresh.hash, made.refresh.hash));
	if (refresh?.usedAt === null) left.push("refresh token");
	const [code] = await ctx.db
		.select({ usedAt: oauthCodes.usedAt })
		.from(oauthCodes)
		.where(eq(oauthCodes.hash, made.code.hash));
	if (code?.usedAt === null) left.push("authorization code");
	return left;
}
