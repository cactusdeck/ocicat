import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config";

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
			expect(err?.message).toContain("debe empezar por https://");
			expect(err?.message).not.toContain("Prueba");
		}
	});

	it("rejects a URL with user info", () => {
		expect(() => loadConfig({ PULSO_PUBLIC_URL: "https://u:p@x.com" })).toThrow(
			/usuario|credenciales/,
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

	it("rejects any other PULSO_TRUST_PROXY value with one line saying what is valid", () => {
		for (const bad of ["true", "yes", "2"])
			expect(() => loadConfig({ ...base, PULSO_TRUST_PROXY: bad })).toThrow(
				/PULSO_TRUST_PROXY.*1.*0/,
			);
	});
});
