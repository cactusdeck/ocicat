import type { Page } from "@playwright/test";
import {
	dictionary,
	ensurePerson,
	expect,
	openApi,
	openSession,
	signInAsAdmin,
	test,
} from "./support";

// A burst of live events: Mia keeps «Mis tareas» open while the admin changes the access of a
// hundred projects, ten at a time, through the API. Every change is a `project access` event that
// refreshes the same lists of the page. They must be asked for once per wait, not once per event:
// each refetch cancelled the one in flight, so the page opened and dropped some 800 connections,
// the server answered every cancelled search, and on SQLite it stopped taking new connections
// for a while (the next navigation failed with ERR_CONNECTION_RESET). Servers of its own (see
// playwright.config.ts): the hundred projects stay out of every other spec.
const PROJECTS = 100;
/**
 * Requests the page may see cancelled while the burst lasts (before the fix: 900 to 1,200). A
 * refresh still in flight after 5 s is cancelled by the next one: «Mis tareas» has some 12 lists
 * on screen, so this allows two such refreshes on a very busy machine.
 */
const MAX_CANCELLED = 24;
const MIA = { name: "Mia Burst", email: "mia.burst@example.com" };

test("a burst of access changes to 100 projects is a few refreshes of «Mis tareas», and the next page loads", async ({
	browser,
	playwright,
}, testInfo) => {
	// A hundred projects to make, and on PostgreSQL next to the other servers of the run.
	test.setTimeout(120_000);
	const locale = (testInfo.project.metadata as { locale: "es" | "en" }).locale;
	const t = dictionary(locale);
	const api = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		const { slug } = await signInAsAdmin(api, locale);
		const miaId = await ensurePerson(
			api,
			playwright,
			slug,
			MIA,
			"member",
			locale,
		);
		const ids: string[] = [];
		for (let from = 0; from < PROJECTS; from += 10)
			await Promise.all(
				Array.from({ length: 10 }, async (_, i) => {
					const created = await api.post<{
						id: string;
						statuses: { id: string }[];
					}>(`/workspaces/${slug}/projects`, {
						name: `Burst ${from + i}`,
						key: `BR${from + i}`,
					});
					await api.post("/tasks", {
						projectId: created.id,
						title: `Burst task ${from + i}`,
						statusId: created.statuses[0]?.id,
						assigneeIds: [miaId],
					});
					ids.push(created.id);
				}),
			);

		const { context, page } = await openSession(
			browser,
			testInfo,
			playwright,
			MIA.email,
		);
		try {
			const seen = watch(page);
			await page.goto(`/w/${slug}/my`);
			await expect(
				page
					.getByRole("main")
					.getByText(/^Burst task \d+$/)
					.first(),
			).toBeVisible();
			await expect.poll(() => seen.watching()).toBe(true);
			await expect.poll(() => seen.inFlight()).toBe(0);
			const cancelledBefore = seen.cancelled.length;
			const askedBefore = seen.asked();

			for (let from = 0; from < ids.length; from += 10)
				await Promise.all(
					ids.slice(from, from + 10).map((id) =>
						api.put(`/projects/${id}/access`, {
							visibility: "workspace",
							teamIds: [],
							memberIds: [],
						}),
					),
				);
			// Every event reached the page and what it asked for since has answered.
			await expect
				.poll(() => seen.accessEvents(), { timeout: 30_000 })
				.toBe(PROJECTS);
			await expect.poll(() => seen.inFlight(), { timeout: 30_000 }).toBe(0);
			// The page did refresh its lists, a few times...
			expect(seen.asked() - askedBefore).toBeGreaterThan(0);
			// ...and cancelled (almost) none of it.
			const cancelled = seen.cancelled.slice(cancelledBefore);
			expect(
				cancelled.length,
				`cancelled requests: ${cancelled.slice(0, 5).join(", ")}`,
			).toBeLessThanOrEqual(MAX_CANCELLED);

			// The next page loads, and the server still answers.
			await page.goto(`/w/${slug}`);
			await expect(
				page.getByRole("link", { name: t("shell.nav.myTasks") }).first(),
			).toBeVisible();
		} finally {
			await context.close();
		}
	} finally {
		await api.dispose();
	}
});

/** What the page asks the API for, what it cancelled, and the live frames it received. */
function watch(page: Page) {
	const open = new Set<unknown>();
	let asked = 0;
	const cancelled: string[] = [];
	const frames: string[] = [];
	const isApi = (url: string) => new URL(url).pathname.startsWith("/api/");
	page.on("request", (r) => {
		if (!isApi(r.url())) return;
		asked++;
		open.add(r);
	});
	page.on("requestfinished", (r) => {
		open.delete(r);
	});
	page.on("requestfailed", (r) => {
		if (!open.delete(r)) return;
		cancelled.push(
			`${r.method()} ${new URL(r.url()).pathname} ${r.failure()?.errorText}`,
		);
	});
	page.on("websocket", (socket) =>
		socket.on("framereceived", (frame) => frames.push(String(frame.payload))),
	);
	return {
		cancelled,
		asked: () => asked,
		inFlight: () => open.size,
		watching: () => frames.some((f) => f.includes('"kind":"watching"')),
		accessEvents: () =>
			frames.filter(
				(f) => f.includes('"type":"project"') && f.includes('"op":"access"'),
			).length,
	};
}
