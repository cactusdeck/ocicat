import { createHash, randomBytes, randomUUID } from "node:crypto";

export const newId = (): string => randomUUID();

/** 32 random bytes, base64url. */
export const randomToken = (): string => randomBytes(32).toString("base64url");

/** Lowercase hex SHA-256. */
export const sha256Hex = async (s: string): Promise<string> =>
	createHash("sha256").update(s).digest("hex");
