// The page's calls to the worker: the app's API and the demo's own paths.
export async function getJson<T>(path: string): Promise<T> {
	const res = await fetch(path);
	if (!res.ok) throw new Error(`${path}: ${res.status}`);
	return (await res.json()) as T;
}

export async function send<T>(
	method: "POST" | "PATCH",
	path: string,
	body: unknown,
): Promise<T> {
	const res = await fetch(path, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new Error(`${path}: ${res.status}`);
	return (res.status === 204 ? undefined : await res.json()) as T;
}

export type Workspace = { id: string; slug: string };

export async function currentWorkspace(): Promise<Workspace> {
	const me = await getJson<{ workspaces: { workspace: Workspace }[] }>(
		"/api/v1/auth/me",
	);
	const workspace = me.workspaces[0]?.workspace;
	if (!workspace) throw new Error("no workspace");
	return workspace;
}

/** The project of the address, when it is a project's page. */
export const projectKeyIn = (pathname: string): string | null =>
	/\/p\/([A-Za-z0-9]+)(?:\/|$)/.exec(pathname)?.[1] ?? null;
