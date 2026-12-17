import type { UserDTO } from "@ocicat/shared";
import { useEffect } from "react";
import { useContentWidth } from "../../app/contentWidth";
import { useDensity } from "../../app/density";
import { useTaskView } from "../../app/taskView";
import { useTheme } from "../../app/theme";
import { activateLocale, t } from "../../i18n";
import { useToast } from "../../ui";

/** The profile is the source of truth once signed in: its language, theme, density, content width and way of opening tasks apply on arrival. */
export function usePreferencesFromProfile(user: UserDTO | undefined) {
	const { setPref } = useTheme();
	const { setDensity } = useDensity();
	const { setContentWidth } = useContentWidth();
	const { setTaskView } = useTaskView();
	const toast = useToast();
	const locale = user?.locale;
	const theme = user?.theme;
	const density = user?.density;
	const contentWidth = user?.contentWidth;
	const taskView = user?.taskView;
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
	useEffect(() => {
		if (contentWidth) setContentWidth(contentWidth);
	}, [contentWidth, setContentWidth]);
	useEffect(() => {
		if (taskView) setTaskView(taskView);
	}, [taskView, setTaskView]);
}
