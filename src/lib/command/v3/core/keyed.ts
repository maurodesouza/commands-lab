import type { Dispose } from "./types";

/**
 * Calls every listener. One that throws is reported as an unhandled rejection
 * instead of breaking the caller or silencing the listeners after it.
 */
export function notify<TArgs extends unknown[]>(
	listeners: Iterable<(...args: TArgs) => void>,
	...args: TArgs
) {
	for (const listener of listeners)
		try {
			listener(...args);
		} catch (error) {
			Promise.reject(error);
		}
}

/** Listeners grouped by key: only the listeners of the key that changed run. */
export function keyed() {
	const groups = new Map<string, Set<() => void>>();

	return {
		on(key: string, listener: () => void): Dispose {
			let group = groups.get(key);
			if (!group) {
				group = new Set();
				groups.set(key, group);
			}
			group.add(listener);

			return () => {
				const current = groups.get(key);
				if (current?.delete(listener) && !current.size) groups.delete(key);
			};
		},

		emit(key: string) {
			const group = groups.get(key);
			if (group) notify(group);
		},
	};
}
