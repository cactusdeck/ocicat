/**
 * The path names the workspace (id or slug); whatever the body says about it is
 * ignored. A body that is not an object is passed on as is, for the service to reject.
 */
export function withWorkspace<T>(workspace: string, body: unknown): T {
	if (typeof body !== "object" || body === null || Array.isArray(body))
		return body as T;
	return { ...body, workspaceId: workspace } as T;
}
