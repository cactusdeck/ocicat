// The product's names in one place: the release scripts and the release workflow read them
// from here, so a rename changes one file.
const name = "Ocicat";
const slug = "ocicat";

export const PRODUCT = Object.freeze({
	name,
	slug,
	image: `ghcr.io/cactusdeck/${slug}`,
	/** The product's page on the studio's site. */
	page: `https://cactusdeck.com/${slug}/`,
	/** The public demo's host, and the name of the Netlify site that serves it. */
	demoHost: `${slug}.cactusdeck.com`,
	demoSite: `cactusdeck-${slug}-demo`,
});
