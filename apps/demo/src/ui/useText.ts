// The demo's words in the language the app shows.
import type { Text } from "@cactusdeck/pulso-shared";
import { useLocale } from "@cactusdeck/pulso-web/src/i18n";

export function useText() {
	const { locale } = useLocale();
	return (text: Text, vars: Record<string, string | number> = {}) =>
		text[locale].replace(/\{(\w+)\}/g, (whole, name: string) =>
			name in vars ? String(vars[name]) : whole,
		);
}
