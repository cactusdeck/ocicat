import {
	BRAND_ASSET_MAX_BYTES,
	BRAND_ASSET_MAX_BYTES_BY_PURPOSE,
	BRAND_ASSET_PURPOSES,
	BRAND_IMAGE_MAX_SIDE,
	type BrandAssetDTO,
	type BrandAssetPurpose,
	brandAssetTypesFor,
	type InstanceAppearance,
	imageSize,
	LOADING_ANIMATION_MAX_BYTES,
	LOGIN_IMAGE_MAX_BYTES,
	sniffImageType,
	type UpdateInstanceAppearanceInput,
	type UpdateWorkspaceAppearanceInput,
	type UserDTO,
	type WorkspaceAppearance,
	type WorkspaceDTO,
} from "@ocicat/shared";
import { HttpResponse, http } from "msw";
import { makeTheme } from "./fixtures";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";
const NO_WORKSPACE_APPEARANCE: WorkspaceAppearance = {
	accent: null,
	logoLightId: null,
	logoDarkId: null,
	loadingAnimationId: null,
	tintBackgrounds: null,
};

export interface AppearanceHandlerHelpers {
	err(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	): Response;
	rec(
		method: string,
		request: Request,
	): Promise<Record<string, unknown> | undefined>;
	failure(method: string, path: string): Response | null;
	me(): UserDTO | null;
	unauth(): Response;
	forbidden(): Response;
	roleIn(wsId: string): string | undefined;
	id(prefix: string): string;
	ws(ref: string | readonly string[] | undefined): WorkspaceDTO | undefined;
}

const idOf = (path: string | null) =>
	path ? path.slice("/brand/".length) : null;
const pathOf = (id: string | null | undefined) => (id ? `/brand/${id}` : null);

/** The appearance routes, in the server's order of checks: session, permission, existence, rules. Saving writes into `db.theme` / `db.workspaceThemes`, so the entry screens and the shell follow. */
export function appearanceHandlers(db: FakeDb, h: AppearanceHandlerHelpers) {
	const instanceAppearance = (): InstanceAppearance => ({
		name: db.instance.name,
		accent: db.theme.accent,
		logoLightId: idOf(db.theme.logo.light),
		logoDarkId: idOf(db.theme.logo.dark),
		faviconId: idOf(db.theme.favicon),
		loginImageId: idOf(db.theme.loginImage),
		loadingAnimationId: idOf(db.theme.loadingAnimation),
		tintBackgrounds: db.theme.tintBackgrounds,
		priorities: db.theme.priorities,
		weekStartsOn: db.theme.weekStartsOn,
	});
	const ownOf = (wsId: string): WorkspaceAppearance =>
		db.workspaceAppearance[wsId] ?? NO_WORKSPACE_APPEARANCE;

	/** Rebuilds the published themes after any change; one counter for the installation and every space. */
	const publish = () => {
		const version = db.theme.version + 1;
		db.theme = { ...db.theme, name: db.instance.name, version };
		for (const [wsId, own] of Object.entries(db.workspaceAppearance)) {
			const inherits =
				own.accent === null &&
				own.logoLightId === null &&
				own.logoDarkId === null &&
				own.loadingAnimationId === null &&
				own.tintBackgrounds === null;
			if (inherits) {
				delete db.workspaceThemes[wsId];
				continue;
			}
			db.workspaceThemes[wsId] = makeTheme({
				...db.theme,
				workspaceId: wsId,
				accent: own.accent ?? db.theme.accent,
				tintBackgrounds: own.tintBackgrounds ?? db.theme.tintBackgrounds,
				loadingAnimation:
					pathOf(own.loadingAnimationId) ?? db.theme.loadingAnimation,
				// Logos go as a pair, like `buildTheme` on the server.
				logo:
					own.logoLightId === null && own.logoDarkId === null
						? db.theme.logo
						: { light: pathOf(own.logoLightId), dark: pathOf(own.logoDarkId) },
			});
		}
		return version;
	};
	const instanceTheme = () => ({ ...db.theme, workspaceId: null });
	const badAsset = (field: string) =>
		h.err(
			422,
			"validation",
			field === "loginImageId"
				? "Esa imagen no existe o no es de la instalación"
				: field === "loadingAnimationId"
					? "Esa animación no existe o no es de este dueño"
					: "Ese logo no existe o no es de este dueño",
			{ field },
		);
	const ownsAssets = (
		owner: string | null,
		ids: Record<string, string | null | undefined>,
	) =>
		Object.entries(ids).find(
			([, id]) =>
				id !== null &&
				id !== undefined &&
				db.brandAssets[id]?.workspaceId !== owner,
		)?.[0];
	/** A GIF is only taken as the loading animation, as `assertAssetsOwnedBy` checks it. */
	const gifElsewhere = (ids: Record<string, string | null | undefined>) =>
		Object.entries(ids).find(
			([field, id]) =>
				id !== null &&
				id !== undefined &&
				field !== "loadingAnimationId" &&
				db.brandAssets[id]?.contentType === "image/gif",
		)?.[0];
	const onlyForLoading = (field: string) =>
		h.err(422, "validation", "Esa imagen solo sirve como animación de carga", {
			field,
		});
	/**
	 * The installation's fields, as `assertAssetsOwnedBy` checks them one by one: the owner, then
	 * the size its field takes (a sign-in image is no logo).
	 */
	const badInstanceAsset = (ids: Record<string, string | null | undefined>) => {
		for (const [field, id] of Object.entries(ids)) {
			if (id === null || id === undefined) continue;
			const asset = db.brandAssets[id];
			if (asset?.workspaceId !== null) return badAsset(field);
			if (gifElsewhere({ [field]: id })) return onlyForLoading(field);
			const login = field === "loginImageId";
			const loading = field === "loadingAnimationId";
			const max = login
				? LOGIN_IMAGE_MAX_BYTES
				: loading
					? LOADING_ANIMATION_MAX_BYTES
					: BRAND_ASSET_MAX_BYTES;
			if ((asset.size ?? 0) > max)
				return h.err(
					422,
					"validation",
					login
						? "La imagen supera el máximo de 2 MB"
						: loading
							? "La animación supera el máximo de 1 MB"
							: "Esa imagen supera el máximo de 512 KB de un logo",
					{ field, max },
				);
		}
		return null;
	};

	/** `?purpose=` before the body, as the server: it picks the cap; a space has no sign-in image. */
	const purposeOf = (request: Request, owner: string | null) => {
		const asked = new URL(request.url).searchParams.get("purpose") ?? "logo";
		const valid: readonly string[] = owner
			? ["logo", "loading"]
			: BRAND_ASSET_PURPOSES;
		return valid.includes(asked)
			? { purpose: asked as BrandAssetPurpose }
			: {
					reply: h.err(
						422,
						"validation",
						owner && asked === "login"
							? "La imagen de inicio de sesión es solo de la instalación"
							: "Ese uso de la imagen no existe",
						{ field: "purpose", valid: [...valid] },
					),
				};
	};

	const upload = async (request: Request, owner: string | null) => {
		const asked = purposeOf(request, owner);
		if ("reply" in asked) return asked.reply;
		const { purpose } = asked;
		const data = new Uint8Array(await request.arrayBuffer());
		const path = owner
			? `/workspaces/${owner}/appearance/assets`
			: "/admin/appearance/assets";
		db.calls.push({
			method: "POST",
			path: purpose === "logo" ? path : `${path}?purpose=${purpose}`,
			body: { size: data.byteLength },
		});
		if (data.byteLength === 0)
			return h.err(422, "validation", "El archivo está vacío", {
				field: "file",
			});
		if (data.byteLength > BRAND_ASSET_MAX_BYTES_BY_PURPOSE[purpose])
			return h.err(413, "too_large", "La petición es demasiado grande");
		const type = sniffImageType(data);
		const types = brandAssetTypesFor(purpose);
		if (type === null || !types.includes(type))
			return h.err(
				422,
				"validation",
				purpose === "loading"
					? "La animación debe ser PNG, JPEG, WebP o GIF"
					: "El logo debe ser PNG, JPEG o WebP",
				{ field: "file", valid: [...types] },
			);
		// As the server: the size from the header, readable and at most 8000 × 8000.
		const pixels = imageSize(data);
		if (pixels === null)
			return h.err(
				422,
				"validation",
				"No pudimos leer el tamaño de la imagen",
				{
					field: "file",
				},
			);
		if (
			pixels.width > BRAND_IMAGE_MAX_SIDE ||
			pixels.height > BRAND_IMAGE_MAX_SIDE
		)
			return h.err(
				422,
				"validation",
				`La imagen supera el máximo de ${BRAND_IMAGE_MAX_SIDE} × ${BRAND_IMAGE_MAX_SIDE} píxeles`,
				{
					field: "file",
					maxWidth: BRAND_IMAGE_MAX_SIDE,
					maxHeight: BRAND_IMAGE_MAX_SIDE,
				},
			);
		const id = h.id("brand");
		db.brandAssets[id] = {
			workspaceId: owner,
			size: data.byteLength,
			contentType: type,
		};
		const asset: BrandAssetDTO = {
			id,
			url: `/brand/${id}`,
			contentType: type,
			size: data.byteLength,
		};
		return HttpResponse.json(asset, { status: 201 });
	};

	const instanceGate = () => {
		const user = h.me();
		if (!user) return { reply: h.unauth() };
		if (!user.isInstanceAdmin) return { reply: h.forbidden() };
		return { user };
	};
	/** Session, then existence for non-members (404), then admin (403). */
	const workspaceGate = (ref: unknown) => {
		if (!h.me()) return { reply: h.unauth() };
		const workspace = h.ws(ref as string);
		const role = workspace ? h.roleIn(workspace.id) : undefined;
		if (!workspace || !role)
			return { reply: h.err(404, "not_found", "No encontramos ese espacio") };
		if (role !== "admin") return { reply: h.forbidden() };
		return { workspace };
	};

	return [
		http.get(`${BASE}/admin/appearance`, () => {
			const gate = instanceGate();
			if ("reply" in gate) return gate.reply;
			db.reads.push("/admin/appearance");
			return HttpResponse.json({
				appearance: instanceAppearance(),
				theme: instanceTheme(),
			});
		}),
		http.patch(`${BASE}/admin/appearance`, async ({ request }) => {
			const gate = instanceGate();
			if ("reply" in gate) return gate.reply;
			const bad = h.failure("PATCH", "/admin/appearance");
			if (bad) return bad;
			const patch = (await h.rec(
				"PATCH",
				request,
			)) as UpdateInstanceAppearanceInput;
			const refused = badInstanceAsset({
				logoLightId: patch.logoLightId,
				logoDarkId: patch.logoDarkId,
				faviconId: patch.faviconId,
				loginImageId: patch.loginImageId,
				loadingAnimationId: patch.loadingAnimationId,
			});
			if (refused) return refused;
			if (patch.name !== undefined)
				db.instance = { ...db.instance, name: patch.name };
			db.theme = makeTheme({
				...db.theme,
				accent: patch.accent ?? db.theme.accent,
				logo: {
					light:
						patch.logoLightId === undefined
							? db.theme.logo.light
							: pathOf(patch.logoLightId),
					dark:
						patch.logoDarkId === undefined
							? db.theme.logo.dark
							: pathOf(patch.logoDarkId),
				},
				favicon:
					patch.faviconId === undefined
						? db.theme.favicon
						: pathOf(patch.faviconId),
				loginImage:
					patch.loginImageId === undefined
						? db.theme.loginImage
						: pathOf(patch.loginImageId),
				loadingAnimation:
					patch.loadingAnimationId === undefined
						? db.theme.loadingAnimation
						: pathOf(patch.loadingAnimationId),
				tintBackgrounds: patch.tintBackgrounds ?? db.theme.tintBackgrounds,
				priorities: patch.priorities ?? db.theme.priorities,
				weekStartsOn: patch.weekStartsOn ?? db.theme.weekStartsOn,
			});
			publish();
			return HttpResponse.json({
				appearance: instanceAppearance(),
				theme: instanceTheme(),
			});
		}),
		http.post(`${BASE}/admin/appearance/assets`, async ({ request }) => {
			const gate = instanceGate();
			if ("reply" in gate) return gate.reply;
			const bad = h.failure("POST", "/admin/appearance/assets");
			if (bad) return bad;
			return upload(request, null);
		}),
		http.get(`${BASE}/workspaces/:ws/appearance`, ({ params }) => {
			const gate = workspaceGate(params.ws);
			if ("reply" in gate) return gate.reply;
			return HttpResponse.json(ownOf(gate.workspace.id));
		}),
		http.patch(
			`${BASE}/workspaces/:ws/appearance`,
			async ({ request, params }) => {
				const gate = workspaceGate(params.ws);
				if ("reply" in gate) return gate.reply;
				const wsId = gate.workspace.id;
				const bad = h.failure("PATCH", `/workspaces/${wsId}/appearance`);
				if (bad) return bad;
				const patch = (await h.rec(
					"PATCH",
					request,
				)) as UpdateWorkspaceAppearanceInput;
				const ids = {
					logoLightId: patch.logoLightId,
					logoDarkId: patch.logoDarkId,
					loadingAnimationId: patch.loadingAnimationId,
				};
				const field = ownsAssets(wsId, ids);
				if (field) return badAsset(field);
				const gif = gifElsewhere(ids);
				if (gif) return onlyForLoading(gif);
				db.workspaceAppearance[wsId] = { ...ownOf(wsId), ...patch };
				publish();
				return HttpResponse.json({
					appearance: ownOf(wsId),
					theme: db.workspaceThemes[wsId] ?? {
						...instanceTheme(),
						workspaceId: wsId,
					},
				});
			},
		),
		http.post(
			`${BASE}/workspaces/:ws/appearance/assets`,
			async ({ request, params }) => {
				const gate = workspaceGate(params.ws);
				if ("reply" in gate) return gate.reply;
				const bad = h.failure(
					"POST",
					`/workspaces/${gate.workspace.id}/appearance/assets`,
				);
				if (bad) return bad;
				return upload(request, gate.workspace.id);
			},
		),
	];
}
