import { BRAND_WAIT_MS, type BrandHooks } from "@cactusdeck/pulso-core";
import {
	DEFAULT_APP_NAME,
	DEFAULT_MCP_NAME,
	InstanceName,
} from "@cactusdeck/pulso-shared";
import { thrownMessage } from "../thrown";
import { Abandoned, untilAbandoned, wasAbandoned } from "./abandon";
import type { ExtensionCall } from "./host";
import type { PublishedExtension } from "./published";
import type { BrandParts } from "./types";

// An extension's brand as one activation plugs it in: the values checked and
// copied, the callbacks behind the host's count of calls and a wait they
// cannot stretch.

/** The MCP server's name without an extension's. */
export const MCP_NAME = DEFAULT_MCP_NAME;
const MCP_NAME_SHAPE = /^[a-z0-9-]{1,32}$/;
/** What has no place in a name shown on one line: controls, invisible and bidi formatting, separators. */
const NOT_IN_A_NAME = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
/** The most CSS a module may append to `/theme.css`, in UTF-8 bytes. */
export const BRAND_CSS_MAX_BYTES = 256 * 1024;

export type PlannedBrand = {
	branding: PublishedExtension["branding"];
	mcpName: string;
	/** What goes after the theme in `/theme.css`: "" when there is nothing. Never rejects. */
	css(): Promise<string>;
	/**
	 * What core gets (`ctx.hooks.brand`). Named after the installation, its
	 * `appName` is filled in when it is plugged in, and core keeps it current.
	 */
	hooks: BrandHooks | null;
};

/**
 * What `work`, the module's, answers within `BRAND_WAIT_MS` and before the
 * host gives up on `call`, else `Abandoned`. The call has left either way:
 * nobody waits for it any more.
 */
async function answerOf<T>(
	call: ExtensionCall,
	work: () => Promise<T>,
): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Abandoned()), BRAND_WAIT_MS);
	});
	try {
		return await Promise.race([untilAbandoned(call, work), late]);
	} finally {
		clearTimeout(timer);
		call.leave();
	}
}

/**
 * Reads `given` once. A value that is not valid is ignored with a warning,
 * which leaves Community's: white label never comes out of a mistake.
 */
export function plannedBrand(
	given: BrandParts | undefined,
	deps: {
		/** Enters this very activation; `null` once it is out. */
		enter(): ExtensionCall | null;
		warn(message: string): void;
	},
): PlannedBrand {
	const { showPoweredBy, appName, mcpName } = given ?? {};
	const ignored = (key: keyof BrandParts, rule: string) =>
		deps.warn(`se ignora brand.${key}: ${rule}`);

	let shown = true;
	if (typeof showPoweredBy === "boolean") shown = showPoweredBy;
	else if (showPoweredBy !== undefined)
		ignored("showPoweredBy", "solo vale true o false");

	let name = DEFAULT_APP_NAME;
	let renamed = false;
	if (appName !== undefined) {
		const parsed = InstanceName.safeParse(appName);
		// The raw value: a BOM or a mark at an end is not trimmed into a clean name.
		if (
			parsed.success &&
			typeof appName === "string" &&
			!NOT_IN_A_NAME.test(appName)
		) {
			name = parsed.data;
			renamed = true;
		} else
			ignored(
				"appName",
				'solo vale "instance" o un nombre de una línea, de 1 a 60 caracteres',
			);
	}

	let server = MCP_NAME;
	if (typeof mcpName === "string" && MCP_NAME_SHAPE.test(mcpName))
		server = mcpName;
	else if (mcpName !== undefined)
		ignored(
			"mcpName",
			"solo valen minúsculas, cifras y guiones, de 1 a 32 caracteres",
		);

	const css = given?.css?.bind(given);
	const mail = given?.mail?.bind(given);
	const mailFooter = given?.mailFooter?.bind(given);
	// Said once per activation: `/theme.css` is public, and asked on every page.
	let tooBig = false;
	const named: BrandHooks | null = !renamed
		? null
		: name === "instance"
			? { appName: DEFAULT_APP_NAME, appNameIsInstallation: true }
			: { appName: name };

	return {
		branding: { showPoweredBy: shown, appName: name, mcpName: server },
		mcpName: server,
		async css() {
			if (!css) return "";
			const call = deps.enter();
			if (!call) return "";
			try {
				const text: unknown = await answerOf(call, css);
				if (typeof text !== "string")
					deps.warn("brand.css no devolvió texto: se sirve solo el tema");
				else if (Buffer.byteLength(text) <= BRAND_CSS_MAX_BYTES) return text;
				else if (!tooBig) {
					tooBig = true;
					deps.warn(
						`brand.css pasa de ${BRAND_CSS_MAX_BYTES / 1024} KB: se sirve solo el tema (no se vuelve a avisar hasta otra activación)`,
					);
				}
			} catch (e) {
				const why = wasAbandoned(e)
					? "no respondió a tiempo"
					: thrownMessage(e);
				deps.warn(`falló brand.css: ${why}`);
			}
			return "";
		},
		hooks:
			named || mail || mailFooter || !shown
				? {
						...named,
						// No "Sent with Pulso" either, unless the module's own footer.
						...(shown ? {} : { hidePoweredBy: true }),
						// Synchronous: core calls it at once, so there is nothing to wait for.
						...(mailFooter ? { mailFooter } : {}),
						// What it throws is core's to contain, and is never read: it may carry the links.
						...(mail
							? {
									mail: async (q) => {
										const call = deps.enter();
										return call ? answerOf(call, () => mail(q)) : null;
									},
								}
							: {}),
					}
				: null,
	};
}
