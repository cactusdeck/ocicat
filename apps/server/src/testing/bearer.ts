import type {
	CreatedTokenDTO,
	CreateTokenInput,
} from "@cactusdeck/pulso-shared";
import type { TestClient } from "./client";

/** Creates a token through the real route (cookie session) and returns it with its secret. */
export async function mintToken(
	client: TestClient,
	workspaceId: string,
	input: Partial<Omit<CreateTokenInput, "workspaceId">> = {},
): Promise<CreatedTokenDTO> {
	const res = await client.post<CreatedTokenDTO>(
		`/workspaces/${workspaceId}/tokens`,
		{
			name: "Sandbox",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
			...input,
		},
	);
	if (res.status !== 201)
		throw new Error(`token not created: ${res.status} ${res.text}`);
	return res.body;
}

/** Headers of a Bearer request (no cookie, no Origin). */
export const bearer = (
	token: string,
	extra: Record<string, string> = {},
): Record<string, string> => ({ authorization: `Bearer ${token}`, ...extra });
