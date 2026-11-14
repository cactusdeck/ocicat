/** Today as a `YYYY-MM-DD` calendar day in the viewer's time zone (task dates are calendar days, not instants). */
export function todayISO(now: Date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
