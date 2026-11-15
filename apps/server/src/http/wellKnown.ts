import type {
	AuthorizationServerMetadata,
	ProtectedResourceMetadata,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { RouteDeps } from "./app";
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
export function wellKnownRoutes({ config }: RouteDeps): Hono<AppEnv> {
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

	return routes;
}
