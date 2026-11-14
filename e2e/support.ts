import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import en from "../apps/web/src/i18n/en";
import es from "../apps/web/src/i18n/es";

type Key = keyof typeof es;
const dictionaries = { es, en };

export const PASSWORD = "correct horse battery";
export const ADMIN = { name: "Ada Admin", email: "ada@example.com" };
export const GUEST = { name: "Gus Guest", email: "gus@example.com" };

/** Text the page shows for `key`, in the language this project runs in. */
export function dictionary(locale: "es" | "en") {
	return (key: Key, vars: Record<string, string | number> = {}) =>
		dictionaries[locale][key].replace(/\{(\w+)\}/g, (_, name) =>
			String(vars[name] ?? ""),
		);
}

export async function expectNoSeriousViolations(page: Page) {
	const { violations } = await new AxeBuilder({ page }).analyze();
	const serious = violations.filter(
		(v) => v.impact === "serious" || v.impact === "critical",
	);
	expect(
		serious.map(
			(v) =>
				`${v.id}: ${v.nodes.map((n) => `${n.html} :: ${n.failureSummary}`).join(" | ")}`,
		),
	).toEqual([]);
}
