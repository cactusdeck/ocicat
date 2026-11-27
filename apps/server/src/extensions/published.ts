import { createHash } from "node:crypto";
import {
	DEFAULT_APP_NAME,
	DEFAULT_MCP_NAME,
	type InstanceDTO,
} from "@cactusdeck/pulso-shared";
import type { Extension, ExtensionParts } from "./types";

// Lives in shared: a signed module's manifest lists its files by these paths too.
export { isPlainPath } from "@cactusdeck/pulso-shared";

/** A sign-in method's path without the slash it may start with. */
export const methodPath = (path: string): string => path.replace(/^\//, "");

/**
 * Where the chunk of this id, version and build lives: `/ext/<id>/<hash>`.
 * Cached for good, so the hash covers the bytes when the build is known.
 */
export function webBase(
	ext: Pick<Extension, "id" | "version"> & { build?: string | undefined },
): string {
	const hash = createHash("sha256")
		.update(ext.id + ext.version + (ext.build ?? ""))
		.digest("hex")
		.slice(0, 12);
	return `/ext/${ext.id}/${hash}`;
}

export type PublishedExtension = {
	extension: InstanceDTO["extension"];
	methods: InstanceDTO["auth"]["methods"];
	/** For `/instance` alone. An `appName` of "instance" is the installation's name of the moment. */
	branding: InstanceDTO["branding"];
};

/**
 * What `/instance` and `pulso.json` say of an extension, public: no status,
 * no pieces. A copy: the host makes it when it validates them.
 */
export function publishedExtension(
	active: {
		ext: Extension;
		parts: ExtensionParts;
		branding: InstanceDTO["branding"];
	} | null,
): PublishedExtension {
	if (!active)
		return {
			extension: null,
			methods: [],
			branding: {
				showPoweredBy: true,
				appName: DEFAULT_APP_NAME,
				mcpName: DEFAULT_MCP_NAME,
			},
		};
	const { ext, parts, branding } = active;
	return {
		branding,
		extension: {
			id: ext.id,
			version: ext.version,
			web: parts.web ? `${webBase(ext)}/${parts.web.entry}` : null,
		},
		methods: (parts.loginMethods ?? []).map(({ id, label, path }) => ({
			id,
			label: { es: label.es, en: label.en },
			href: `/api/v1/ext/${ext.id}/${methodPath(path)}`,
		})),
	};
}
