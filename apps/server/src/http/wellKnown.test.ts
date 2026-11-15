import {
	AuthorizationServerMetadata,
	ProtectedResourceMetadata,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { makeTestApp } from "../testing/client";

const CASES = [
	["without a trailing slash", "https://pulso.test"],
	["with a trailing slash", "https://pulso.test/"],
] as const;

describe.each(CASES)(
	"OAuth metadata (PULSO_PUBLIC_URL %s)",
	(_name, publicUrl) => {
		it("serves RFC 9728 protected-resource metadata on the root and the /mcp path", async () => {
			const t = await makeTestApp({ publicUrl });
			const anon = t.client({ origin: null });
			for (const path of [
				"/.well-known/oauth-protected-resource",
				"/.well-known/oauth-protected-resource/mcp",
			]) {
				const res = await anon.get(path);
				expect(res.status, path).toBe(200);
				expect(res.res.headers.get("content-type")).toContain(
					"application/json",
				);
				const meta = ProtectedResourceMetadata.parse(res.body);
				expect(meta.resource).toBe("https://pulso.test/mcp");
				expect(meta.authorization_servers).toEqual(["https://pulso.test"]);
				expect(meta.scopes_supported).toEqual(["read", "write"]);
				expect(meta.bearer_methods_supported).toEqual(["header"]);
			}
		});

		it("serves RFC 8414 authorization-server metadata", async () => {
			const t = await makeTestApp({ publicUrl });
			const res = await t
				.client({ origin: null })
				.get("/.well-known/oauth-authorization-server");
			expect(res.status).toBe(200);
			const meta = AuthorizationServerMetadata.parse(res.body);
			expect(meta).toMatchObject({
				issuer: "https://pulso.test",
				authorization_endpoint: "https://pulso.test/oauth/authorize",
				token_endpoint: "https://pulso.test/oauth/token",
				registration_endpoint: "https://pulso.test/oauth/register",
				revocation_endpoint: "https://pulso.test/oauth/revoke",
				response_types_supported: ["code"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				code_challenge_methods_supported: ["S256"],
				token_endpoint_auth_methods_supported: ["none"],
				scopes_supported: ["read", "write"],
			});
		});
	},
);

describe("metadata CORS and plumbing", () => {
	it("answers browsers from any origin, without credentials, and the preflight", async () => {
		const t = await makeTestApp();
		const anon = t.client({ origin: "https://claude.ai" });
		const res = await anon.get("/.well-known/oauth-authorization-server");
		expect(res.res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.res.headers.get("access-control-allow-credentials")).toBeNull();
		const pre = await anon.request(
			"OPTIONS",
			"/.well-known/oauth-protected-resource/mcp",
			undefined,
			{
				"access-control-request-method": "GET",
				"access-control-request-headers": "mcp-protocol-version",
			},
		);
		expect(pre.status).toBe(204);
		expect(pre.res.headers.get("access-control-allow-origin")).toBe("*");
		expect(
			pre.res.headers.get("access-control-allow-headers")?.toLowerCase(),
		).toContain("mcp-protocol-version");
	});

	it("needs no session and does not touch cookies", async () => {
		const t = await makeTestApp();
		const res = await t
			.client({ origin: null })
			.get("/.well-known/oauth-authorization-server");
		expect(res.res.headers.getSetCookie()).toEqual([]);
	});

	it("only answers GET", async () => {
		const t = await makeTestApp();
		const res = await t
			.client()
			.post("/.well-known/oauth-authorization-server", {});
		expect(res.status).toBe(404);
	});
});
