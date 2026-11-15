// Preloaded into the measured server (`node --expose-gc --require`): a SIGUSR2
// forces a garbage collection, so the check can measure memory after an upload
// has been released instead of memory that is only waiting to be collected.
process.on("SIGUSR2", () => {
	globalThis.gc?.();
});
