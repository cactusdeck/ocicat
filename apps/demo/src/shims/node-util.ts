// The part of `node:util` the server calls while its modules load: wrapping a
// callback function (which the demo then never calls, or whose stand-in
// throws). The build adds every other name as a function that throws.
type Callback = (err: unknown, value?: unknown) => void;

export function promisify<T>(fn: (...args: unknown[]) => void) {
	return (...args: unknown[]): Promise<T> =>
		new Promise((resolve, reject) => {
			const done: Callback = (err, value) =>
				err ? reject(err) : resolve(value as T);
			fn(...args, done);
		});
}
