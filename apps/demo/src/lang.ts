// The demo's language: the visitor's own choice (the bar's selector), else the
// browser's. It picks the seed and the interface's first language.
import { PRODUCT } from "../../../scripts/product.mjs";

export type Lang = "es" | "en";

const KEY = `${PRODUCT.slug}-demo-lang`;

const isLang = (value: unknown): value is Lang =>
	value === "es" || value === "en";

export function demoLanguage(): Lang {
	try {
		const chosen = localStorage.getItem(KEY);
		if (isLang(chosen)) return chosen;
	} catch {
		// Storage can be blocked: the browser's language then.
	}
	return navigator.languages.some((l) => l.toLowerCase().startsWith("es")) &&
		!navigator.languages[0]?.toLowerCase().startsWith("en")
		? "es"
		: "en";
}

export function rememberLanguage(language: Lang): void {
	try {
		localStorage.setItem(KEY, language);
	} catch {
		// The choice then lasts as long as the person's profile does.
	}
}
