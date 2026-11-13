const UUID_SHAPE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A slug shaped like an id would hide that workspace from slug lookups. */
export function isUuidShaped(value: string): boolean {
	return UUID_SHAPE.test(value);
}

/** Empty when nothing usable is left (callers fall back to a default). */
export function slugify(name: string): string {
	const slug = name
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
	return isUuidShaped(slug) ? "" : slug;
}
