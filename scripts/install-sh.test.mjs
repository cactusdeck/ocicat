// Dry runs of deploy/install.sh: everything happens in a temp dir, with fake
// `docker`, `getent`, `curl` and `sleep` first in a PATH that holds nothing else
// but the basic tools the script needs. Nothing real is touched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const deployDir = fileURLToPath(new URL("../deploy/", import.meta.url));
const TOOLS = [
	"sh",
	"sed",
	"tr",
	"cat",
	"chmod",
	"mkdir",
	"dirname",
	"grep",
	"cut",
	"head",
	"tail",
	"rm",
	"mv",
	"cp",
	"id",
	"date",
	"mktemp",
	"wc",
	"printf",
	"awk",
];

function which(tool) {
	for (const dir of ["/usr/bin", "/bin", "/usr/local/bin"]) {
		if (existsSync(join(dir, tool))) return join(dir, tool);
	}
	return null;
}

const FAKES = {
	docker: `#!/bin/sh
echo "docker $*" >> "$FAKE_LOG"
case "$1 $2" in
  "compose version") echo "Docker Compose version v2.0.0"; exit 0 ;;
  "compose up") [ -n "$FAKE_UP_FAILS" ] && { echo "pull access denied" >&2; exit 1; }; exit 0 ;;
  "compose logs")
    case "$3" in
      pulso) [ -n "$FAKE_SETUP_LINE" ] && echo "Para configurar Pulso abre: $FAKE_SETUP_LINE"; exit 0 ;;
      caddy) echo "caddy: fake log line"; exit 0 ;;
    esac ;;
esac
case "$1" in
  info) [ -n "$FAKE_DAEMON_DOWN" ] && exit 1; exit 0 ;;
esac
exit 0
`,
	getent: `#!/bin/sh
echo "getent $*" >> "$FAKE_LOG"
[ -n "$FAKE_NO_DNS" ] && exit 2
echo "203.0.113.7 $2"
`,
	curl: `#!/bin/sh
echo "curl $*" >> "$FAKE_LOG"
out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; esac
  shift
done
if [ -n "$out" ]; then echo 'echo "docker installer ran" >> "$FAKE_LOG"' > "$out"; exit 0; fi
[ -n "$FAKE_HEALTH_FAILS" ] && exit 7
echo '{"ok":true}'
`,
	sleep: "#!/bin/sh\nexit 0\n",
};

function setup({ docker = true, getent = true } = {}) {
	const root = mkdtempSync(join(tmpdir(), "pulso-install-"));
	const bin = join(root, "bin");
	const work = join(root, "deploy");
	mkdirSync(bin);
	mkdirSync(work);
	for (const tool of TOOLS) {
		const real = which(tool);
		if (real) symlinkSync(real, join(bin, tool));
	}
	const fakes = { ...FAKES };
	if (!docker) delete fakes.docker;
	if (!getent) delete fakes.getent;
	for (const [name, body] of Object.entries(fakes)) {
		writeFileSync(join(bin, name), body);
		chmodSync(join(bin, name), 0o755);
	}
	copyFileSync(join(deployDir, "install.sh"), join(work, "install.sh"));
	copyFileSync(join(deployDir, ".env.example"), join(work, ".env.example"));
	const log = join(root, "calls.log");
	writeFileSync(log, "");
	return {
		root,
		work,
		log,
		calls: () => readFileSync(log, "utf8"),
		run(args = [], input = "", env = {}) {
			const r = spawnSync(
				process.env.INSTALL_TEST_SH ?? "sh",
				[join(work, "install.sh"), ...args],
				{
					input,
					encoding: "utf8",
					cwd: root,
					env: {
						PATH: bin,
						HOME: root,
						FAKE_LOG: log,
						FAKE_SETUP_LINE: "https://tablero.example.com/setup?token=abc123",
						INSTALL_WAIT_SECONDS: "9",
						...env,
					},
				},
			);
			return { code: r.status, out: r.stdout + r.stderr };
		},
		done: () => rmSync(root, { recursive: true, force: true }),
	};
}

const envOf = (s) => readFileSync(join(s.work, ".env"), "utf8");

test("happy path writes .env (mode 600), starts compose and shows the setup link and the MCP URL", () => {
	const s = setup();
	try {
		const r = s.run([
			"--domain",
			"tablero.example.com",
			"--email",
			"yo@example.com",
			"--yes",
		]);
		assert.equal(r.code, 0, r.out);
		const env = envOf(s);
		assert.match(env, /^PULSO_DOMAIN=tablero\.example\.com$/m);
		assert.match(env, /^ACME_EMAIL=yo@example\.com$/m);
		assert.equal(statSync(join(s.work, ".env")).mode & 0o777, 0o600);
		assert.match(s.calls(), /docker compose up -d/);
		assert.match(
			s.calls(),
			/curl .*https:\/\/tablero\.example\.com\/api\/v1\/health/,
		);
		assert.match(
			r.out,
			/Para configurar Pulso abre: https:\/\/tablero\.example\.com\/setup\?token=abc123/,
		);
		assert.match(r.out, /https:\/\/tablero\.example\.com\/mcp/);
	} finally {
		s.done();
	}
});

test("asks for the domain and the email when no options are given", () => {
	const s = setup();
	try {
		const r = s.run([], "tablero.example.com\n\n");
		assert.equal(r.code, 0, r.out);
		assert.match(envOf(s), /^PULSO_DOMAIN=tablero\.example\.com$/m);
		assert.match(envOf(s), /^ACME_EMAIL=$/m);
	} finally {
		s.done();
	}
});

test("normalizes https://Tablero.Example.com/ to tablero.example.com", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "  https://Tablero.Example.com/  ", "--yes"]);
		assert.equal(r.code, 0, r.out);
		assert.match(envOf(s), /^PULSO_DOMAIN=tablero\.example\.com$/m);
		assert.match(s.calls(), /getent hosts tablero\.example\.com/);
	} finally {
		s.done();
	}
});

test("an invalid domain asks again; with --domain it exits 2 and writes nothing", () => {
	const s = setup();
	try {
		const again = s.run([], "mi empresa\ntablero.example.com\n\n");
		assert.equal(again.code, 0, again.out);
		assert.match(again.out, /no es un nombre de dominio válido/i);
		assert.match(envOf(s), /^PULSO_DOMAIN=tablero\.example\.com$/m);
	} finally {
		s.done();
	}
	const t = setup();
	try {
		const r = t.run(["--domain", "mi empresa", "--yes"]);
		assert.equal(r.code, 2, r.out);
		assert.equal(existsSync(join(t.work, ".env")), false);
		assert.doesNotMatch(t.calls(), /compose up/);
	} finally {
		t.done();
	}
});

test("rejects IP addresses and localhost (a certificate needs a real name)", () => {
	for (const bad of [
		"203.0.113.7",
		"localhost",
		"-malo.example.com",
		"a..b.com",
	]) {
		const s = setup();
		try {
			const r = s.run(["--domain", bad, "--yes"]);
			assert.equal(r.code, 2, `${bad}: ${r.out}`);
		} finally {
			s.done();
		}
	}
});

test("a domain that does not resolve asks before going on; 'no' stops without writing", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "tablero.example.com"], "n\n", {
			FAKE_NO_DNS: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /no resuelve|no responde/i);
		assert.equal(existsSync(join(s.work, ".env")), false);
		assert.doesNotMatch(s.calls(), /compose up/);
	} finally {
		s.done();
	}
});

test("a domain that does not resolve continues on 'sí' and with --yes (with a warning)", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "tablero.example.com"], "s\n\n", {
			FAKE_NO_DNS: "1",
		});
		assert.equal(r.code, 0, r.out);
	} finally {
		s.done();
	}
	const t = setup();
	try {
		const r = t.run(["--domain", "tablero.example.com", "--yes"], "", {
			FAKE_NO_DNS: "1",
		});
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /no resuelve|no responde/i);
	} finally {
		t.done();
	}
});

test("without getent, nslookup or host it warns and skips the DNS check", () => {
	const s = setup({ getent: false });
	try {
		const r = s.run(["--domain", "tablero.example.com", "--yes"]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /no pude comprobar el DNS/i);
	} finally {
		s.done();
	}
});

test("a failing health check exits 1 with the three likely causes and the caddy logs command", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "tablero.example.com", "--yes"], "", {
			FAKE_HEALTH_FAILS: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /DNS/);
		assert.match(r.out, /80 y 443/);
		assert.match(r.out, /Cloudflare/);
		assert.match(r.out, /docker compose logs caddy --tail 50/);
		assert.doesNotMatch(r.out, /Para configurar Pulso abre/);
	} finally {
		s.done();
	}
});

test("an existing .env is left intact unless the person confirms; confirming keeps a backup", () => {
	const s = setup();
	try {
		writeFileSync(
			join(s.work, ".env"),
			"PULSO_DOMAIN=viejo.example.com\nMIO=1\n",
		);
		const r = s.run(["--domain", "tablero.example.com"], "n\n");
		assert.equal(r.code, 1, r.out);
		assert.equal(envOf(s), "PULSO_DOMAIN=viejo.example.com\nMIO=1\n");
		assert.doesNotMatch(s.calls(), /compose up/);

		const ok = s.run(["--domain", "tablero.example.com"], "s\n\n");
		assert.equal(ok.code, 0, ok.out);
		assert.match(envOf(s), /^PULSO_DOMAIN=tablero\.example\.com$/m);
		const backups = readdirSync(s.work).filter((f) =>
			f.startsWith(".env.bak-"),
		);
		assert.equal(backups.length, 1);
		assert.equal(
			readFileSync(join(s.work, backups[0]), "utf8"),
			"PULSO_DOMAIN=viejo.example.com\nMIO=1\n",
		);
		assert.equal(statSync(join(s.work, backups[0])).mode & 0o777, 0o600);
	} finally {
		s.done();
	}
});

test("without Docker and answering no: exits 1 and prints the install command, running nothing", () => {
	const s = setup({ docker: false });
	try {
		const r = s.run(["--domain", "tablero.example.com"], "n\n");
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /curl -fsSL https:\/\/get\.docker\.com \| sh/);
		assert.doesNotMatch(s.calls(), /get\.docker\.com/);
		assert.equal(existsSync(join(s.work, ".env")), false);
	} finally {
		s.done();
	}
});

test("without Docker, --yes alone never installs it", () => {
	const s = setup({ docker: false });
	try {
		const r = s.run(["--domain", "tablero.example.com", "--yes"]);
		assert.equal(r.code, 1, r.out);
		assert.doesNotMatch(s.calls(), /get\.docker\.com/);
	} finally {
		s.done();
	}
});

test("without Docker and answering yes: downloads the official installer and runs it", () => {
	const s = setup({ docker: false });
	try {
		const r = s.run(["--domain", "tablero.example.com"], "s\n");
		assert.match(s.calls(), /curl .*get\.docker\.com/);
		assert.match(s.calls(), /docker installer ran/);
		assert.equal(r.code, 1, r.out); // the fake installer installs nothing
	} finally {
		s.done();
	}
});

test("a stopped Docker daemon exits 1 with a hint", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "tablero.example.com", "--yes"], "", {
			FAKE_DAEMON_DOWN: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /Docker no responde/);
	} finally {
		s.done();
	}
});

test("a failing 'compose up' exits 1 and mentions PULSO_IMAGE", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "tablero.example.com", "--yes"], "", {
			FAKE_UP_FAILS: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /PULSO_IMAGE/);
	} finally {
		s.done();
	}
});

test("unknown options and --yes without --domain exit 2", () => {
	const s = setup();
	try {
		assert.equal(s.run(["--nope"]).code, 2);
		assert.equal(s.run(["--yes"]).code, 2);
		assert.equal(s.run(["--domain"]).code, 2);
		assert.equal(
			s.run([
				"--domain",
				"tablero.example.com",
				"--email",
				"sin arroba",
				"--yes",
			]).code,
			2,
		);
	} finally {
		s.done();
	}
});

test("end of input while asking exits 2 instead of looping", () => {
	const s = setup();
	try {
		assert.equal(s.run([], "").code, 2);
	} finally {
		s.done();
	}
});
