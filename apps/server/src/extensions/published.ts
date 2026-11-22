import { createHash } from "node:crypto";
import {
	DEFAULT_APP_NAME,
	DEFAULT_MCP_NAME,
	type InstanceDTO,
} from "@cactusdeck/pulso-shared";
import type { Extension, ExtensionParts } from "./types";

const SEGMENT = /^[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]*$/;

/**
 * A relative path that means the same to whoever reads it: plain segments
 * with no `.` or `..`, empty segment, percent, backslash, query or scheme.
 */
export function isPlainPath(path: string): boolean {
	return path.split("/").every((segment) => SEGMENT.test(segment));
}

/** A sign-in method's path without the slash it may start with. */
export const methodPath = (path: string): string => path.replace(/^\//, "");

/** Where the chunk of this id and version lives: `/ext/<id>/<hash>`. */
export function webBase(ext: Pick<Extension, "id" | "version">): string {
	const hash = createHash("sha256")
		.update(ext.id + ext.version)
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
