const KEY = "ocicat.workspace";

export function readLastWorkspace(): string | null {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return null;
	}
}

export function writeLastWorkspace(slug: string): void {
	try {
		localStorage.setItem(KEY, slug);
	} catch {
		// the choice just will not be remembered
	}
}
