import { existsSync } from "node:fs";
import type { Ctx } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { Config } from "../config";
import type { ExtensionHost } from "../extensions/host";
import { createImportJobs, type ImportJobs } from "../importJobs";
import { createIntake, type Intake } from "../intake";
import type { LicenseManager } from "../license/manager";
import { createMcp, type Mcp } from "../mcp/server";
import { createProviders, type Providers } from "../oauth/providers";
import {
	createWebhookRunner,
	type Lookup,
	selfGuard,
	type WebhookPost,
	type WebhookRunner,
} from "../webhooks";
import { bearerGuard } from "./bearer";
import { brandRoutes } from "./brand";
import { takeWork } from "./closing";
import { containThrown, errorIn, handleError, notFound } from "./errors";
import { createLimits, type Limits } from "./limits";
import { mcpRoutes } from "./mcpRoute";
import { originCheck } from "./origin";
import { markPublicPost, unlessPublicPost } from "./publicPosts";
import { adminRoutes } from "./routes/admin";
import { agentRoutes } from "./routes/agents";
import { appearanceRoutes } from "./routes/appearance";
import { attachmentRoutes } from "./routes/attachments";
import { authRoutes } from "./routes/auth";
import { boardBackgroundRoutes } from "./routes/boardBackgrounds";
import { commentRoutes } from "./routes/comments";
import { customFieldRoutes } from "./routes/customFields";
import { cycleRoutes } from "./routes/cycles";
import { emailVerificationRoutes } from "./routes/emailVerification";
import { exportRoutes } from "./routes/exports";
import { extensionAssetRoutes, extensionRoutes } from "./routes/extension";
import { githubRoutes } from "./routes/github";
import { importRoutes } from "./routes/imports";
import { instanceRoutes } from "./routes/instance";
import { invitationRoutes } from "./routes/invitations";
import { labelRoutes } from "./routes/labels";
import { licenseRoutes } from "./routes/license";
import { mailRoutes } from "./routes/mail";
import { mcpConnectionRoutes } from "./routes/mcpConnections";
import { memberRoutes } from "./routes/members";
import { milestoneRoutes } from "./routes/milestones";
import { notificationRoutes } from "./routes/notifications";
import { oauthRoutes } from "./routes/oauth";
import { consentRoutes, oauth2Routes } from "./routes/oauth2";
import { projectRoutes } from "./routes/projects";
import { publicLinkRoutes } from "./routes/publicLinks";
import { roadmapRoutes } from "./routes/roadmap";
import { searchRoutes } from "./routes/search";
import { statusRoutes } from "./routes/statuses";
import { subscriptionRoutes } from "./routes/subscriptions";
import { taskRoutes } from "./routes/tasks";
import { teamRoutes } from "./routes/teams";
import { templateRoutes } from "./routes/templates";
import { tokenRoutes } from "./routes/tokens";
import { unsubscribeRoutes } from "./routes/unsubscribe";
import { viewRoutes } from "./routes/views";
import { webhookRoutes } from "./routes/webhooks";
import { workspaceRoutes } from "./routes/workspaces";
import { securityHeaders, staticCompression } from "./securityHeaders";
import { type AppEnv, sessionMiddleware } from "./session";
import { createSetupGate, type SetupGate } from "./setupToken";
import { staticFiles } from "./static";
import { createUploadGate, type UploadGate } from "./uploadGate";
import { wellKnownRoutes } from "./wellKnown";

export type AppDeps = {
	ctx: Ctx;
	config: Config;
	/** Shutdown's switch: once it refuses, every new request is 503. */
	intake?: Intake;
	/** The extension host; without one there is never an extension. */
	extensions?: ExtensionHost;
	/** The license key and the signed module (the license routes use it). */
	license?: LicenseManager;
	/** Clock for the rate limiters (tests inject one). */
	now?: () => number;
	/** Rate limiters; built from `now` when omitted (tests inject their own). */
	limits?: Limits;
	/** Provider clients replacing/adding to those built from the config keys (tests inject fakes). */
	providers?: Providers;
	/** The token `POST /setup` must carry; null or absent when none is required. */
	setupToken?: string | null;
	/** The MCP endpoint's sessions; built without timers when omitted (`main.ts` starts and stops its own). */
	mcp?: Mcp;
	/** Name resolution for webhook addresses checked at save time (tests inject one; the system resolver otherwise). */
	webhookLookup?: Lookup;
	/**
	 * The webhook sender, for "Probar" and "Reenviar" (`deliverNow`); `main.ts`
	 * passes the one whose loop it starts. Built without a timer when omitted.
	 */
	webhooks?: WebhookRunner;
	/** Replaces the real POST of the runner built here (tests). */
	webhookPost?: WebhookPost;
	/**
	 * The import runner, kicked after an upload or a start; `main.ts` passes
	 * the one it starts. Built without a timer when omitted (kicks do nothing).
	 */
	imports?: ImportJobs;
	/** How long a download may stay open (`EXPORT_MAX_MS`; tests shorten it). */
	exportMaxMs?: number;
};

/** What route modules receive: the app deps plus the shared rate limiters. */
export type RouteDeps = AppDeps & {
	limits: Limits;
	providers: Providers;
	setupGate: SetupGate;
	mcp: Mcp;
	uploads: UploadGate;
	webhooks: WebhookRunner;
	imports: ImportJobs;
};

export function createApp(deps: AppDeps): Hono<AppEnv> {
	const app = new Hono<AppEnv>();
	const routeDeps: RouteDeps = {
		...deps,
		limits: deps.limits ?? createLimits(deps.now),
		providers: createProviders(deps.config, deps.providers),
		setupGate: createSetupGate(deps.setupToken ?? null),
		mcp:
			deps.mcp ?? createMcp({ ctx: deps.ctx, timeZone: deps.config.timeZone }),
		uploads: createUploadGate(),
		webhooks:
			deps.webhooks ??
			createWebhookRunner({
				ctx: deps.ctx,
				isSelf: selfGuard(
					deps.config,
					deps.webhookLookup ? { lookup: deps.webhookLookup } : {},
				),
				...(deps.webhookLookup ? { lookup: deps.webhookLookup } : {}),
				...(deps.webhookPost ? { post: deps.webhookPost } : {}),
			}),
		imports: deps.imports ?? createImportJobs({ ctx: deps.ctx }),
	};

	app.use("*", securityHeaders(deps.config));
	app.use("*", staticCompression);

	app.use("/api/*", async (c, next) => {
		await next();
		// A route that sets its own policy (a private, cacheable image) keeps it.
		if (!c.res.headers.has("Cache-Control"))
			c.header("Cache-Control", "no-store");
	});
	// In front of everything that does any work: static files and the health check too.
	app.use("*", takeWork(deps.intake ?? createIntake(), deps.ctx));
	// Inside the headers above, outside everything that can run a module's code.
	app.use("*", containThrown);
	// An extension's `publicPosts` are posted to from other sites: the one
	// exception to the three gates below, and nobody's.
	app.use("/api/*", markPublicPost(deps.extensions));
	app.use("/api/*", unlessPublicPost(bearerGuard(deps.config.publicUrl)));
	app.use("/api/*", unlessPublicPost(originCheck(deps.config)));
	app.use("/api/*", unlessPublicPost(sessionMiddleware(routeDeps)));

	// The live endpoint is a WebSocket upgrade served by realtime/socket.ts before
	// Hono sees the request; a plain GET lands here.
	app.get("/api/v1/realtime", (c) =>
		errorIn(c, 426, "validation", {
			es: "Este punto solo acepta conexiones WebSocket",
			en: "This endpoint only accepts WebSocket connections",
		}),
	);
	app.route("/api/v1", instanceRoutes(routeDeps));
	app.route("/api/v1", authRoutes(routeDeps));
	app.route("/api/v1", emailVerificationRoutes(routeDeps));
	app.route("/api/v1", unsubscribeRoutes(routeDeps));
	app.route("/api/v1", oauthRoutes(routeDeps));
	app.route("/api/v1", workspaceRoutes(routeDeps));
	app.route("/api/v1", memberRoutes(routeDeps));
	app.route("/api/v1", adminRoutes(routeDeps));
	app.route("/api/v1", teamRoutes(routeDeps));
	app.route("/api/v1", invitationRoutes(routeDeps));
	app.route("/api/v1", attachmentRoutes(routeDeps));
	app.route("/api/v1", projectRoutes(routeDeps));
	app.route("/api/v1", boardBackgroundRoutes(routeDeps));
	app.route("/api/v1", publicLinkRoutes(routeDeps));
	app.route("/api/v1", statusRoutes(routeDeps));
	app.route("/api/v1", cycleRoutes(routeDeps));
	app.route("/api/v1", milestoneRoutes(routeDeps));
	app.route("/api/v1", roadmapRoutes(routeDeps));
	app.route("/api/v1", customFieldRoutes(routeDeps));
	app.route("/api/v1", templateRoutes(routeDeps));
	app.route("/api/v1", labelRoutes(routeDeps));
	app.route("/api/v1", taskRoutes(routeDeps));
	app.route("/api/v1", commentRoutes(routeDeps));
	app.route("/api/v1", searchRoutes(routeDeps));
	app.route("/api/v1", viewRoutes(routeDeps));
	app.route("/api/v1", notificationRoutes(routeDeps));
	app.route("/api/v1", subscriptionRoutes(routeDeps));
	app.route("/api/v1", tokenRoutes(routeDeps));
	app.route("/api/v1", agentRoutes(routeDeps));
	app.route("/api/v1", webhookRoutes(routeDeps));
	app.route("/api/v1", githubRoutes(routeDeps));
	app.route("/api/v1", importRoutes(routeDeps));
	app.route("/api/v1", exportRoutes(routeDeps));
	app.route("/api/v1", mcpConnectionRoutes(routeDeps));
	app.route("/api/v1", appearanceRoutes(routeDeps));
	app.route("/api/v1", mailRoutes(routeDeps));
	app.route("/api/v1", licenseRoutes(routeDeps));
	app.route("/api/v1", consentRoutes(routeDeps));
	// Last of `/api/v1`: the extension's routes shadow none of Pulso's.
	app.route("/api/v1", extensionRoutes(routeDeps));

	// Outside /api: no session middleware and no Origin check (see each module).
	app.route("/", wellKnownRoutes(routeDeps));
	app.route("/", brandRoutes(routeDeps));
	app.route("/", oauth2Routes(routeDeps));
	app.route("/", mcpRoutes(routeDeps));
	app.route("/", extensionAssetRoutes(routeDeps));

	if (deps.config.webDir && existsSync(deps.config.webDir)) {
		app.get("*", staticFiles(deps.config.webDir, deps.ctx));
	}

	app.notFound(notFound);
	app.onError(handleError);
	return app;
}
