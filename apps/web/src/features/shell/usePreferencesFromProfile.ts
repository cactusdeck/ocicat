import type { UserDTO } from "@cactusdeck/pulso-shared";
import { useEffect } from "react";
import { useDensity } from "../../app/density";
import { useTheme } from "../../app/theme";
import { activateLocale, t } from "../../i18n";
import { useToast } from "../../ui";

/** The profile is the source of truth once signed in: its language, theme and density apply on arrival. */
export function usePreferencesFromProfile(user: UserDTO | undefined) {
	const { setPref } = useTheme();
	const { setDensity } = useDensity();
	const toast = useToast();
	const locale = user?.locale;
	const theme = user?.theme;
	const density = user?.density;
	useEffect(() => {
		if (!locale) return;
		activateLocale(locale).catch(() => {
			toast.show({ title: t("errors.generic"), tone: "error" });
		});
	}, [locale, toast]);
	useEffect(() => {
		if (theme) setPref(theme);
	}, [theme, setPref]);
	useEffect(() => {
		if (density) setDensity(density);
	}, [density, setDensity]);
}
