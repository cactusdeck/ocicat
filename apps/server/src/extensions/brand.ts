import { BRAND_WAIT_MS, type BrandHooks } from "@cactusdeck/pulso-core";
import {
	DEFAULT_APP_NAME,
	DEFAULT_MCP_NAME,
	InstanceName,
	thrownMessage,
} from "@cactusdeck/pulso-shared";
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
export const NOT_IN_A_NAME = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
/** The most CSS a module may append to `/theme.css`, in UTF-8 bytes. */
export const BRAND_CSS_MAX_BYTES = 256 * 1024;
/**
 * How long an activation's answer to `css` is served before asking again:
 * `/theme.css` is public and asked on every page, so neither a slow module nor
 * one that fails holds or logs every load.
 */
export const BRAND_CSS_TTL_MS = 60_000;

/**
 * A brand's values as checked, the callbacks bound to the object that brought
 * them: what the next `host.brand.set` keeps of a part it has to ignore.
 */
export type CheckedBrand = {
	showPoweredBy: boolean;
	/** `null` keeps "Pulso"; "instance" is the installation's name. */
	appName: string | null;
	mcpName: string;
	css: (() => Promise<string>) | null;
	mail: BrandHooks["mail"] | null;
	mailFooter: BrandHooks["mailFooter"] | null;
};

/** Without an extension's brand. */
const COMMUNITY_BRAND: CheckedBrand = {
	showPoweredBy: true,
	appName: null,
	mcpName: MCP_NAME,
	css: null,
	mail: null,
	mailFooter: null,
};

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
	/** What was taken, for a later change to keep what it cannot take. */
	checked: CheckedBrand;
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
 * Reads `given` once. A value that is not valid is ignored with a warning and
 * listed: that part stays what `kept` says (Community's when activating),
 * so white label never comes out of a mistake.
 */
export function plannedBrand(
	given: BrandParts | undefined,
	deps: {
		/** Enters this very activation; `null` once it is out. */
		enter(): ExtensionCall | null;
		warn(message: string): void;
		/** The clock `BRAND_CSS_TTL_MS` is measured on. */
		now(): number;
		/** What an ignored part keeps: the brand in force when it changes. */
		kept?: CheckedBrand;
	},
): PlannedBrand & { ignored: Array<keyof BrandParts> } {
	const kept = deps.kept ?? COMMUNITY_BRAND;
	const { showPoweredBy, appName, mcpName, css, mail, mailFooter } =
		given ?? {};
	const checked: CheckedBrand = { ...COMMUNITY_BRAND };
	const ignored: Array<keyof BrandParts> = [];
	const ignore = <K extends keyof BrandParts & keyof CheckedBrand>(
		key: K,
		rule: string,
	) => {
		ignored.push(key);
		(checked as Record<K, unknown>)[key] = kept[key];
		deps.warn(`ignoring brand.${key}: ${rule}`);
	};

	if (typeof showPoweredBy === "boolean") checked.showPoweredBy = showPoweredBy;
	else if (showPoweredBy !== undefined)
		ignore("showPoweredBy", "only true or false is accepted");

	if (appName !== undefined) {
		const parsed = InstanceName.safeParse(appName);
		// The raw value: a BOM or a mark at an end is not trimmed into a clean name.
		if (
			parsed.success &&
			typeof appName === "string" &&
			!NOT_IN_A_NAME.test(appName)
		)
			checked.appName = parsed.data;
		else
			ignore(
				"appName",
				'only "instance" or a one-line name of 1 to 60 characters is accepted',
			);
	}

	if (typeof mcpName === "string" && MCP_NAME_SHAPE.test(mcpName))
		checked.mcpName = mcpName;
	else if (mcpName !== undefined)
		ignore(
			"mcpName",
			"only lowercase letters, digits and hyphens are accepted, 1 to 32 characters",
		);

	// Called on the brand they came in.
	if (typeof css === "function") checked.css = css.bind(given);
	else if (css !== undefined) ignore("css", "it is not a function");
	if (typeof mail === "function") checked.mail = mail.bind(given);
	else if (mail !== undefined) ignore("mail", "it is not a function");
	if (typeof mailFooter === "function")
		checked.mailFooter = mailFooter.bind(given);
	else if (mailFooter !== undefined)
		ignore("mailFooter", "it is not a function");

	return { ...brandOf(checked, deps), checked, ignored };
}

/** The brand `checked` says, as the host plugs it in. */
function brandOf(
	checked: CheckedBrand,
	deps: Pick<Parameters<typeof plannedBrand>[1], "enter" | "warn" | "now">,
): Omit<PlannedBrand, "checked"> {
	const { showPoweredBy: shown, css, mail, mailFooter } = checked;
	const name = checked.appName ?? DEFAULT_APP_NAME;
	const server = checked.mcpName;
	// Said once per brand plugged in: `/theme.css` is public, and asked on every page.
	let tooBig = false;
	/** The last answer to `css`, asked at `at` (in flight while it is pending). */
	let lastCss: { at: number; text: Promise<string> } | null = null;

	/** What `css` answers now, through `call`: "" (and a warning) unless fit to serve. */
	async function askCss(
		call: ExtensionCall,
		css: () => Promise<string>,
	): Promise<string> {
		try {
			const text: unknown = await answerOf(call, css);
			if (typeof text !== "string")
				deps.warn("brand.css did not return text: only the theme is served");
			else if (Buffer.byteLength(text) <= BRAND_CSS_MAX_BYTES) return text;
			else if (!tooBig) {
				tooBig = true;
				deps.warn(
					`brand.css is over ${BRAND_CSS_MAX_BYTES / 1024} KB: only the theme is served (no further warning until another activation or brand change)`,
				);
			}
		} catch (e) {
			const why = wasAbandoned(e)
				? "it did not answer in time"
				: thrownMessage(e);
			deps.warn(`brand.css failed: ${why}`);
		}
		return "";
	}
	const named: BrandHooks | null =
		checked.appName === null
			? null
			: name === "instance"
				? { appName: DEFAULT_APP_NAME, appNameIsInstallation: true }
				: { appName: name };

	return {
		branding: { showPoweredBy: shown, appName: name, mcpName: server },
		mcpName: server,
		async css() {
			if (!css) return "";
			const now = deps.now();
			// Shared while in flight, and kept a minute, failures included.
			if (lastCss && now - lastCss.at < BRAND_CSS_TTL_MS) return lastCss.text;
			const call = deps.enter();
			if (!call) return "";
			const text = askCss(call, css);
			lastCss = { at: now, text };
			return text;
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
