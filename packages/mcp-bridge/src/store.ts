import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
	OAuthClientInformationMixed,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

/** What is kept between runs for one installation: the registered client and its tokens. */
export type Store = {
	clientInformation?: OAuthClientInformationMixed;
	tokens?: OAuthTokens;
};

/** `<config>/ocicat-mcp/<host>.json`; the port is part of the name (`host_8787`). */
export function storePath(
	url: URL,
	env: Record<string, string | undefined>,
	home: string,
): string {
	const base = env.XDG_CONFIG_HOME || `${home}/.config`;
	return `${base}/ocicat-mcp/${url.host.replace(/[^A-Za-z0-9.-]/g, "_")}.json`;
}

/** A missing or unreadable file is an empty store: the person signs in again. */
export async function readStore(file: string): Promise<Store> {
	try {
		const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
		return parsed && typeof parsed === "object" ? (parsed as Store) : {};
	} catch {
		return {};
	}
}

/** Written to a sibling file with mode 600 and renamed, so it is never readable by others. */
export async function writeStore(file: string, store: Store): Promise<void> {
	const dir = dirname(file);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await chmod(dir, 0o700);
	// A random name opened with `wx` never follows a link planted at a predictable path.
	const tmp = `${file}.${randomBytes(8).toString("hex")}.tmp`;
	await writeFile(tmp, JSON.stringify(store, null, 2), {
		mode: 0o600,
		flag: "wx",
	});
	await chmod(tmp, 0o600);
	await rename(tmp, file);
}
