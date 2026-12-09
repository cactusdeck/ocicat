import type {
	PulsoJson,
	ThemeDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

export interface ThemeHandlerHelpers {
	err(status: number, code: string, message: string): Response;
	me(): unknown;
	unauth(): Response;
	roleIn(wsId: string): string | undefined;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

/** What `/.well-known/ocicat.json` says: the installation only, named as the installation is. */
export const publishedInstance = (db: FakeDb): PulsoJson => ({
	format: 1,
	name: db.instance.name,
	url: db.mcp.url.replace(/\/mcp$/, ""),
	version: db.instance.version,
	api: { version: db.instance.apiVersion, base: "/api/v1" },
	auth: {
		password: true,
		google: db.instance.auth.google,
		github: db.instance.auth.github,
		methods: db.instance.auth.methods,
	},
	...(db.instance.extension
		? {
				extension: {
					id: db.instance.extension.id,
					version: db.instance.extension.version,
				},
			}
		: {}),
	mcp: { url: db.mcp.url, requiresHttps: db.mcp.requiresHttps, oauth: true },
	theme: { ...db.theme, name: db.instance.name, workspaceId: null },
});

/** The public document, the installation's stylesheet and a space's theme, as the server answers them. */
export function themeHandlers(db: FakeDb, h: ThemeHandlerHelpers) {
	return [
		http.get("/.well-known/ocicat.json", () => {
			return HttpResponse.json(publishedInstance(db));
		}),
		http.get("/api/v1/workspaces/:ws/theme", ({ params }) => {
			if (!h.me()) return h.unauth();
			const workspace = h.ws(params.ws);
			if (!workspace || !h.roleIn(workspace.id))
				return h.err(404, "not_found", "No encontramos ese espacio");
			const own: ThemeDTO | undefined = db.workspaceThemes[workspace.id];
			return HttpResponse.json(
				own ?? {
					...db.theme,
					name: db.instance.name,
					workspaceId: workspace.id,
				},
			);
		}),
	];
}
