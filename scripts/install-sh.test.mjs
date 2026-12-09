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
      ocicat) [ -n "$FAKE_SETUP_LINE" ] && echo "Ocicat-1  | To set up Ocicat, open: $FAKE_SETUP_LINE"; exit 0 ;;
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

function setup({
	docker = true,
	getent = true,
	curl = true,
	compose = true,
} = {}) {
	const root = mkdtempSync(join(tmpdir(), "ocicat-install-"));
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
	if (!curl) delete fakes.curl;
	for (const [name, body] of Object.entries(fakes)) {
		writeFileSync(join(bin, name), body);
		chmodSync(join(bin, name), 0o755);
	}
	copyFileSync(join(deployDir, "install.sh"), join(work, "install.sh"));
	copyFileSync(join(deployDir, ".env.example"), join(work, ".env.example"));
	if (compose) {
		copyFileSync(
			join(deployDir, "docker-compose.yml"),
			join(work, "docker-compose.yml"),
		);
		copyFileSync(join(deployDir, "Caddyfile"), join(work, "Caddyfile"));
	}
	const log = join(root, "calls.log");
	writeFileSync(log, "");
	return {
		root,
		work,
		log,
		calls: () => readFileSync(log, "utf8"),
		// `input` is what the person types: it reaches the script through
		// INSTALL_TTY (a file standing in for /dev/tty), never through stdin.
		run(
			args = [],
			input = "",
			env = {},
			{ script = "install.sh", stdin = "" } = {},
		) {
			const answers = join(root, "answers.txt");
			writeFileSync(answers, input);
			const sh = process.env.INSTALL_TEST_SH ?? "sh";
			const argv =
				stdin === "" ? [join(work, script), ...args] : ["-s", "--", ...args];
			const r = spawnSync(sh, argv, {
				input: stdin,
				encoding: "utf8",
				cwd: work,
				env: {
					PATH: bin,
					HOME: root,
					FAKE_LOG: log,
					FAKE_SETUP_LINE: "https://board.example.com/setup?token=abc123",
					INSTALL_WAIT_SECONDS: "9",
					INSTALL_TTY: answers,
					...env,
				},
			});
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
			"board.example.com",
			"--email",
			"me@example.com",
			"--yes",
		]);
		assert.equal(r.code, 0, r.out);
		const env = envOf(s);
		assert.match(env, /^OCICAT_DOMAIN=board\.example\.com$/m);
		assert.match(env, /^ACME_EMAIL=me@example\.com$/m);
		assert.equal(statSync(join(s.work, ".env")).mode & 0o777, 0o600);
		assert.match(s.calls(), /docker compose up -d/);
		assert.match(
			s.calls(),
			/curl .*https:\/\/board\.example\.com\/api\/v1\/health/,
		);
		assert.match(
			r.out,
			/^To set up Ocicat, open: https:\/\/board\.example\.com\/setup\?token=abc123$/m,
		);
		assert.match(r.out, /https:\/\/board\.example\.com\/mcp/);
	} finally {
		s.done();
	}
});

test("asks for the domain and the email when no options are given", () => {
	const s = setup();
	try {
		const r = s.run([], "board.example.com\n\n");
		assert.equal(r.code, 0, r.out);
		assert.match(envOf(s), /^OCICAT_DOMAIN=board\.example\.com$/m);
		assert.match(envOf(s), /^ACME_EMAIL=$/m);
	} finally {
		s.done();
	}
});

test("normalizes https://Board.Example.com/ to board.example.com", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "  https://Board.Example.com/  ", "--yes"]);
		assert.equal(r.code, 0, r.out);
		assert.match(envOf(s), /^OCICAT_DOMAIN=board\.example\.com$/m);
		assert.match(s.calls(), /getent hosts board\.example\.com/);
	} finally {
		s.done();
	}
});

test("an invalid domain asks again; with --domain it exits 2 and writes nothing", () => {
	const s = setup();
	try {
		const again = s.run([], "my company\nboard.example.com\n\n");
		assert.equal(again.code, 0, again.out);
		assert.match(again.out, /is not a valid domain name/i);
		assert.match(envOf(s), /^OCICAT_DOMAIN=board\.example\.com$/m);
	} finally {
		s.done();
	}
	const t = setup();
	try {
		const r = t.run(["--domain", "my company", "--yes"]);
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
		const r = s.run(["--domain", "board.example.com"], "n\n", {
			FAKE_NO_DNS: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /does not resolve|is not answering/i);
		assert.equal(existsSync(join(s.work, ".env")), false);
		assert.doesNotMatch(s.calls(), /compose up/);
	} finally {
		s.done();
	}
});

test("a domain that does not resolve continues on 'y' and with --yes (with a warning)", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "board.example.com"], "y\n\n", {
			FAKE_NO_DNS: "1",
		});
		assert.equal(r.code, 0, r.out);
	} finally {
		s.done();
	}
	const t = setup();
	try {
		const r = t.run(["--domain", "board.example.com", "--yes"], "", {
			FAKE_NO_DNS: "1",
		});
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /does not resolve|is not answering/i);
	} finally {
		t.done();
	}
});

// A person who reads Spanish answers the same [y/N] question.
test("'s', 'si' and 'sí' confirm too; anything else is still no", () => {
	for (const [answer, code] of [
		["s", 0],
		["S", 0],
		["si", 0],
		["SI", 0],
		["sí", 0],
		["Sí", 0],
		["SÍ", 0],
		["sim", 1],
		["no", 1],
		["", 1],
	]) {
		const s = setup();
		try {
			const r = s.run(["--domain", "board.example.com"], `${answer}\n\n`, {
				FAKE_NO_DNS: "1",
			});
			assert.equal(r.code, code, `${answer}: ${r.out}`);
		} finally {
			s.done();
		}
	}
});

test("without getent, nslookup or host it warns and skips the DNS check", () => {
	const s = setup({ getent: false });
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /could not check DNS/i);
	} finally {
		s.done();
	}
});

test("a failing health check exits 1 with the three likely causes and the caddy logs command", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"], "", {
			FAKE_HEALTH_FAILS: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /DNS/);
		assert.match(r.out, /80 and 443/);
		assert.match(r.out, /Cloudflare/);
		assert.match(r.out, /docker compose logs caddy --tail 50/);
		assert.doesNotMatch(r.out, /To set up Ocicat, open/);
	} finally {
		s.done();
	}
});

test("an existing .env is left intact unless the person confirms; confirming keeps a backup", () => {
	const s = setup();
	try {
		writeFileSync(
			join(s.work, ".env"),
			"OCICAT_DOMAIN=old.example.com\nMINE=1\n",
		);
		const r = s.run(["--domain", "board.example.com"], "n\n");
		assert.equal(r.code, 1, r.out);
		assert.equal(envOf(s), "OCICAT_DOMAIN=old.example.com\nMINE=1\n");
		assert.doesNotMatch(s.calls(), /compose up/);

		const ok = s.run(["--domain", "board.example.com"], "y\n\n");
		assert.equal(ok.code, 0, ok.out);
		assert.match(envOf(s), /^OCICAT_DOMAIN=board\.example\.com$/m);
		assert.match(envOf(s), /^MINE=1$/m); // the rest of the file stays
		const backups = readdirSync(s.work).filter((f) =>
			f.startsWith(".env.bak-"),
		);
		assert.equal(backups.length, 1);
		assert.equal(
			readFileSync(join(s.work, backups[0]), "utf8"),
			"OCICAT_DOMAIN=old.example.com\nMINE=1\n",
		);
		assert.equal(statSync(join(s.work, backups[0])).mode & 0o777, 0o600);
	} finally {
		s.done();
	}
});

test("without Docker and answering no: exits 1 and prints the install command, running nothing", () => {
	const s = setup({ docker: false });
	try {
		const r = s.run(["--domain", "board.example.com"], "n\n");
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
		const r = s.run(["--domain", "board.example.com", "--yes"]);
		assert.equal(r.code, 1, r.out);
		assert.doesNotMatch(s.calls(), /get\.docker\.com/);
	} finally {
		s.done();
	}
});

test("without Docker and answering yes: downloads the official installer and runs it", () => {
	const s = setup({ docker: false });
	try {
		const r = s.run(["--domain", "board.example.com"], "y\n");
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
		const r = s.run(["--domain", "board.example.com", "--yes"], "", {
			FAKE_DAEMON_DOWN: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /Docker is not answering/);
	} finally {
		s.done();
	}
});

test("a failing 'compose up' exits 1 and mentions OCICAT_IMAGE", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"], "", {
			FAKE_UP_FAILS: "1",
		});
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /OCICAT_IMAGE/);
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
			s.run(["--domain", "board.example.com", "--email", "no at sign", "--yes"])
				.code,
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

test("reinstalling edits only OCICAT_DOMAIN and ACME_EMAIL and keeps every other key", () => {
	const s = setup();
	try {
		const old =
			"OCICAT_DOMAIN=old.example.com\nACME_EMAIL=before@example.com\nOCICAT_S3_BUCKET=mine\nOCICAT_IMAGE=ocicat:local\n# note\n";
		writeFileSync(join(s.work, ".env"), old);
		const r = s.run(["--domain", "new.example.com", "--yes"]);
		assert.equal(r.code, 0, r.out);
		assert.equal(
			envOf(s),
			"OCICAT_DOMAIN=new.example.com\nACME_EMAIL=before@example.com\nOCICAT_S3_BUCKET=mine\nOCICAT_IMAGE=ocicat:local\n# note\n",
		);
		assert.equal(statSync(join(s.work, ".env")).mode & 0o777, 0o600);
		const r2 = s.run([
			"--domain",
			"new.example.com",
			"--email",
			"another@example.com",
			"--yes",
		]);
		assert.equal(r2.code, 0, r2.out);
		assert.match(envOf(s), /^ACME_EMAIL=another@example\.com$/m);
		assert.match(envOf(s), /^OCICAT_S3_BUCKET=mine$/m);
	} finally {
		s.done();
	}
});

test("OCICAT_IMAGE in the environment is saved to .env (an image built by hand)", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"], "", {
			OCICAT_IMAGE: "ocicat:local",
		});
		assert.equal(r.code, 0, r.out);
		assert.match(envOf(s), /^OCICAT_IMAGE=ocicat:local$/m);
	} finally {
		s.done();
	}
});

test("an existing .env without a final newline gets the new key on a line of its own", () => {
	const s = setup();
	try {
		writeFileSync(
			join(s.work, ".env"),
			"OCICAT_DOMAIN=old.example.com\nOCICAT_S3_BUCKET=x",
		);
		const r = s.run(
			["--domain", "new.example.com", "--email", "me@example.com", "--yes"],
			"",
			{ OCICAT_IMAGE: "ocicat:local" },
		);
		assert.equal(r.code, 0, r.out);
		assert.equal(
			envOf(s),
			"OCICAT_DOMAIN=new.example.com\nOCICAT_S3_BUCKET=x\nACME_EMAIL=me@example.com\nOCICAT_IMAGE=ocicat:local\n",
		);
	} finally {
		s.done();
	}
});

test("a OCICAT_IMAGE that is not an image name exits 2 and writes nothing", () => {
	for (const bad of ["ocicat|x", "a&b", "ocicat\\local", "two words"]) {
		const s = setup();
		try {
			const r = s.run(["--domain", "board.example.com", "--yes"], "", {
				OCICAT_IMAGE: bad,
			});
			assert.equal(r.code, 2, `${bad}: ${r.out}`);
			assert.match(r.out, /OCICAT_IMAGE/);
			assert.equal(existsSync(join(s.work, ".env")), false, bad);
			assert.doesNotMatch(s.calls(), /compose up/, bad);
		} finally {
			s.done();
		}
	}
	const s = setup();
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"], "", {
			OCICAT_IMAGE: "registry.example.com:5000/team/ocicat:1.0@sha256:abc123",
		});
		assert.equal(r.code, 0, r.out);
	} finally {
		s.done();
	}
});

test("a truncated copy of the script runs nothing", () => {
	const s = setup();
	try {
		const lines = readFileSync(join(deployDir, "install.sh"), "utf8").split(
			"\n",
		);
		const cuts = {
			"before the last call": lines.slice(0, lines.lastIndexOf('main "$@"')),
			"half way": lines.slice(0, Math.floor(lines.length / 2)),
			"in the first function": lines.slice(0, 40),
		};
		for (const [label, part] of Object.entries(cuts)) {
			writeFileSync(join(s.work, "partial.sh"), `${part.join("\n")}\n`);
			const r = s.run(
				["--domain", "board.example.com", "--yes"],
				"",
				{},
				{ script: "partial.sh" },
			);
			assert.equal(s.calls(), "", `${label}: ${r.out}`);
			assert.equal(existsSync(join(s.work, ".env")), false, label);
		}
		// Truncated while piped, mid-line: the same.
		const text = readFileSync(join(deployDir, "install.sh"), "utf8");
		const r = s.run(
			["--domain", "board.example.com", "--yes"],
			"",
			{},
			{ stdin: text.slice(0, Math.floor(text.length * 0.8)) },
		);
		assert.equal(s.calls(), "", r.out);
		assert.equal(existsSync(join(s.work, ".env")), false);
	} finally {
		s.done();
	}
});

test("piped from curl with --yes it works (stdin is the script, not the answers)", () => {
	const s = setup();
	try {
		const text = readFileSync(join(deployDir, "install.sh"), "utf8");
		const r = s.run(
			["--domain", "board.example.com", "--yes"],
			"",
			{},
			{ stdin: text },
		);
		assert.equal(r.code, 0, r.out);
		assert.match(envOf(s), /^OCICAT_DOMAIN=board\.example\.com$/m);
	} finally {
		s.done();
	}
});

test("piped with no terminal and no --yes it refuses (exit 2) and writes nothing", () => {
	const s = setup();
	try {
		const text = readFileSync(join(deployDir, "install.sh"), "utf8");
		const r = s.run(
			[],
			"",
			{ INSTALL_TTY: join(s.root, "no-such-tty") },
			{ stdin: text },
		);
		assert.equal(r.code, 2, r.out);
		assert.match(r.out, /There is no terminal to ask questions/);
		assert.equal(existsSync(join(s.work, ".env")), false);
		assert.equal(s.calls().includes("compose up"), false);
	} finally {
		s.done();
	}
});

test("without docker-compose.yml and Caddyfile beside it, it stops before writing .env", () => {
	const s = setup({ compose: false });
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"]);
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /deploy\/ folder/);
		assert.equal(existsSync(join(s.work, ".env")), false);
		assert.equal(s.calls(), "");
	} finally {
		s.done();
	}
});

test("without curl it says so at once instead of waiting 120 s", () => {
	const s = setup({ curl: false });
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"]);
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /curl is missing/);
		assert.equal(existsSync(join(s.work, ".env")), false);
	} finally {
		s.done();
	}
});

test("INSTALL_WAIT_SECONDS must be a number", () => {
	const s = setup();
	try {
		const r = s.run(["--domain", "board.example.com", "--yes"], "", {
			INSTALL_WAIT_SECONDS: "lots",
		});
		assert.equal(r.code, 2, r.out);
		assert.equal(s.calls(), "");
	} finally {
		s.done();
	}
});

const shellcheck = spawnSync("shellcheck", ["--version"], { encoding: "utf8" });
const hasShellcheck = shellcheck.error === undefined && shellcheck.status === 0;
if (!hasShellcheck)
	console.log(
		"# NOTE: shellcheck is not on the PATH; the shellcheck test is skipped",
	);
test("install.sh passes shellcheck with no findings", {
	skip: hasShellcheck ? false : "shellcheck is not installed",
}, () => {
	const r = spawnSync(
		"shellcheck",
		["-s", "sh", join(deployDir, "install.sh")],
		{
			encoding: "utf8",
		},
	);
	assert.equal(r.status, 0, r.stdout + r.stderr);
});
