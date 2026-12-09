import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_NAME_TEXTS } from "../testing/appNameTexts";
import en from "./en";
import es from "./es";
import {
	activateLocale,
	type Locale,
	type MessageKey,
	setAppName,
	t,
	useT,
} from "./index";

// `{app}` is the app's name: "Ocicat" unless an extension's brand says otherwise.

const dictionaries = { es, en };
const LOCALES: Locale[] = ["es", "en"];
const keysOf = (locale: Locale) =>
	Object.keys(APP_NAME_TEXTS[locale]) as MessageKey[];
/** What stays by name: the line of the server's console, quoted as it prints it. */
const CONSOLE_LINE = "To set up Ocicat, open:";
/** Left out of the list on purpose: `auth.poweredBy` goes by `showPoweredBy` (see `BrandParts`); `admin.version` is the version of Ocicat itself, whatever the extension's brand. */
const PRODUCT = ["admin.version", "auth.poweredBy"];

function Title() {
	return <h1>{useT()("auth.setup.title")}</h1>;
}

function Counted({ onRender }: { onRender(): void }) {
	onRender();
	return <p>{useT()("common.retry")}</p>;
}

afterEach(() => {
	setAppName("Ocicat");
});

describe.each(LOCALES)("{app} in %s", (locale) => {
	it("without an extension every text is word for word Community's", async () => {
		await activateLocale(locale);
		for (const key of keysOf(locale))
			expect(t(key), key).toBe(APP_NAME_TEXTS[locale][key]);
	});

	it('named "Acme", none of them says Ocicat', async () => {
		await activateLocale(locale);
		setAppName("Acme");
		for (const key of keysOf(locale)) {
			const text = t(key).replace(CONSOLE_LINE, "");
			expect(text, key).not.toMatch(/Ocicat/);
			expect(text, key).toContain("Acme");
			expect(text, key).not.toContain("{app}");
		}
	});

	it("only the lines that name the product still spell it", () => {
		const spelled = Object.entries(dictionaries[locale])
			.filter(([, text]) => text.replace(CONSOLE_LINE, "").includes("Ocicat"))
			.map(([key]) => key);
		expect(spelled.sort()).toEqual([...PRODUCT].sort());
	});

	it("the list is every text with {app}", () => {
		const named = Object.entries(dictionaries[locale])
			.filter(([, text]) => text.includes("{app}"))
			.map(([key]) => key);
		expect(named.sort()).toEqual([...keysOf(locale)].sort());
	});
});

describe("t", () => {
	it("fills {app} next to a caller's own variables", async () => {
		await activateLocale("es");
		setAppName("Acme");
		const text = t("github.disconnectHelp", { label: "org/repo" });
		expect(text).toContain("Acme dejará de recibir los eventos de org/repo");
	});

	it("does not read placeholders or patterns inside the name or a value", async () => {
		await activateLocale("es");
		setAppName("{label} $& $1");
		const text = t("github.disconnectHelp", { label: "{app}" });
		expect(text.startsWith("{label} $& $1 dejará")).toBe(true);
		expect(text).toContain("los eventos de {app}.");
	});

	it("the same language and name again re-render nothing", async () => {
		await activateLocale("es");
		let renders = 0;
		render(<Counted onRender={() => renders++} />);
		const once = renders;
		await act(async () => {
			await activateLocale("es");
			setAppName("Ocicat");
		});
		expect(renders).toBe(once);
	});

	it("a screen already shown follows the name", async () => {
		await activateLocale("es");
		render(<Title />);
		expect(screen.getByRole("heading")).toHaveTextContent(
			"Te damos la bienvenida a Ocicat",
		);
		act(() => setAppName("Acme"));
		expect(screen.getByRole("heading")).toHaveTextContent(
			"Te damos la bienvenida a Acme",
		);
	});
});
