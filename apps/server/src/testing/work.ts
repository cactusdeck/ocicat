import { createProject, createTask } from "@cactusdeck/pulso-core";
import type { Config } from "../config";
import { makeTestApp, SETUP_BODY } from "./client";

/**
 * A booted app for the work routes: Ana (admin), Bea (member), Gus (guest),
 * an open project `OPN` and a restricted project `SEC` that only Ana can see.
 */
export async function bootWork(
	config: Partial<Config> = {},
	app: Parameters<typeof makeTestApp>[1] = {},
) {
	const t = await makeTestApp(config, app);
	// Ana and her members speak Spanish (`SETUP_BODY`), and their browsers say so.
	const ana = t.client({ lang: SETUP_BODY.locale });
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string; slug: string };
	}>("/setup", SETUP_BODY);
	const ws = setup.body.workspace;
	const admin = {
		kind: "user",
		userId: setup.body.user.id,
		via: "web",
	} as const;
	const bea = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "bea@example.com",
	});
	const gus = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "gus@example.com",
		role: "guest",
	});
	const open = await createProject(t.ctx, admin, ws.id, {
		name: "Abierto",
		key: "OPN",
	});
	const secret = await createProject(t.ctx, admin, ws.id, {
		name: "Secreto",
		key: "SEC",
		visibility: "restricted",
	});
	const secretTask = await createTask(t.ctx, admin, {
		projectId: secret.id,
		title: "Secreta",
	});
	return { t, ana, admin, ws, bea, gus, open, secret, secretTask };
}
