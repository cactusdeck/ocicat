import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { expect } from "vitest";
import { Providers } from "../app/providers";
import { AppRoutes } from "../app/router";
import { activateLocale, type Locale } from "../i18n";
import type { FakeDb } from "./handlers";
import { installFakeApi } from "./server";

let currentPath = "";
let navigateTo: (to: string) => void = () => {};
let navigateBack: () => void = () => {};
function LocationProbe() {
	const { pathname, search } = useLocation();
	currentPath = pathname + search;
	const navigate = useNavigate();
	navigateTo = navigate;
	navigateBack = () => navigate(-1);
	return null;
}

/** Renders the whole app at `route` against a fake backend; returns the db, a user-event and a path reader. */
export async function renderApp(
	route: string,
	options: { db?: Partial<FakeDb>; locale?: Locale } = {},
) {
	await activateLocale(options.locale ?? "es");
	const db = installFakeApi(options.db);
	const user = userEvent.setup();
	const view = render(
		<Providers>
			<MemoryRouter initialEntries={[route]}>
				<LocationProbe />
				<AppRoutes />
			</MemoryRouter>
		</Providers>,
	);
	/** Moves the app to `to` the way a link would (no page load). */
	const go = (to: string) => act(() => navigateTo(to));
	/** The browser's Back button. */
	const back = () => act(() => navigateBack());
	return { db, user, view, path: () => currentPath, go, back };
}

/** Fails the test on any accessibility violation (colour contrast needs a real browser, so it is skipped). */
export async function expectNoA11yViolations() {
	const results = await axe.run(document.body, {
		rules: { "color-contrast": { enabled: false } },
	});
	expect(
		results.violations.map(
			(v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`,
		),
	).toEqual([]);
}
