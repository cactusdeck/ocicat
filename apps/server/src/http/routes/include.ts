import { PulsoError } from "@cactusdeck/pulso-shared";
import type { Context } from "hono";

/** `?include=all` lists closed ones too; absent or `open` lists the open ones; anything else is a validation error. */
export function includeOf(c: Context): "open" | "all" {
	const v = c.req.query("include");
	if (v === undefined || v === "open") return "open";
	if (v === "all") return "all";
	throw new PulsoError(
		"validation",
		{
			es: "«include» es «open» o «all»",
			en: "“include” is “open” or “all”",
		},
		{ field: "include" },
	);
}
