/** `PULSO_PERF=1` (`pnpm check:perf:core`) turns on the strict timing budgets of perf tests. */
export const STRICT_PERF = process.env.PULSO_PERF === "1";
