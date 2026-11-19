// The integration guides (docs/integraciones) say what the code does: the events, the
// limits and the columns they list are the ones in the code, every link leads somewhere,
// and the signature examples really verify a signature (Node always, Python when found).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");
const GUIDES = ["webhooks", "github", "importar", "exportar"];
const guide = (name) => read(`docs/integraciones/${name}.md`);

/** The text of the code blocks of `lang` in a guide. */
function blocks(text, lang) {
	const out = [];
	const re = new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\`$`, "gm");
	for (const m of text.matchAll(re)) out.push(m[1]);
	return out;
}

/** The string literals of `export const NAME = [ ... ]` in a source file. */
function listOf(file, name) {
	const m = new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]`).exec(
		read(file),
	);
	assert.ok(m, `${name} not found in ${file}`);
	return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/** A number written in the source as `export const NAME = 20;` or `25 * 1024 * 1024`. */
function constOf(file, name) {
	const m = new RegExp(`export const ${name}\\s*=\\s*([^;]+);`).exec(
		read(file),
	);
	assert.ok(m, `${name} not found in ${file}`);
	return Function(`return (${m[1].replaceAll("_", "")})`)();
}

const sign = (secret, seconds, body) =>
	`t=${seconds},v1=${createHmac("sha256", secret).update(`${seconds}.${body}`).digest("hex")}`;

test("the four guides exist and the install guide links to each one", () => {
	const install = read("docs/install/README.md");
	for (const name of GUIDES) {
		assert.ok(existsSync(join(root, `docs/integraciones/${name}.md`)), name);
		assert.ok(
			install.includes(`../integraciones/${name}.md`),
			`docs/install/README.md does not link ${name}`,
		);
	}
	assert.deepEqual(
		readdirSync(join(root, "docs/integraciones")).sort(),
		GUIDES.map((n) => `${n}.md`).sort(),
	);
});

test("every relative link in the guides leads to a file", () => {
	for (const name of GUIDES) {
		const file = `docs/integraciones/${name}.md`;
		for (const m of guide(name).matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
			const target = m[1];
			if (/^[a-z]+:/i.test(target)) continue;
			assert.ok(
				existsSync(join(root, dirname(file), target)),
				`${file} links ${target}, which does not exist`,
			);
		}
	}
});

test("the webhooks guide names every event, change and header the server sends, and the real limits", () => {
	const text = guide("webhooks");
	const src = "packages/shared/src/schemas/webhook.ts";
	for (const event of [...listOf(src, "WEBHOOK_EVENTS"), "ping"])
		assert.ok(
			text.includes(`\`${event}\``),
			`event ${event} is not documented`,
		);
	for (const change of listOf(src, "WEBHOOK_CHANGES"))
		assert.ok(
			text.includes(`\`${change}\``),
			`change ${change} is not documented`,
		);
	for (const header of ["pulso-signature", "pulso-event", "pulso-delivery"])
		assert.ok(text.includes(`\`${header}\``), header);
	assert.ok(
		text.includes(`**${constOf(src, "WEBHOOKS_PER_WORKSPACE")}** webhooks`),
		"the per-workspace limit",
	);
	assert.ok(
		text.includes(`**${constOf(src, "WEBHOOK_HISTORY")}** entregas`),
		"the history size",
	);
	const queue = read("packages/core/src/services/webhookQueue.ts");
	assert.match(
		queue,
		/WEBHOOK_RETRY_DELAYS_MS = \[\s*60_000,\s*5 \* 60_000,\s*30 \* 60_000,\s*2 \* 3_600_000,\s*\]/,
	);
	assert.match(queue, /WEBHOOK_PAUSE_AFTER = 10;/);
	assert.ok(text.includes("1 minuto, 5 minutos, 30 minutos y 2 horas"));
	assert.ok(text.includes("**10 fallos seguidos**"));
	assert.match(read("apps/server/src/webhooks.ts"), /POST_TIMEOUT_MS = 5_000/);
	assert.ok(text.includes("**5 segundos**"));
});

test("the GitHub guide gives the real address shape and limits", () => {
	const text = guide("github");
	const src = "packages/shared/src/schemas/integration.ts";
	assert.equal(constOf(src, "GITHUB_EVENT_MAX_BYTES"), 1024 * 1024);
	assert.ok(text.includes("**1 MB**"));
	assert.ok(text.includes(`**${constOf(src, "GITHUB_REFS_MAX")}** tareas`));
	assert.ok(
		text.includes(
			`**${constOf(src, "GITHUB_INTEGRATIONS_PER_WORKSPACE")}** repositorios`,
		),
	);
	assert.ok(text.includes("/api/v1/integrations/github/<id>/events"));
	assert.ok(text.includes("X-Hub-Signature-256"));
	for (const event of ["pull_request", "push", "ping"])
		assert.ok(
			read("apps/server/src/http/routes/github.ts").includes(`"${event}"`),
		);
});

test("the import guide gives the real limits", () => {
	const text = guide("importar");
	const src = "packages/shared/src/schemas/import.ts";
	assert.equal(constOf(src, "IMPORT_MAX_BYTES"), 25 * 1024 * 1024);
	assert.equal(constOf(src, "IMPORT_MAX_TASKS"), 20000);
	assert.ok(text.includes("**25 MB**"));
	assert.ok(text.includes("**20.000 tareas**"));
});

test("the export guide lists the CSV columns in the code, in both languages and in order", () => {
	const text = guide("exportar");
	const src = "packages/shared/src/schemas/export.ts";
	const es = listOf(src, "CSV_COLUMNS");
	const en = listOf(src, "CSV_COLUMNS_EN");
	const rows = [...text.matchAll(/^\| ([^|]+) \| ([^|]+) \|$/gm)]
		.map((m) => [m[1].trim(), m[2].trim()])
		.filter(([a]) => a !== "Español" && !/^-+$/.test(a));
	assert.deepEqual(
		rows.filter(([a]) => es.includes(a)).map(([a, b]) => [a, b]),
		es.map((a, i) => [a, en[i]]),
	);
	assert.match(text, /"format": "pulso-export"/);
	assert.match(text, /"version": 1/);
});

const nodeExample = () => {
	const [code] = blocks(guide("webhooks"), "js");
	assert.ok(
		code?.includes("verifyPulsoSignature"),
		"the Node example is missing",
	);
	return code;
};

/** Loads the guide's Node example as a module (no file written: a data: URL). */
async function loadNodeExample(code = nodeExample()) {
	return import(
		`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
	);
}

test("the Node example accepts a good signature and refuses every bad one", async () => {
	const { verifyPulsoSignature } = await loadNodeExample();
	const secret = "whsec_test_secret";
	const body = '{"id":"e1","event":"task.created","note":"ñ é"}';
	const now = 1_790_000_000_000;
	const t = Math.floor(now / 1000);
	assert.equal(
		verifyPulsoSignature(secret, sign(secret, t, body), body, now),
		true,
	);
	assert.equal(
		verifyPulsoSignature(secret, sign(secret, t, body), Buffer.from(body), now),
		true,
		"a Buffer body",
	);
	assert.equal(
		verifyPulsoSignature("other", sign(secret, t, body), body, now),
		false,
	);
	assert.equal(
		verifyPulsoSignature(secret, sign(secret, t, body), `${body} `, now),
		false,
		"a changed body",
	);
	assert.equal(
		verifyPulsoSignature(secret, sign(secret, t - 301, body), body, now),
		false,
		"too old",
	);
	assert.equal(
		verifyPulsoSignature(secret, sign(secret, t + 301, body), body, now),
		false,
		"too new",
	);
	assert.equal(
		verifyPulsoSignature(secret, sign(secret, t - 299, body), body, now),
		true,
	);
	for (const bad of [undefined, "", "garbage", `t=${t},v1=zz`, `t=${t}`])
		assert.equal(
			verifyPulsoSignature(secret, bad, body, now),
			false,
			String(bad),
		);
});

test("the Python example agrees with the Node one", (t) => {
	const probe = spawnSync(
		"python3",
		["-I", "-c", "import sys; print(sys.version_info >= (3, 10))"],
		{
			encoding: "utf8",
		},
	);
	if (probe.status !== 0 || probe.stdout.trim() !== "True")
		return t.skip("Python 3.10 or newer is not installed");
	const [code] = blocks(guide("webhooks"), "python");
	assert.ok(
		code?.includes("verify_pulso_signature"),
		"the Python example is missing",
	);
	const secret = "whsec_test_secret";
	const body = '{"id":"e1","note":"ñ é"}';
	const now = 1_790_000_000;
	const run = (header, text) =>
		spawnSync(
			"python3",
			[
				"-I",
				"-c",
				`${code}\nimport sys\nprint(verify_pulso_signature(sys.argv[1], sys.argv[2], sys.argv[3].encode(), float(sys.argv[4])))`,
				secret,
				header,
				text,
				String(now),
			],
			{ encoding: "utf8" },
		).stdout.trim();
	assert.equal(run(sign(secret, now, body), body), "True");
	assert.equal(run(sign(secret, now, body), `${body} `), "False");
	assert.equal(run(sign(secret, now - 400, body), body), "False");
	assert.equal(run("garbage", body), "False");
});
