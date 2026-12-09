// The MCP guides copy what the "Connect an agent" screen gives each client. The screen's text
// builders live in apps/web/src/features/agents/connect.ts: this test generates every block
// from them (for a sample domain), swaps the domain for the guide's marker and requires the
// guide to carry that exact block. If connect.ts changes and a guide does not, this goes red.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const connect = await import(
	pathToFileURL(join(root, "apps/web/src/features/agents/connect.ts")).href
);

const DOMAIN = "board.example.com";
const URL_ = `https://${DOMAIN}/mcp`;
/** The token placeholder the screen shows in each language (agents.token.placeholder). */
const LANGS = [
	{
		dir: "docs/mcp",
		marker: "{your-domain}",
		other: "{tu-dominio}",
		token: "<YOUR_TOKEN>",
	},
	{
		dir: "docs/es/mcp",
		marker: "{tu-dominio}",
		other: "{your-domain}",
		token: "<TU_TOKEN>",
	},
];

const FENCE = /^[ \t]*```(\w*)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
const unindent = (body) => {
	const lines = body.replace(/\n$/, "").split("\n");
	const pad = Math.min(
		...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length),
	);
	return lines
		.map((l) => l.slice(pad))
		.join("\n")
		.trim();
};
const blocksOf = (text) =>
	[...text.matchAll(FENCE)].map((m) => ({ lang: m[1], body: unindent(m[2]) }));

/** What each guide must carry, from the screen's own builders. `token` is the placeholder. */
function expected(token) {
	const withToken = (fn) => fn(URL_, token);
	const bare = (fn) => fn(URL_, null);
	const bridge = bridgeParts(connect.bridgeCommand(URL_, null));
	return {
		"claude-ai.md": [URL_],
		"claude-desktop.md": [URL_],
		"claude-code.md": [
			bare(connect.claudeCodeCommand),
			withToken(connect.claudeCodeCommand),
		],
		"cursor.md": [bare(connect.cursorJson), withToken(connect.cursorJson)],
		"vscode.md": [bare(connect.vscodeJson), withToken(connect.vscodeJson)],
		"windsurf.md": [
			bare(connect.windsurfJson),
			withToken(connect.windsurfJson),
		],
		"other-client.md": [
			URL_,
			`Authorization: Bearer ${token}`,
			connect.bridgeCommand(URL_, null),
			connect.bridgeCommand(URL_, token),
		],
		// Claude Desktop starts the bridge itself: its config is the bridge command in JSON.
		bridgeConfig: JSON.stringify({
			mcpServers: {
				ocicat: {
					command: bridge.command,
					args: ["-y", ...bridge.args],
					env: { OCICAT_TOKEN: token },
				},
			},
		}),
	};
}

/** `npx ocicat-mcp --url X` as a command and its arguments. */
function bridgeParts(line) {
	const [command, ...args] = line.split(" ");
	return { command, args };
}

const normalize = (text, { marker, token }) =>
	text.replaceAll(marker, DOMAIN).replaceAll(token, "<YOUR_TOKEN>");
const canonical = (text) => {
	try {
		return JSON.stringify(JSON.parse(text));
	} catch {
		return text;
	}
};
/** Does the guide carry this block (JSON blocks compare as data, other blocks as text)? */
const carries = (guide, block, lang) =>
	blocksOf(guide).some(
		(b) => canonical(normalize(b.body, lang)) === canonical(block),
	);

const read = (dir, name) => readFileSync(join(root, dir, name), "utf8");

test("every guide carries the blocks the connect screen generates", () => {
	let checked = 0;
	for (const lang of LANGS) {
		const want = expected("<YOUR_TOKEN>");
		for (const [name, blocks] of Object.entries(want)) {
			if (name === "bridgeConfig") continue;
			const guide = read(lang.dir, name);
			for (const block of blocks) {
				assert.ok(
					carries(guide, block, lang),
					`${lang.dir}/${name} lacks the block:\n${block}`,
				);
				checked += 1;
			}
		}
		assert.ok(
			carries(read(lang.dir, "claude-desktop.md"), want.bridgeConfig, lang),
			`${lang.dir}/claude-desktop.md: the bridge config drifted from bridgeCommand`,
		);
	}
	assert.ok(checked >= 28, `only ${checked} blocks were compared`);
});

test("a block that drifted from the connect screen is caught", () => {
	const lang = LANGS[0];
	const guide = read(lang.dir, "claude-code.md");
	const drifted = connect.claudeCodeCommand(URL_, null, "other-name");
	assert.ok(!carries(guide, drifted, lang));
	assert.ok(carries(guide, connect.claudeCodeCommand(URL_, null), lang));
	assert.ok(
		!carries(
			guide,
			connect.cursorJson(URL_, null).replace("url", "serverUrl"),
			lang,
		),
	);
});

test("each guide uses the marker of its own language and no real domain", () => {
	const names = readdirSync(join(root, "docs/mcp"));
	assert.equal(names.length, 8);
	for (const { dir, marker, other } of LANGS)
		for (const name of names) {
			const text = read(dir, name);
			assert.ok(!text.includes(other), `${dir}/${name} uses ${other}`);
			assert.ok(!text.includes(DOMAIN), `${dir}/${name} names ${DOMAIN}`);
			if (name !== "README.md")
				assert.ok(text.includes(marker), `${dir}/${name} has no ${marker}`);
		}
});

test("the guides name the server as the screen does and carry no old name or real token", () => {
	assert.match(connect.claudeCodeCommand(URL_, null), / ocicat https:/);
	for (const { dir } of LANGS)
		for (const name of readdirSync(join(root, "docs/mcp")))
			assert.doesNotMatch(
				read(dir, name),
				/\bpulso\b|ocicat_pat_[a-z0-9]{6,}/i,
			);
});

test("every JSON block parses and the other-client guide names the bridge", () => {
	let parsed = 0;
	for (const { dir } of LANGS) {
		for (const name of readdirSync(join(root, "docs/mcp")))
			for (const b of blocksOf(read(dir, name)))
				if (b.lang === "json") {
					JSON.parse(b.body);
					parsed += 1;
				}
		const other = read(dir, "other-client.md");
		assert.match(other, /npx ocicat-mcp --url https:\/\//);
		assert.match(other, /OCICAT_TOKEN=/);
	}
	assert.ok(parsed >= 14, `only ${parsed} JSON blocks`);
});
