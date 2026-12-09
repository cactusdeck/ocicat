import { getInstance, getInstanceTheme } from "@cactusdeck/pulso-core";
import {
	type AuthorizationServerMetadata,
	type ProtectedResourceMetadata,
	PULSO_JSON_FORMAT,
	type PulsoJson,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { isLocalOrigin } from "../config";
import { publishedExtension } from "../extensions/published";
import type { RouteDeps } from "./app";
import { digest, matches, notModified } from "./conditional";
import type { AppEnv } from "./session";

/** The public URL without a trailing slash: every URL below is built from it. */
export function baseUrl(publicUrl: string): string {
	return publicUrl.replace(/\/+$/, "");
}

/** The MCP URL: the OAuth `resource` of this server. */
export function resourceUrl(publicUrl: string): string {
	return `${baseUrl(publicUrl)}/mcp`;
}

/**
 * OAuth discovery documents (RFC 9728 and RFC 8414), public and readable from
 * any origin: web MCP clients fetch them from the browser. Outside `/api/*`, so
 * no session, no Origin check.
 */
export function wellKnownRoutes({
	ctx,
	config,
	extensions,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const base = baseUrl(config.publicUrl);

	routes.use(
		"/.well-known/*",
		cors({
			origin: "*",
			allowMethods: ["GET", "OPTIONS"],
			allowHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version"],
			maxAge: 600,
		}),
	);

	const resourceMetadata = (): ProtectedResourceMetadata => ({
		resource: resourceUrl(config.publicUrl),
		authorization_servers: [base],
		scopes_supported: ["read", "write"],
		bearer_methods_supported: ["header"],
	});
	// Clients ask for the path-qualified document first, then the root one.
	for (const path of [
		"/.well-known/oauth-protected-resource",
		"/.well-known/oauth-protected-resource/mcp",
	])
		routes.get(path, (c) => {
			c.header("Cache-Control", "public, max-age=300");
			return c.json(resourceMetadata());
		});

	routes.get("/.well-known/oauth-authorization-server", (c) => {
		const meta: AuthorizationServerMetadata = {
			issuer: base,
			authorization_endpoint: `${base}/oauth/authorize`,
			token_endpoint: `${base}/oauth/token`,
			registration_endpoint: `${base}/oauth/register`,
			revocation_endpoint: `${base}/oauth/revoke`,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			token_endpoint_auth_methods_supported: ["none"],
			scopes_supported: ["read", "write"],
		};
		c.header("Cache-Control", "public, max-age=300");
		return c.json(meta);
	});

	// What another client or a script needs to find this installation. Installation
	// data only: no workspace, person or setup state, and every URL from the
	// configured public URL, never from a request header.
	routes.get("/.well-known/ocicat.json", async (c) => {
		const [instance, theme] = await Promise.all([
			getInstance(ctx),
			getInstanceTheme(ctx),
		]);
		const { extension, methods } =
			extensions?.published() ?? publishedExtension(null);
		const doc: PulsoJson = {
			format: PULSO_JSON_FORMAT,
			name: instance.name,
			url: base,
			version: instance.version,
			api: { version: instance.apiVersion, base: "/api/v1" },
			auth: { ...instance.auth, methods },
			...(extension
				? { extension: { id: extension.id, version: extension.version } }
				: {}),
			mcp: {
				url: resourceUrl(config.publicUrl),
				requiresHttps: !isLocalOrigin(config.publicUrl),
				oauth: true,
			},
			theme: { ...theme, workspaceId: null },
		};
		const body = JSON.stringify(doc);
		const etag = `"${instance.version}-t${theme.version}-${digest(body)}"`;
		const cache = "public, max-age=60";
		if (matches(c, etag)) return notModified(c, etag, cache);
		return c.body(body, 200, {
			"Content-Type": "application/json; charset=UTF-8",
			"Cache-Control": cache,
			ETag: etag,
		});
	});

	return routes;
}
