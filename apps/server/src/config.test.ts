import { describe, expect, it } from "vitest";
import {
	ConfigError,
	heapCapWarning,
	loadCliConfig,
	loadConfig,
	parseS3Config,
} from "./config";

const base = { PULSO_PUBLIC_URL: "https://tablero.miempresa.com" };

describe("loadConfig", () => {
	it("requires PULSO_PUBLIC_URL and names it in a one-line message", () => {
		const err = (() => {
			try {
				loadConfig({});
			} catch (e) {
				return e;
			}
		})();
		expect(err).toBeInstanceOf(ConfigError);
		const message = (err as ConfigError).message;
		expect(message).toContain("PULSO_PUBLIC_URL");
		expect(message).not.toContain("\n");
		expect(message.startsWith("PULSO_PUBLIC_URL is not set. Example:")).toBe(
			true,
		);
	});

	it("suggests https:// when the scheme is missing", () => {
		expect(() =>
			loadConfig({ PULSO_PUBLIC_URL: "tablero.miempresa.com" }),
		).toThrow("https://tablero.miempresa.com");
	});

	it("strips the trailing slash", () => {
		expect(loadConfig({ PULSO_PUBLIC_URL: "https://x.com/" }).publicUrl).toBe(
			"https://x.com",
		);
	});

	it("allows http only for localhost and 127.0.0.1", () => {
		expect(() => loadConfig({ PULSO_PUBLIC_URL: "http://x.com" })).toThrow(
			ConfigError,
		);
		expect(
			loadConfig({ PULSO_PUBLIC_URL: "http://localhost:3000" }).publicUrl,
		).toBe("http://localhost:3000");
		expect(
			loadConfig({ PULSO_PUBLIC_URL: "http://127.0.0.1:3000" }).publicUrl,
		).toBe("http://127.0.0.1:3000");
	});

	it("rejects a URL with a path, query or hash", () => {
		for (const url of [
			"https://x.com/pulso",
			"https://x.com/?a=1",
			"https://x.com/#top",
		]) {
			expect(() => loadConfig({ PULSO_PUBLIC_URL: url })).toThrow(ConfigError);
		}
	});

	it("applies defaults", () => {
		const config = loadConfig(base);
		expect(config.port).toBe(3000);
		expect(config.dataDir.endsWith("data")).toBe(true);
		expect(config.smtp).toBeNull();
		expect(config.google).toBeNull();
		expect(config.github).toBeNull();
		expect(config.webDir).toBeNull();
	});

	it("validates PORT", () => {
		expect(loadConfig({ ...base, PORT: "8080" }).port).toBe(8080);
		for (const port of ["0", "70000", "abc", "30.5"]) {
			expect(() => loadConfig({ ...base, PORT: port })).toThrow(/PORT/);
		}
	});

	it("reads data and web dirs", () => {
		const config = loadConfig({
			...base,
			PULSO_DATA_DIR: "/srv/pulso",
			PULSO_WEB_DIR: "/srv/web",
		});
		expect(config.dataDir).toBe("/srv/pulso");
		expect(config.webDir).toBe("/srv/web");
	});

	it("requires PULSO_MAIL_FROM when PULSO_SMTP_URL is set", () => {
		expect(() =>
			loadConfig({ ...base, PULSO_SMTP_URL: "smtp://u:p@mail.x.com:587" }),
		).toThrow(/PULSO_MAIL_FROM/);
		expect(
			loadConfig({
				...base,
				PULSO_SMTP_URL: "smtp://u:p@mail.x.com:587",
				PULSO_MAIL_FROM: "Pulso <no-reply@x.com>",
			}).smtp,
		).toEqual({
			url: "smtp://u:p@mail.x.com:587",
			from: "Pulso <no-reply@x.com>",
		});
	});

	it("refuses a PULSO_SMTP_URL that is not smtp:// or smtps:// with a server, without repeating it", () => {
		for (const url of [
			"mail.x.com:587",
			"https://u:s3cr3t@mail.x.com",
			"smtp://",
			"smtps://u:s3cr3t@",
		]) {
			let message = "";
			try {
				loadConfig({
					...base,
					PULSO_SMTP_URL: url,
					PULSO_MAIL_FROM: "no-reply@x.com",
				});
			} catch (e) {
				message = (e as Error).message;
			}
			expect(message, url).toMatch(/PULSO_SMTP_URL/);
			expect(message).not.toContain("s3cr3t");
		}
	});

	it("enables OAuth providers only when both id and secret are set", () => {
		expect(
			loadConfig({ ...base, PULSO_GOOGLE_CLIENT_ID: "id" }).google,
		).toBeNull();
		expect(
			loadConfig({
				...base,
				PULSO_GITHUB_CLIENT_ID: "id",
				PULSO_GITHUB_CLIENT_SECRET: "secret",
			}).github,
		).toEqual({ clientId: "id", clientSecret: "secret" });
	});

	it("treats an empty PORT as unset", () => {
		expect(loadConfig({ ...base, PORT: "" }).port).toBe(3000);
	});

	it("only suggests https:// when the scheme is missing", () => {
		for (const url of ["ftp://x.com", "ws://x.com"]) {
			const err = (() => {
				try {
					loadConfig({ PULSO_PUBLIC_URL: url });
				} catch (e) {
					return e as Error;
				}
			})();
			expect(err?.message).toContain("must start with https://");
			expect(err?.message).not.toContain("Try");
		}
	});

	it("rejects a URL with user info", () => {
		expect(() => loadConfig({ PULSO_PUBLIC_URL: "https://u:p@x.com" })).toThrow(
			/user name|credentials/,
		);
	});

	it("PULSO_TRUST_PROXY is three-state: unset is auto, 1 always, 0 never", () => {
		expect(loadConfig(base).trustProxy).toBe("auto");
		expect(loadConfig({ ...base, PULSO_TRUST_PROXY: "" }).trustProxy).toBe(
			"auto",
		);
		expect(loadConfig({ ...base, PULSO_TRUST_PROXY: "1" }).trustProxy).toBe(
			true,
		);
		expect(loadConfig({ ...base, PULSO_TRUST_PROXY: "0" }).trustProxy).toBe(
			false,
		);
	});

	it("PULSO_EXTENSION_DISABLED: 1 starts without the module; unset, empty or 0 loads it; anything else refuses to start (C20)", () => {
		expect(loadConfig(base).extensionDisabled).toBe(false);
		for (const off of ["", "0", " 0 "])
			expect(
				loadConfig({ ...base, PULSO_EXTENSION_DISABLED: off })
					.extensionDisabled,
			).toBe(false);
		expect(
			loadConfig({ ...base, PULSO_EXTENSION_DISABLED: "1" }).extensionDisabled,
		).toBe(true);
		for (const bad of ["true", "yes", "2"])
			expect(() =>
				loadConfig({ ...base, PULSO_EXTENSION_DISABLED: bad }),
			).toThrow(/PULSO_EXTENSION_DISABLED.*1.*0/);
	});

	it("PULSO_IN_DOCKER (set by the image) is on only with 1", () => {
		expect(loadConfig(base).inDocker).toBe(false);
		expect(loadConfig({ ...base, PULSO_IN_DOCKER: "1" }).inDocker).toBe(true);
		expect(loadConfig({ ...base, PULSO_IN_DOCKER: "0" }).inDocker).toBe(false);
	});

	it("PULSO_ADOPT_DATABASE is the adoption code, as written (unset or empty: none)", () => {
		expect(loadConfig(base).adoptDatabase).toBeNull();
		expect(
			loadConfig({ ...base, PULSO_ADOPT_DATABASE: "  " }).adoptDatabase,
		).toBeNull();
		expect(
			loadConfig({ ...base, PULSO_ADOPT_DATABASE: " 0b5e-id " }).adoptDatabase,
		).toBe("0b5e-id");
	});

	it("PULSO_MIN_FREE_MB sets the free-space floor for uploads (512 MB by default)", () => {
		const MB = 1024 * 1024;
		expect(loadConfig(base).minFreeBytes).toBe(512 * MB);
		expect(loadConfig({ ...base, PULSO_MIN_FREE_MB: "" }).minFreeBytes).toBe(
			512 * MB,
		);
		expect(
			loadConfig({ ...base, PULSO_MIN_FREE_MB: " 64 " }).minFreeBytes,
		).toBe(64 * MB);
		expect(loadConfig({ ...base, PULSO_MIN_FREE_MB: "0" }).minFreeBytes).toBe(
			0,
		);
		for (const bad of ["-1", "1.5", "mucho", "1e3"]) {
			let message = "";
			try {
				loadConfig({ ...base, PULSO_MIN_FREE_MB: bad });
			} catch (e) {
				if (e instanceof ConfigError) message = e.message;
			}
			expect(message, bad).toMatch(
				/^PULSO_MIN_FREE_MB .*PULSO_MIN_FREE_MB=\d+/,
			);
			expect(message).not.toContain("\n");
		}
	});

	it("PULSO_MAIL_DELAY_MS and PULSO_MAIL_EVERY_MS (test-only) default to 2 min and 30 s", () => {
		expect(loadConfig(base).mailDelayMs).toBe(120_000);
		expect(loadConfig(base).mailEveryMs).toBe(30_000);
		const short = loadConfig({
			...base,
			PULSO_MAIL_DELAY_MS: " 0 ",
			PULSO_MAIL_EVERY_MS: "1000",
		});
		expect(short.mailDelayMs).toBe(0);
		expect(short.mailEveryMs).toBe(1000);
		expect(
			loadConfig({ ...base, PULSO_MAIL_DELAY_MS: "", PULSO_MAIL_EVERY_MS: "" }),
		).toMatchObject({ mailDelayMs: 120_000, mailEveryMs: 30_000 });
	});

	it("rejects a PULSO_MAIL_DELAY_MS or PULSO_MAIL_EVERY_MS that is not a whole number of milliseconds", () => {
		const cases: [string, string][] = [
			["PULSO_MAIL_DELAY_MS", "-1"],
			["PULSO_MAIL_DELAY_MS", "1.5"],
			["PULSO_MAIL_DELAY_MS", "dos"],
			["PULSO_MAIL_EVERY_MS", "0"],
			["PULSO_MAIL_EVERY_MS", "999"],
			["PULSO_MAIL_EVERY_MS", "1e4"],
		];
		for (const [name, bad] of cases) {
			let message = "";
			try {
				loadConfig({ ...base, [name]: bad });
			} catch (e) {
				if (e instanceof ConfigError) message = e.message;
			}
			expect(message, `${name}=${bad}`).toMatch(
				new RegExp(`^${name} .*${name}=\\d+`),
			);
			expect(message).not.toContain("\n");
		}
	});

	it("rejects any other PULSO_TRUST_PROXY value with one line saying what is valid", () => {
		for (const bad of ["true", "yes", "2"])
			expect(() => loadConfig({ ...base, PULSO_TRUST_PROXY: bad })).toThrow(
				/PULSO_TRUST_PROXY.*1.*0/,
			);
	});
});

describe("S3 storage configuration", () => {
	const s3 = {
		PULSO_S3_ENDPOINT: "https://s3.eu-west-1.amazonaws.com",
		PULSO_S3_BUCKET: "pulso-files",
		PULSO_S3_ACCESS_KEY_ID: "AKID",
		PULSO_S3_SECRET_ACCESS_KEY: "shh-secret",
	};

	it("is null when no PULSO_S3_* variable is defined", () => {
		expect(loadConfig(base).s3).toBeNull();
		expect(parseS3Config({})).toBeNull();
		expect(parseS3Config({ PULSO_S3_BUCKET: "  " })).toBeNull();
	});

	it("reads the variables with their defaults", () => {
		expect(loadConfig({ ...base, ...s3 }).s3).toEqual({
			endpoint: "https://s3.eu-west-1.amazonaws.com",
			bucket: "pulso-files",
			region: "auto",
			accessKeyId: "AKID",
			secretAccessKey: "shh-secret",
			prefix: "pulso/",
			pathStyle: false,
		});
	});

	it("uses path style by default for every endpoint that is not amazonaws.com", () => {
		for (const endpoint of [
			"http://localhost:9000",
			"https://abc.r2.cloudflarestorage.com",
			"https://s3.us-west-004.backblazeb2.com",
			"https://nyc3.digitaloceanspaces.com",
			"https://s3.wasabisys.com",
			"https://notamazonaws.com",
		])
			expect(
				parseS3Config({ ...s3, PULSO_S3_ENDPOINT: endpoint })?.pathStyle,
			).toBe(true);
		expect(
			parseS3Config({ ...s3, PULSO_S3_ENDPOINT: "https://amazonaws.com" })
				?.pathStyle,
		).toBe(false);
	});

	it("honours PULSO_S3_PATH_STYLE, region and prefix, normalising the prefix", () => {
		const cfg = parseS3Config({
			...s3,
			PULSO_S3_PATH_STYLE: "1",
			PULSO_S3_REGION: "eu-west-1",
			PULSO_S3_PREFIX: "/equipo/archivos",
			PULSO_S3_ENDPOINT: "https://s3.eu-west-1.amazonaws.com/",
		});
		expect(cfg).toMatchObject({
			pathStyle: true,
			region: "eu-west-1",
			prefix: "equipo/archivos/",
			endpoint: "https://s3.eu-west-1.amazonaws.com",
		});
		expect(parseS3Config({ ...s3, PULSO_S3_PATH_STYLE: "0" })?.pathStyle).toBe(
			false,
		);
		expect(
			parseS3Config({
				...s3,
				PULSO_S3_ENDPOINT: "http://localhost:9000",
				PULSO_S3_PATH_STYLE: "0",
			})?.pathStyle,
		).toBe(false);
		expect(() => parseS3Config({ ...s3, PULSO_S3_PATH_STYLE: "yes" })).toThrow(
			"PULSO_S3_PATH_STYLE",
		);
	});

	it.each([
		"PULSO_S3_ENDPOINT",
		"PULSO_S3_BUCKET",
		"PULSO_S3_ACCESS_KEY_ID",
		"PULSO_S3_SECRET_ACCESS_KEY",
	])("names %s when it is missing and another one is defined", (name) => {
		const env: Record<string, string> = { ...s3 };
		delete env[name];
		const err = (() => {
			try {
				parseS3Config(env);
			} catch (e) {
				return e;
			}
		})();
		expect(err).toBeInstanceOf(ConfigError);
		expect((err as ConfigError).message).toContain(name);
		expect((err as ConfigError).message).not.toContain("\n");
		expect((err as ConfigError).message).not.toContain("shh-secret");
	});

	it.each(["../x", "a/./b", "a/../b", "a//b", "./", ".."])(
		"rejects the prefix %j naming PULSO_S3_PREFIX",
		(prefix) => {
			expect(() => parseS3Config({ ...s3, PULSO_S3_PREFIX: prefix })).toThrow(
				"PULSO_S3_PREFIX",
			);
		},
	);

	it("rejects a bad endpoint without echoing the secret", () => {
		for (const endpoint of [
			"s3.example.com",
			"ftp://x.com",
			"https://u:p@x.com",
			"https://x.com/path?q=1",
		])
			expect(() =>
				parseS3Config({ ...s3, PULSO_S3_ENDPOINT: endpoint }),
			).toThrow("PULSO_S3_ENDPOINT");
	});
});

describe("PULSO_TIMEZONE", () => {
	it("defaults to UTC", () => {
		expect(loadConfig(base).timeZone).toBe("UTC");
		expect(loadConfig({ ...base, PULSO_TIMEZONE: "  " }).timeZone).toBe("UTC");
	});

	it("accepts an IANA zone", () => {
		expect(
			loadConfig({ ...base, PULSO_TIMEZONE: "America/Guayaquil" }).timeZone,
		).toBe("America/Guayaquil");
	});

	it("rejects an unknown zone with a one-line message in Spanish that names the variable", () => {
		const err = (() => {
			try {
				loadConfig({ ...base, PULSO_TIMEZONE: "Mars/Olympus" });
			} catch (e) {
				return e;
			}
		})();
		expect(err).toBeInstanceOf(ConfigError);
		const message = (err as ConfigError).message;
		expect(message).toContain("PULSO_TIMEZONE");
		expect(message).toContain("Mars/Olympus");
		expect(message).toContain("America/Guayaquil");
		expect(message).not.toContain("\n");
	});
});

describe("database (PULSO_DATABASE_URL, PULSO_DATABASE_POOL)", () => {
	const thrown = (env: NodeJS.ProcessEnv): ConfigError => {
		try {
			loadConfig({ ...base, ...env });
		} catch (e) {
			return e as ConfigError;
		}
		throw new Error("loadConfig did not throw");
	};

	it("is SQLite in <PULSO_DATA_DIR>/pulso.db without a URL (or with an empty one)", () => {
		for (const env of [
			{},
			{ PULSO_DATABASE_URL: "" },
			{ PULSO_DATABASE_URL: "  " },
		])
			expect(
				loadConfig({ ...base, PULSO_DATA_DIR: "/srv/pulso", ...env }).database,
			).toEqual({ dialect: "sqlite", path: "/srv/pulso/pulso.db" });
	});

	it("is PostgreSQL with postgres:// or postgresql://, pool 10 by default", () => {
		for (const url of [
			"postgres://pulso:s3cr3t@db.internal:5432/pulso",
			"postgresql://pulso:s3cr3t@db.internal/pulso?sslmode=require",
		])
			expect(loadConfig({ ...base, PULSO_DATABASE_URL: url }).database).toEqual(
				{ dialect: "postgres", url, pool: 10 },
			);
	});

	it("reads PULSO_DATABASE_POOL between 2 and 50", () => {
		const url = "postgres://pulso@db/pulso";
		for (const pool of ["2", "25", "50"])
			expect(
				loadConfig({
					...base,
					PULSO_DATABASE_URL: url,
					PULSO_DATABASE_POOL: pool,
				}).database,
			).toEqual({ dialect: "postgres", url, pool: Number(pool) });
		for (const pool of ["1", "51", "0", "abc", "10.5", "-3"]) {
			const err = thrown({
				PULSO_DATABASE_URL: url,
				PULSO_DATABASE_POOL: pool,
			});
			expect(err).toBeInstanceOf(ConfigError);
			expect(err.message).toContain("PULSO_DATABASE_POOL");
			expect(err.message).toContain("PULSO_DATABASE_POOL=10");
			expect(err.message).not.toContain("\n");
		}
	});

	it("refuses another scheme or a malformed URL in one line, without repeating it (nor its password)", () => {
		for (const url of [
			"mysql://pulso:s3cr3t@db/pulso",
			"sqlite:///data/pulso.db",
			"file:/data/pulso.db",
			"db.internal:5432/pulso?password=s3cr3t",
			"postgres://pulso:s3cr3t@/pulso",
			"postgres://pulso:s3cr3t@[db/pulso",
			"postgres:pulso:s3cr3t@db/pulso",
		]) {
			const err = thrown({ PULSO_DATABASE_URL: url });
			expect(err, url).toBeInstanceOf(ConfigError);
			expect(err.message).toContain("PULSO_DATABASE_URL");
			expect(err.message).toContain("postgres://");
			expect(err.message).not.toContain("s3cr3t");
			expect(err.message).not.toContain(url);
			expect(err.message).not.toContain("\n");
		}
	});
});

describe("loadCliConfig (the pulso command)", () => {
	it("knows the database: SQLite by default, PostgreSQL with PULSO_DATABASE_URL, without PULSO_PUBLIC_URL", () => {
		expect(loadCliConfig({ PULSO_DATA_DIR: "/srv/pulso" })).toEqual({
			dataDir: "/srv/pulso",
			s3: null,
			database: { dialect: "sqlite", path: "/srv/pulso/pulso.db" },
		});
		const url = "postgres://pulso:s3cr3t@db.internal:5432/pulso";
		expect(
			loadCliConfig({ PULSO_DATA_DIR: "/srv/pulso", PULSO_DATABASE_URL: url })
				.database,
		).toEqual({ dialect: "postgres", url, pool: 10 });
	});

	it("refuses a bad PULSO_DATABASE_URL in one line, without repeating it", () => {
		const url = "mysql://pulso:s3cr3t@db/pulso";
		let err: unknown;
		try {
			loadCliConfig({ PULSO_DATABASE_URL: url });
		} catch (e) {
			err = e;
		}
		expect(err).toBeInstanceOf(ConfigError);
		expect((err as Error).message).toContain("PULSO_DATABASE_URL");
		expect((err as Error).message).not.toContain("s3cr3t");
	});
});

describe("NODE_OPTIONS without the heap cap", () => {
	it("warns once, pointing to the guide, when NODE_OPTIONS has no --max-old-space-size", () => {
		const line = heapCapWarning({ NODE_OPTIONS: "--enable-source-maps" });
		expect(line).toContain("NODE_OPTIONS");
		expect(line).toContain("--max-old-space-size=512");
		expect(line).toContain("docs/install/configuration.md");
		expect(line).not.toContain("\n");
	});

	it("says nothing without NODE_OPTIONS or when it caps the heap (either spelling)", () => {
		for (const env of [
			{},
			{ NODE_OPTIONS: "" },
			{ NODE_OPTIONS: "--max-old-space-size=512" },
			{ NODE_OPTIONS: "--enable-source-maps --max-old-space-size=768" },
			{ NODE_OPTIONS: "--max_old_space_size=512" },
		])
			expect(heapCapWarning(env)).toBeNull();
	});
});
