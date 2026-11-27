const SEGMENT = /^[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]*$/;

/**
 * A relative path that means the same to whoever reads it: plain segments
 * with no `.` or `..`, empty segment, percent, backslash, query or scheme.
 */
export function isPlainPath(path: string): boolean {
	return path.split("/").every((segment) => SEGMENT.test(segment));
}
