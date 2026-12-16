import { createHash, randomBytes } from "node:crypto";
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

/**
 * `<config>/ocicat-mcp/<host>@<hash>.json`: one store per /mcp address. The host (port included,
 * `host_8787`, cut to 64 characters) is there to be read by people; the hash of scheme, host, port and path is what
 * keeps two installations on one host apart. The `@` never appears in the host-only names of
 * 1.0.0, so those stores are never read: their origin cannot be told, and the person signs in
 * again once.
 */
export function storePath(
	url: URL,
	env: Record<string, string | undefined>,
	home: string,
): string {
	const base = env.XDG_CONFIG_HOME || `${home}/.config`;
	// At most 64 characters, so a long host cannot make the name too long for the file system.
	const host = url.host.replace(/[^A-Za-z0-9.-]/g, "_").slice(0, 64);
	const key = createHash("sha256")
		.update(`${url.origin}${url.pathname}`)
		.digest("hex")
		.slice(0, 32);
	return `${base}/ocicat-mcp/${host}@${key}.json`;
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
