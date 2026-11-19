/** Imports (Integraciones → Importar): admins of the workspace, with a session only. */
export const importKeys = {
	list: (ws: string) => ["workspaces", ws, "imports"] as const,
	detail: (id: string) => ["imports", id] as const,
};
